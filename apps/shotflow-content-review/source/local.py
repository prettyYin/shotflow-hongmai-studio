#!/usr/bin/env python3
"""Project-owned native development runtime. Run through Codex: python3 local.py --help."""
import argparse
import base64
from contextlib import contextmanager
import datetime as dt
import errno
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import signal
import socket
import subprocess
import sys
import time
import tempfile
import urllib.error
import urllib.request

ROOT = Path(__file__).resolve().parent
STATE = ROOT / '.local'
ENV_KEYS = {'COMPOSE_PROJECT_NAME', 'MYSQL_ROOT_PASSWORD', 'MYSQL_DATABASE', 'MYSQL_USER',
            'MYSQL_PASSWORD', 'APP_ADMIN_USERNAME', 'APP_ADMIN_PASSWORD',
            'APP_DEMO_USERNAME', 'APP_DEMO_PASSWORD',
            'APP_REGISTRATION_ENABLED', 'APP_COOKIE_SECURE', 'APP_PORT',
            'LOCAL_BACKEND_PORT', 'LOCAL_MYSQL_PORT'}
OPS_KEYS = {'DB_INIT_MODE', 'MYSQL_CPUS', 'MYSQL_MEMORY', 'BACKEND_CPUS', 'BACKEND_MEMORY',
            'FRONTEND_CPUS', 'FRONTEND_MEMORY'}
SECRETS = ('MYSQL_ROOT_PASSWORD', 'MYSQL_PASSWORD', 'APP_ADMIN_PASSWORD', 'APP_DEMO_PASSWORD')
CHILDREN = {}


class RuntimeErrorSafe(Exception):
    pass


def private_dir(path):
    path.mkdir(parents=True, exist_ok=True, mode=0o700)
    if os.name != 'nt':
        path.chmod(0o700)


def write_private(path, value):
    private_dir(path.parent)
    # Open with restrictive mode before writing any bytes, including on replacement.
    fd = os.open(str(path), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, 'w', encoding='utf-8') as stream:
        stream.write(value)
    if os.name != 'nt':
        path.chmod(0o600)


def read_json(path, default):
    if not path.exists():
        return default
    try:
        return json.loads(path.read_text(encoding='utf-8'))
    except (ValueError, OSError):
        raise RuntimeErrorSafe('Invalid local state: ' + str(path))


def read_env():
    path = ROOT / '.env'
    if not path.is_file():
        raise RuntimeErrorSafe('Missing .env; ask Codex to generate the project configuration.')
    values = {}
    for line in path.read_text(encoding='utf-8').splitlines():
        if not line or line.startswith('#'):
            continue
        key, sep, value = line.partition('=')
        if not sep or key not in ENV_KEYS | OPS_KEYS or key in values or not value or '\x00' in value:
            # Malformed lines can contain pasted secrets; never echo their contents.
            raise RuntimeErrorSafe('Invalid, unsupported or duplicate .env setting; ask Codex to inspect the file privately.')
        values[key] = value
    required = ENV_KEYS - {'LOCAL_BACKEND_PORT', 'LOCAL_MYSQL_PORT'}
    if required - values.keys():
        raise RuntimeErrorSafe('Missing .env settings: ' + ', '.join(sorted(required - values.keys())))
    for key in ('MYSQL_DATABASE', 'MYSQL_USER', 'APP_ADMIN_USERNAME', 'COMPOSE_PROJECT_NAME'):
        if not re.fullmatch(r'[A-Za-z][A-Za-z0-9_-]{0,63}', values[key]):
            raise RuntimeErrorSafe('Invalid identifier in ' + key)
    for key in ('MYSQL_ROOT_PASSWORD', 'MYSQL_PASSWORD'):
        if len(values[key]) < 16:
            raise RuntimeErrorSafe(key + ' must contain at least 16 characters.')
    for key in ('APP_REGISTRATION_ENABLED', 'APP_COOKIE_SECURE'):
        if values[key] not in ('true', 'false'):
            raise RuntimeErrorSafe(key + ' must be true or false.')
    if values.get('DB_INIT_MODE', 'always') not in ('always', 'never', 'embedded'):
        raise RuntimeErrorSafe('Invalid DB_INIT_MODE setting.')
    # HTTP on loopback requires an HTTP-compatible session cookie.
    if values['APP_COOKIE_SECURE'] != 'false':
        raise RuntimeErrorSafe('Native HTTP preview requires APP_COOKIE_SECURE=false.')
    values.setdefault('LOCAL_BACKEND_PORT', '18081')
    values.setdefault('LOCAL_MYSQL_PORT', '13316')
    ports = []
    for key in ('APP_PORT', 'LOCAL_BACKEND_PORT', 'LOCAL_MYSQL_PORT'):
        if not values[key].isdigit() or not 1024 <= int(values[key]) <= 65535:
            raise RuntimeErrorSafe('Invalid port in ' + key)
        ports.append(int(values[key]))
    if len(set(ports)) != len(ports):
        raise RuntimeErrorSafe('Native frontend, backend and database ports must differ.')
    return values


def redact(text, env=None):
    for key in SECRETS:
        value = (env or {}).get(key)
        if value:
            text = text.replace(value, '[REDACTED]')
    text = re.sub(r'(?i)(password[=:]\s*)[^\s,;]+', r'\1[REDACTED]', text)
    return text


def version_tuple(value):
    match = re.search(r'(\d+)\.(\d+)(?:\.(\d+))?', value)
    if not match:
        return None
    return tuple(int(part or 0) for part in match.groups())


def version_valid(name, version):
    if not version:
        return False
    return {'python': version >= (3, 9, 0), 'java': version[0] == 17,
            'maven': version[:2] == (3, 9),
            'node': version[0] == 22 and version >= (22, 12, 0),
            'mysql': version[:2] == (8, 4), 'mysqld': version[:2] == (8, 4)}[name]


def locate_tools():
    overrides = read_json(STATE / 'toolchain.json', {})
    if not isinstance(overrides, dict) or set(overrides) - {'python', 'java', 'maven', 'node', 'mysql', 'mysqld', 'npm'}:
        raise RuntimeErrorSafe('toolchain.json must map supported tool names to absolute executable paths.')
    names = {'python': 'python3', 'java': 'java', 'maven': 'mvn', 'node': 'node',
             'mysql': 'mysql', 'mysqld': 'mysqld', 'npm': 'npm'}
    found = {}
    for key, name in names.items():
        if key in overrides:
            candidate = Path(overrides[key])
            if not candidate.is_absolute() or not candidate.is_file():
                raise RuntimeErrorSafe('Invalid executable override for ' + key)
            found[key] = str(candidate)
            continue
        candidates = []
        if key == 'python':
            candidates.append(sys.executable)
        if key == 'java' and sys.platform == 'darwin':
            try:
                home = subprocess.run(['/usr/libexec/java_home', '-v', '17'],
                                      capture_output=True, text=True, timeout=10)
                if home.returncode == 0:
                    candidates.append(str(Path(home.stdout.strip()) / 'bin/java'))
            except (OSError, subprocess.SubprocessError):
                pass
        prefixes = {
            'java': ['/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home', '/usr/local/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home'],
            'node': ['/opt/homebrew/opt/node@22', '/usr/local/opt/node@22'],
            'mysql': ['/opt/homebrew/opt/mysql@8.4', '/usr/local/opt/mysql@8.4'],
            'mysqld': ['/opt/homebrew/opt/mysql@8.4', '/usr/local/opt/mysql@8.4']}.get(key, [])
        candidates.extend(str(Path(prefix) / 'bin' / name) for prefix in prefixes)
        # Isolated toolchains can be supplied without changing the user's PATH.
        candidates.extend(str(path) for path in sorted((STATE / 'toolchains').glob('*/bin/' + name)))
        on_path = shutil.which(name)
        if on_path:
            candidates.append(on_path)
        found[key] = next((str(Path(p).absolute()) for p in candidates if Path(p).is_file()), None)
    # npm must accompany the selected Node runtime when that distribution has it.
    if 'npm' not in overrides and found['node']:
        sibling = Path(found['node']).parent / ('npm.cmd' if os.name == 'nt' else 'npm')
        if sibling.is_file():
            found['npm'] = str(sibling)
    return found


def tool_environment(tools):
    env = os.environ.copy()
    paths = [str(Path(value).parent) for value in tools.values() if value]
    env['PATH'] = os.pathsep.join(dict.fromkeys(paths)) + os.pathsep + env.get('PATH', '')
    if tools.get('java'):
        candidate = Path(tools['java']).resolve().parent.parent
        # /usr/bin/java on macOS is a launcher, not /usr as a JDK home.
        if (candidate / 'release').is_file() or (candidate / 'lib/modules').is_file():
            env['JAVA_HOME'] = str(candidate)
    return env


def doctor(emit=True):
    tools = locate_tools()
    results = []
    arguments = {'python': ['--version'], 'java': ['-version'], 'maven': ['-version'],
                 'node': ['--version'], 'mysql': ['--version'], 'mysqld': ['--version']}
    for name, args in arguments.items():
        path = tools.get(name)
        version = None
        detail = 'not found'
        if path:
            try:
                result = subprocess.run([path] + args, capture_output=True, text=True,
                                        errors='replace', timeout=20, env=tool_environment(tools))
                output = result.stdout + result.stderr
                # Ignore Maven's Java version: the first line identifies Maven itself.
                if name == 'maven':
                    output = re.sub(r'\x1b\[[0-9;]*m', '', output)
                    match = re.search(r'Apache Maven (\d+\.\d+\.\d+)', output)
                    version = version_tuple(match.group(1)) if match else None
                else:
                    version = version_tuple(output)
                detail = '.'.join(map(str, version)) if version else 'version unavailable'
                if result.returncode:
                    version = None
            except (OSError, subprocess.SubprocessError):
                detail = 'executable failed'
        results.append({'tool': name, 'path': path, 'version': detail,
                        'ok': version_valid(name, version)})
    results.append({'tool': 'npm', 'path': tools.get('npm'), 'ok': bool(tools.get('npm'))})
    config = {'ok': True}
    try:
        settings = read_env()
        config['ports'] = {key: {'port': int(settings[key]), 'available': port_free(settings[key])}
                           for key in ('APP_PORT', 'LOCAL_BACKEND_PORT', 'LOCAL_MYSQL_PORT')}
    except RuntimeErrorSafe as error:
        config = {'ok': False, 'error': str(error)}
    report = {'platform': sys.platform, 'ok': all(row['ok'] for row in results) and config['ok'],
              'tools': results, 'configuration': config}
    if emit:
        for row in results:
            print(('OK   ' if row['ok'] else 'FAIL ') + row['tool'] + ': ' + row.get('version', str(row['path'])))
        print(('OK   ' if config['ok'] else 'FAIL ') + 'project configuration')
        if config['ok']:
            for key, value in config['ports'].items():
                print('INFO ' + key + '=' + str(value['port']) + (' available' if value['available'] else ' occupied (check project status)'))
        else:
            print(config['error'])
    return tools, report


def require_tools():
    tools, report = doctor(False)
    if not report['ok']:
        bad = ', '.join(row['tool'] for row in report['tools'] if not row['ok'])
        if not report['configuration']['ok']:
            raise RuntimeErrorSafe(report['configuration']['error'])
        raise RuntimeErrorSafe('Toolchain check failed: ' + bad + '. Run doctor; ask Codex to install the pinned versions.')
    return tools


def now():
    return dt.datetime.now(dt.timezone.utc).isoformat()


def record_verification(phase, status, detail=None):
    path = STATE / 'verification.json'
    state = read_json(path, {})
    native = state.setdefault('native', {})
    native[phase] = {'status': status, 'time': now(), 'platform': sys.platform,
                     'source_fingerprint': source_fingerprint()}
    if detail:
        native[phase]['detail'] = detail
    write_private(path, json.dumps(state, indent=2) + '\n')


def artifact_paths():
    return ROOT / '.local/build/backend/tool-starter-0.1.0-local.jar', ROOT / 'frontend/dist/index.html'


def source_fingerprint():
    digest = hashlib.sha256()
    paths = []
    for folder in ('backend', 'frontend'):
        base = ROOT / folder
        if base.exists():
            paths.extend(path for path in base.rglob('*') if path.is_file() and
                         not {'target', 'node_modules', 'dist', '.git'} & set(path.relative_to(base).parts))
    # The OCR adapter is invoked at runtime but does not live under backend/frontend.
    worker = ROOT / '.local' / 'tools' / 'rapidocr' / 'worker.py'
    if worker.is_file():
        paths.append(worker)
    for path in sorted(paths):
        digest.update(str(path.relative_to(ROOT)).encode())
        digest.update(b'\x00')
        digest.update(path.read_bytes())
    return digest.hexdigest()


def build():
    tools = require_tools()
    env = tool_environment(tools)
    maven_repo = STATE / 'maven-repository'
    npm_install = [] if (ROOT / 'frontend/node_modules/vite/bin/vite.js').is_file() else [([tools['npm'], 'ci'], ROOT / 'frontend')]
    maven_mode = [] if os.environ.get('SHOTFLOW_ALLOW_ONLINE_BUILD') == '1' else ['-o']
    commands = npm_install + [([tools['npm'], 'run', 'check:ui'], ROOT / 'frontend'),
                ([tools['npm'], 'run', 'build'], ROOT / 'frontend'),
                ([tools['maven']] + maven_mode + ['-Dmaven.repo.local=' + str(maven_repo), 'verify', '-DskipTests=false'], ROOT / 'backend')]
    private_dir(STATE)
    record_verification('build', 'running')
    try:
        for command, cwd in commands:
            # No project credentials are needed or inherited from .env during builds.
            result = subprocess.run(command, cwd=str(cwd), env=env)
            if result.returncode:
                raise RuntimeErrorSafe('构建没有完成。请看上方第一条 [ERROR] 错误信息；修复后重新双击“首次准备.bat”。')
        if not all(path.is_file() for path in artifact_paths()):
            raise RuntimeErrorSafe('构建流程结束但启动文件没有生成。请把窗口底部错误截图发给项目维护人员。')
        record_verification('build', 'passed', 'UI check, frontend build and Maven verify with tests; npm ci run only when dependencies are missing')
    except BaseException:
        record_verification('build', 'failed')
        raise
    print('准备完成：现在可以双击“启动工具.bat”。')


def process_identity(pid):
    try:
        if os.name == 'nt':
            # Numeric PID is the only interpolated input. CIM includes a creation identity.
            code = "$p=Get-CimInstance Win32_Process -Filter 'ProcessId=" + str(int(pid)) + "'; if($p){$j=$p | Select-Object CreationDate,CommandLine | ConvertTo-Json -Compress; [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($j))}"
            result = subprocess.run(['powershell', '-NoProfile', '-NonInteractive', '-Command', code], capture_output=True, text=True, encoding='ascii', errors='replace', timeout=10)
            payload = result.stdout.strip()
            data = json.loads(base64.b64decode(payload).decode('utf-8')) if payload else None
            if data:
                return {'birth': str(data['CreationDate']), 'command': data['CommandLine']}
            # Some managed Windows machines deny CIM/WMI process queries. Use
            # documented Win32/NtQuery APIs as a read-only fallback for children
            # owned by this user. If access is denied, leave the process unverified.
            import ctypes
            from ctypes import wintypes

            class UnicodeString(ctypes.Structure):
                _fields_ = [('length', wintypes.USHORT), ('maximum_length', wintypes.USHORT),
                            ('buffer', ctypes.c_void_p)]

            kernel = ctypes.WinDLL('kernel32', use_last_error=True)
            ntdll = ctypes.WinDLL('ntdll')
            open_process = kernel.OpenProcess
            open_process.restype = wintypes.HANDLE
            open_process.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
            handle = open_process(0x1000 | 0x0010, False, int(pid))
            if not handle:
                return None
            try:
                creation = wintypes.FILETIME()
                exited = wintypes.FILETIME()
                kernel_time = wintypes.FILETIME()
                user_time = wintypes.FILETIME()
                get_times = kernel.GetProcessTimes
                get_times.argtypes = [wintypes.HANDLE, ctypes.POINTER(wintypes.FILETIME),
                                      ctypes.POINTER(wintypes.FILETIME), ctypes.POINTER(wintypes.FILETIME),
                                      ctypes.POINTER(wintypes.FILETIME)]
                get_times.restype = wintypes.BOOL
                if not get_times(handle, ctypes.byref(creation), ctypes.byref(exited),
                                 ctypes.byref(kernel_time), ctypes.byref(user_time)):
                    return None
                ticks = (creation.dwHighDateTime << 32) | creation.dwLowDateTime
                birth_ms = (ticks - 116444736000000000) // 10000
                query = ntdll.NtQueryInformationProcess
                query.restype = wintypes.LONG
                needed = wintypes.ULONG(0)
                query(handle, 60, None, 0, ctypes.byref(needed))
                if not needed.value or needed.value > 1024 * 1024:
                    return None
                command_buffer = ctypes.create_string_buffer(needed.value + 16)
                status = query(handle, 60, command_buffer, len(command_buffer), ctypes.byref(needed))
                if status < 0:
                    return None
                command = UnicodeString.from_buffer(command_buffer)
                command_line = ctypes.wstring_at(command.buffer, command.length // 2)
                return {'birth': '/Date(' + str(birth_ms) + ')/', 'command': command_line}
            finally:
                kernel.CloseHandle(handle)
        birth = subprocess.run(['ps', '-p', str(int(pid)), '-o', 'lstart='], capture_output=True, text=True, timeout=5)
        command = subprocess.run(['ps', '-p', str(int(pid)), '-o', 'command='], capture_output=True, text=True, timeout=5)
        if birth.returncode or command.returncode or not birth.stdout.strip():
            return None
        return {'birth': birth.stdout.strip(), 'command': command.stdout.strip()}
    except (OSError, ValueError, KeyError, subprocess.SubprocessError):
        return None


def owns(record):
    if not isinstance(record, dict) or not isinstance(record.get('pid'), int) or not isinstance(record.get('marker'), str):
        return False
    identity = process_identity(record['pid'])
    return bool(identity and identity['birth'] == record.get('birth') and
                identity['command'] == record.get('command') and
                record.get('marker') in identity['command'])


def port_free(port):
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        try:
            if os.name == 'nt':
                # Windows SO_REUSEADDR can steal an active binding; request exclusivity.
                if hasattr(socket, 'SO_EXCLUSIVEADDRUSE'):
                    probe.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
            else:
                # Closed HTTP connections can leave TIME_WAIT after a clean stop.
                # SO_REUSEADDR permits that case but does not share active listeners.
                probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            probe.bind(('127.0.0.1', int(port)))
            return True
        except OSError as error:
            if error.errno in (errno.EACCES, errno.EPERM):
                raise RuntimeErrorSafe('Current execution permissions cannot probe loopback ports; ask Codex to rerun with the required tool permission.')
            return False


def sql_quote(value):
    return "'" + value.replace('\\', '\\\\').replace("'", "''") + "'"


def bootstrap_sql(env):
    return '\n'.join([
        "ALTER USER 'root'@'localhost' IDENTIFIED BY " + sql_quote(env['MYSQL_ROOT_PASSWORD']) + ';',
        'CREATE DATABASE IF NOT EXISTS `' + env['MYSQL_DATABASE'] + '` CHARACTER SET utf8mb4;',
        'CREATE USER IF NOT EXISTS ' + sql_quote(env['MYSQL_USER']) + "@'127.0.0.1' IDENTIFIED BY " + sql_quote(env['MYSQL_PASSWORD']) + ';',
        'ALTER USER ' + sql_quote(env['MYSQL_USER']) + "@'127.0.0.1' IDENTIFIED BY " + sql_quote(env['MYSQL_PASSWORD']) + ';',
        'GRANT ALL PRIVILEGES ON `' + env['MYSQL_DATABASE'] + '`.* TO ' + sql_quote(env['MYSQL_USER']) + "@'127.0.0.1';", ''])


def mysql_options(env):
    # Client reads credentials from a private file, never the command line.
    def quote(value):
        return '"' + value.replace('\\', '\\\\').replace('"', '\\"') + '"'
    return '[client]\nuser=' + quote(env['MYSQL_USER']) + '\npassword=' + quote(env['MYSQL_PASSWORD']) + '\nhost=127.0.0.1\nprotocol=TCP\nport=' + env['LOCAL_MYSQL_PORT'] + '\n'


def mysql_runtime_paths(tools):
    runtime_tools = dict(tools)
    if os.name == 'nt':
        # Keep the portable database runtime and its data in this project.
        # This avoids AppData writes and keeps the local-only boundary clear.
        runtime_root = STATE / 'mysql-runtime'
        source_root = Path(tools['mysqld']).parent.parent
        mysql_root = runtime_root / 'mysql'
        if not (mysql_root / 'bin' / 'mysqld.exe').is_file():
            private_dir(runtime_root)
            shutil.copytree(source_root, mysql_root, dirs_exist_ok=True)
        runtime_tools['mysqld'] = str(mysql_root / 'bin' / 'mysqld.exe')
        runtime_tools['mysql'] = str(mysql_root / 'bin' / 'mysql.exe')
        if not (mysql_root / 'share' / 'english' / 'errmsg.sys').is_file():
            raise RuntimeErrorSafe('Local MySQL runtime copy is incomplete; ask IT to check available disk space.')
        # This bundled MySQL build cannot correctly parse a Unicode basedir.
        # A temporary SUBST drive gives it an ASCII alias without moving any files.
        drive = project_ascii_drive()
        alias_root = Path(drive + ':\\')
        relative_runtime = runtime_root.relative_to(ROOT)
        alias_runtime = alias_root / relative_runtime
        alias_mysql = alias_runtime / 'mysql'
        relative_tools = Path(runtime_tools['mysqld']).relative_to(ROOT)
        runtime_tools['mysqld'] = str(alias_root / relative_tools)
        runtime_tools['mysql'] = str(alias_root / Path(runtime_tools['mysql']).relative_to(ROOT))
        return (runtime_tools, alias_mysql, alias_runtime / 'data',
                alias_runtime / 'bootstrap.sql', alias_runtime / 'client.cnf', alias_runtime)
    return runtime_tools, Path(STATE / 'mysql-runtime') / 'mysql', STATE / 'mysql-data', STATE / 'mysql-bootstrap.sql', STATE / 'mysql-client.cnf', ROOT


def project_ascii_drive():
    marker = STATE / 'mysql-drive.txt'
    result = subprocess.run(['subst'], capture_output=True, text=True, encoding='mbcs', errors='replace')
    mappings = {}
    for line in result.stdout.splitlines():
        match = re.match(r'^([A-Z]):\\: => (.+)$', line.strip(), re.IGNORECASE)
        if match:
            mappings[match.group(1).upper()] = os.path.normcase(os.path.abspath(match.group(2).strip()))
    expected = os.path.normcase(os.path.abspath(str(ROOT)))
    if marker.is_file():
        saved = marker.read_text(encoding='ascii').strip().upper()
        if saved in mappings:
            if mappings[saved] != expected:
                raise RuntimeErrorSafe('Saved temporary drive letter is used by another folder; no mapping was changed.')
            return saved
    used = {chr(letter) for letter in range(ord('A'), ord('Z') + 1)
            if ctypes_drive_in_use(letter)} | set(mappings)
    for letter in 'ZYXWVUTSRQ':
        if letter not in used:
            mapped = subprocess.run(['subst', letter + ':', str(ROOT)], capture_output=True, text=True)
            if mapped.returncode != 0:
                continue
            write_private(marker, letter)
            return letter
    raise RuntimeErrorSafe('Could not create a temporary ASCII drive alias for MySQL; no files were moved.')


def ctypes_drive_in_use(letter):
    import ctypes
    mask = ctypes.windll.kernel32.GetLogicalDrives()
    return bool(mask & (1 << (letter - ord('A'))))


def remove_project_ascii_drive():
    marker = STATE / 'mysql-drive.txt'
    if not marker.is_file():
        return
    letter = marker.read_text(encoding='ascii').strip().upper()
    result = subprocess.run(['subst'], capture_output=True, text=True, encoding='mbcs', errors='replace')
    pattern = r'^' + re.escape(letter) + r':\\: => (.+)$'
    match = next((re.match(pattern, line.strip(), re.IGNORECASE)
                  for line in result.stdout.splitlines()
                  if re.match(pattern, line.strip(), re.IGNORECASE)), None)
    if match and os.path.normcase(os.path.abspath(match.group(1).strip())) == os.path.normcase(os.path.abspath(str(ROOT))):
        subprocess.run(['subst', letter + ':', '/d'], check=False, capture_output=True)
    marker.unlink(missing_ok=True)


def wait_until(check, record, timeout, label):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if not owns(record):
            raise RuntimeErrorSafe(label + ' exited; inspect redacted logs with local.py logs.')
        if check():
            return
        time.sleep(0.5)
    raise RuntimeErrorSafe(label + ' readiness timed out; inspect redacted logs with local.py logs.')


def http_ok(url):
    try:
        with urllib.request.urlopen(url, timeout=2) as response:
            return response.status == 200
    except (OSError, urllib.error.URLError):
        return False


def database_ok(tools, options, database):
    try:
        result = subprocess.run([tools['mysql'], '--defaults-extra-file=' + str(options), database,
                                 '--batch', '--skip-column-names', '--execute=SELECT 1'],
                                capture_output=True, timeout=4)
        return result.returncode == 0 and result.stdout.strip() == b'1'
    except (OSError, subprocess.SubprocessError):
        return False


def probe_database(tools, env):
    if not tools.get('mysql'):
        return False
    runtime_tools, mysql_root, datadir, initfile, _, cwd = mysql_runtime_paths(tools)
    options = cwd / ('mysql-probe-' + str(os.getpid()) + '.cnf')
    try:
        write_private(options, mysql_options(env))
        return database_ok(runtime_tools, options, env['MYSQL_DATABASE'])
    finally:
        options.unlink(missing_ok=True)


def spawn(name, command, marker, env, records, cwd=None):
    private_dir(STATE / 'logs')
    logfile = STATE / 'logs' / (name + '.log')
    fd = os.open(str(logfile), os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
    with os.fdopen(fd, 'ab') as output:
        process = subprocess.Popen(command, cwd=str(cwd or ROOT), env=env, stdin=subprocess.DEVNULL,
                                   stdout=output, stderr=subprocess.STDOUT,
                                   start_new_session=(os.name != 'nt'))
    CHILDREN[process.pid] = process
    identity = None
    for _ in range(20):
        identity = process_identity(process.pid)
        if identity and marker in (identity['command'] or ''):
            break
        if process.poll() is not None:
            break
        time.sleep(0.05)
    if not identity or marker not in (identity['command'] or ''):
        # This Popen handle proves ownership even before the identity can be recorded.
        process.terminate()
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
        raise RuntimeErrorSafe('Could not establish process identity for ' + name)
    record = dict(identity, pid=process.pid, marker=marker)
    records[name] = record
    try:
        save_processes(records)
    except BaseException:
        # The caller cannot clean a process whose spawn() never returned.
        process.terminate()
        try:
            process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(timeout=5)
        CHILDREN.pop(process.pid, None)
        records.pop(name, None)
        raise
    return record


def save_processes(records):
    write_private(STATE / 'processes.json', json.dumps(records, indent=2) + '\n')


def terminate_owned(record):
    if not owns(record):
        return False
    try:
        os.kill(record['pid'], signal.SIGTERM)
        deadline = time.monotonic() + 15
        while owns(record) and time.monotonic() < deadline:
            time.sleep(0.1)
        if owns(record):
            os.kill(record['pid'], signal.SIGKILL if os.name != 'nt' else signal.SIGTERM)
        child = CHILDREN.pop(record['pid'], None)
        if child:
            child.wait(timeout=10)
        return True
    except ProcessLookupError:
        return True


def cleanup_started(records, launched):
    for name in reversed(launched):
        record = records.get(name)
        if record and terminate_owned(record):
            records.pop(name, None)
    save_processes(records)


def start():
    env = read_env()
    tools = require_tools()
    jar, dist = artifact_paths()
    if not jar.is_file() or not dist.is_file() or not (ROOT / 'frontend/node_modules/vite/bin/vite.js').is_file():
        raise RuntimeErrorSafe('工具还没有准备完成。请先双击“首次准备.bat”；看到“准备完成”后再双击“启动工具.bat”。')
    previous_build = read_json(STATE / 'verification.json', {}).get('native', {}).get('build', {})
    if previous_build.get('status') != 'passed' or previous_build.get('source_fingerprint') != source_fingerprint():
        raise RuntimeErrorSafe('当前项目还没有一次成功的准备记录。请先双击“首次准备.bat”，直到看到“准备完成”。')
    records = read_json(STATE / 'processes.json', {})
    runtime_tools, mysql_root, datadir, initfile, options, mysql_cwd = mysql_runtime_paths(tools)
    alive = [name for name, record in records.items() if owns(record)]
    if alive:
        if set(alive) in ({'mysql', 'backend', 'frontend'}, {'backend', 'frontend'}) and probe_database(tools, env) and http_ok('http://127.0.0.1:' + env['LOCAL_BACKEND_PORT'] + '/api/health') and http_ok('http://127.0.0.1:' + env['APP_PORT']):
            print('Native services already running; readiness passed.')
            return
        raise RuntimeErrorSafe('Some project processes are still running; run local.py stop before recovering.')
    for key in ('APP_PORT', 'LOCAL_BACKEND_PORT'):
        if not port_free(env[key]):
            raise RuntimeErrorSafe('Port ' + env[key] + ' is occupied. Existing processes were preserved; ask Codex to select a free port.')
    external_mysql = False
    if not port_free(env['LOCAL_MYSQL_PORT']):
        if probe_database(tools, env):
            external_mysql = True
            print('Reusing the responding local database; it will not be stopped by this tool.')
        else:
            raise RuntimeErrorSafe('Database port ' + env['LOCAL_MYSQL_PORT'] + ' is occupied and does not accept this tool’s local credentials. Existing processes were preserved.')
    records = {}
    launched = []
    private_dir(STATE)
    record_verification('runtime', 'running')
    try:
        initialized = False
        if not external_mysql and not datadir.exists():
            private_dir(datadir)
            result = subprocess.run([runtime_tools['mysqld'], '--no-defaults', '--basedir=' + str(mysql_root), '--initialize-insecure', '--datadir=' + str(datadir)], capture_output=True, env=tool_environment(runtime_tools), cwd=str(mysql_cwd), timeout=120)
            if result.returncode:
                # Preserve initialization diagnostics but never expose arbitrary command output.
                write_private(STATE / 'logs/mysql-initialize.log', redact((result.stderr + result.stdout).decode(errors='replace'), env))
                raise RuntimeErrorSafe('MySQL initialization failed; retained directory requires Codex inspection.')
            initialized = True
        elif not external_mysql and not (datadir / 'mysql').is_dir():
            raise RuntimeErrorSafe('MySQL data directory is incomplete; preserved for Codex inspection.')
        # Existing databases retain their credentials. Editing .env is not a migration.
        if not external_mysql:
            if initialized:
                write_private(initfile, bootstrap_sql(env))
            write_private(options, mysql_options(env))
            command = [runtime_tools['mysqld'], '--no-defaults', '--basedir=' + str(mysql_root), '--datadir=' + str(datadir),
                       '--port=' + env['LOCAL_MYSQL_PORT'], '--bind-address=127.0.0.1',
                       '--mysqlx=0',
                       '--pid-file=' + str(mysql_cwd / 'mysql.pid'), '--tmpdir=' + str(mysql_cwd)]
            if initialized:
                command.append('--init-file=' + str(initfile))
            if os.name != 'nt':
                # macOS Unix sockets have short path limits; project paths can be much longer.
                socket_id = hashlib.sha256(str(ROOT).encode()).hexdigest()[:20]
                command.append('--socket=' + str(Path(tempfile.gettempdir()) / ('tool-' + socket_id + '.sock')))
            record = spawn('mysql', command, str(datadir), tool_environment(runtime_tools), records, cwd=mysql_cwd)
            launched.append('mysql')
            wait_until(lambda: database_ok(runtime_tools, options, env['MYSQL_DATABASE']), record, 90, 'MySQL')
            initfile.unlink(missing_ok=True)
        else:
            write_private(options, mysql_options(env))
        runtime_env = tool_environment(tools)
        ffmpeg_default = ROOT / '.local/tools/ffmpeg/package/ffmpeg-9.1-essentials_build/bin/ffmpeg.exe'
        ffprobe_default = ffmpeg_default.with_name('ffprobe.exe')
        whisper_default = ROOT / '.local/tools/whisper.cpp/whisper-cli.exe'
        ocr_python = ROOT / '.local/toolchains/ocr/Scripts/python.exe'
        ocr_worker = ROOT / '.local/tools/rapidocr/worker.py'
        runtime_env.update(
            SHOTFLOW_FFMPEG=str(ffmpeg_default),
            SHOTFLOW_FFPROBE=str(ffprobe_default),
            SHOTFLOW_WHISPER=str(whisper_default),
            SHOTFLOW_OCR_PYTHON=str(ocr_python if ocr_python.is_file() else tools['python']),
            SHOTFLOW_OCR_WORKER=str(ocr_worker),
        )
        runtime_env.update({key: value for key, value in env.items() if key.startswith('APP_')})
        runtime_env.update(DB_URL='jdbc:mysql://127.0.0.1:' + env['LOCAL_MYSQL_PORT'] + '/' + env['MYSQL_DATABASE'] + '?useUnicode=true&characterEncoding=utf8&connectionTimeZone=UTC&forceConnectionTimeZoneToSession=true&preserveInstants=true&allowPublicKeyRetrieval=true&sslMode=DISABLED',
                           DB_USERNAME=env['MYSQL_USER'], DB_PASSWORD=env['MYSQL_PASSWORD'],
                           DB_INIT_MODE=env.get('DB_INIT_MODE', 'always'),
                           SERVER_ADDRESS='127.0.0.1', SERVER_PORT=env['LOCAL_BACKEND_PORT'])
        record = spawn('backend', [tools['java'], '-jar', str(jar)], str(jar), runtime_env, records)
        launched.append('backend')
        wait_until(lambda: http_ok('http://127.0.0.1:' + env['LOCAL_BACKEND_PORT'] + '/api/health'), record, 90, 'Backend')
        drive = project_ascii_drive()
        alias_root = Path(drive + ':\\')
        frontend_root = alias_root / 'frontend'
        vite = frontend_root / 'node_modules/vite/bin/vite.js'
        frontend_env = tool_environment(tools)
        frontend_env['TOOL_API_TARGET'] = 'http://127.0.0.1:' + env['LOCAL_BACKEND_PORT']
        record = spawn('frontend', [tools['node'], str(vite), str(frontend_root), '--host', '127.0.0.1', '--port', env['APP_PORT'], '--strictPort'], str(vite), frontend_env, records, cwd=frontend_root)
        launched.append('frontend')
        wait_until(lambda: http_ok('http://127.0.0.1:' + env['APP_PORT']), record, 30, 'Frontend')
        record_verification('runtime', 'passed', 'Isolated MySQL query, backend health and frontend HTTP passed; business/browser acceptance is separate.')
        print('Native preview ready: http://127.0.0.1:' + env['APP_PORT'])
        print('Data: ' + str(datadir) + '; use local.py stop to stop this project.')
    except BaseException:
        cleanup_started(records, launched)
        record_verification('runtime', 'failed')
        raise
    finally:
        initfile.unlink(missing_ok=True)
        options.unlink(missing_ok=True)


def stop():
    records = read_json(STATE / 'processes.json', {})
    unknown = []
    for name in ('frontend', 'backend', 'mysql'):
        record = records.get(name)
        if record:
            if terminate_owned(record):
                print('Stopped project ' + name)
            elif process_identity(record.get('pid', 0)):
                print('Skipped unverified PID for ' + name + '; no signal sent.')
                unknown.append(name)
                continue
            records.pop(name, None)
    save_processes(records)
    print('Verified project processes stopped; database files retained.')
    if unknown:
        print('Unverified PID records retained for Codex inspection: ' + ', '.join(unknown))
    else:
        remove_project_ascii_drive()
    return not unknown


def status():
    env = read_env()
    records = read_json(STATE / 'processes.json', {})
    report = {name: {'owned_running': owns(records.get(name)),
                     'pid': records.get(name, {}).get('pid')} for name in ('mysql', 'backend', 'frontend')}
    report['mysql']['database_query_ok'] = probe_database(locate_tools(), env)
    report['mysql']['managed_by_tool'] = report['mysql']['owned_running']
    report['backend']['http_ok'] = report['backend']['owned_running'] and http_ok('http://127.0.0.1:' + env['LOCAL_BACKEND_PORT'] + '/api/health')
    report['frontend']['http_ok'] = report['frontend']['owned_running'] and http_ok('http://127.0.0.1:' + env['APP_PORT'])
    print(json.dumps(report, indent=2))
    return report['mysql']['database_query_ok'] and report['backend']['http_ok'] and report['frontend']['http_ok']


def logs(service, lines):
    env = read_env()
    for name in ('mysql', 'backend', 'frontend') if service == 'all' else (service,):
        path = STATE / 'logs' / (name + '.log')
        print('[' + name + ']')
        if path.is_file():
            print(redact('\n'.join(path.read_text(encoding='utf-8', errors='replace').splitlines()[-lines:]), env))
        else:
            print('No log yet.')
        if name == 'mysql':
            initialize = STATE / 'logs/mysql-initialize.log'
            if initialize.is_file():
                print('[mysql-initialize]')
                print(redact('\n'.join(initialize.read_text(encoding='utf-8', errors='replace').splitlines()[-lines:]), env))


@contextmanager
def operation_lock():
    """Serialize mutations; a crashed CLI lock is recoverable without touching services."""
    private_dir(STATE)
    lock = STATE / 'operation.lock'
    owner = lock / 'owner.json'
    for attempt in range(2):
        try:
            lock.mkdir(mode=0o700)
            break
        except FileExistsError:
            info = read_json(owner, {})
            if info.get('project') != str(ROOT) or not isinstance(info.get('pid'), int):
                raise RuntimeErrorSafe('Unrecognized operation lock; ask Codex to inspect .local/operation.lock.')
            identity = process_identity(info['pid'])
            if identity and identity == info.get('identity'):
                raise RuntimeErrorSafe('Another project lifecycle command is running; wait for it to finish.')
            # A PID with a different creation identity cannot own this lock.
            owner.unlink()
            lock.rmdir()
    else:
        raise RuntimeErrorSafe('Could not acquire project operation lock.')
    try:
        write_private(owner, json.dumps({'project': str(ROOT), 'pid': os.getpid(),
                                        'identity': process_identity(os.getpid())}))
        yield
    finally:
        owner.unlink(missing_ok=True)
        lock.rmdir()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    probe = commands.add_parser('doctor', help='Check pinned native toolchain; never installs software')
    probe.add_argument('--json', action='store_true')
    for command in ('build', 'start', 'stop', 'status'):
        commands.add_parser(command)
    log = commands.add_parser('logs')
    log.add_argument('service', choices=('all', 'mysql', 'backend', 'frontend'), nargs='?', default='all')
    log.add_argument('--lines', type=int, default=80)
    args = parser.parse_args()
    try:
        if args.command == 'doctor':
            _, report = doctor(not args.json)
            if args.json:
                print(json.dumps(report, indent=2))
            return 0 if report['ok'] else 1
        if args.command == 'logs':
            logs(args.service, max(1, min(args.lines, 2000)))
        elif args.command == 'status':
            return 0 if status() else 1
        else:
            with operation_lock():
                result = globals()[args.command]()
                if result is False:
                    return 1
        return 0
    except (RuntimeErrorSafe, OSError, subprocess.SubprocessError) as error:
        # Expected errors contain no raw child-process output or credentials.
        print('ERROR: ' + str(error), file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print('Interrupted; any newly started processes were cleaned up.', file=sys.stderr)
        return 130


if __name__ == '__main__':
    sys.exit(main())


