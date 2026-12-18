#!/usr/bin/env python3
"""Export reviewed source/configuration only; never export developer runtime state."""
import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
import re
import shutil
from pathlib import Path
import sys
import zipfile

EXACT = {
    "README.md", ".gitignore", ".env.example", "compose.yaml",
    "backend/pom.xml", "backend/Dockerfile", "backend/.dockerignore",
    "backend/ContainerHealthcheck.java", "frontend/package.json", "frontend/package-lock.json", "frontend/.npmrc",
    "frontend/Dockerfile", "frontend/.dockerignore", "frontend/nginx.conf",
    "frontend/index.html", "frontend/vite.config.js", "frontend/vite.config.ts",
    "frontend/tsconfig.json", "首次准备.bat", "启动工具.bat", "停止工具.bat", "local.py", "scripts/package_delivery.py", "scripts/doctor.sh", "scripts/doctor.ps1",
}
TREES = {
    "examples": {".json"},
    "backend/src": {".java", ".xml", ".yml", ".yaml", ".properties", ".sql", ".json"},
    "frontend/src": {".vue", ".js", ".ts", ".css", ".scss", ".svg", ".json", ".png", ".jpg", ".webp", ".gif", ".woff", ".woff2", ".ttf", ".eot"},
    "frontend/public": {".png", ".svg", ".jpg", ".jpeg", ".ico", ".webp", ".gif", ".json", ".woff", ".woff2", ".ttf", ".eot"},
    "frontend/scripts": {".mjs", ".js", ".ts"},
    "docs": {".md", ".png", ".svg", ".jpg", ".jpeg", ".webp", ".gif", ".pdf"},
    "database/migrations": {".sql"},
    "scripts": {".py", ".sh", ".ps1", ".js", ".mjs"},
}
# Explicit extensionless Java test provider configuration, not a blanket resource copy.
EXACT.add("backend/src/test/resources/mockito-extensions/org.mockito.plugins.MockMaker")
DENIED_DIRS = {"node_modules", "target", "dist", "__pycache__", ".git", ".local", ".idea", ".vscode"}
RUNTIME_ROOTS = {"data", "logs", "uploads", "backups", "coverage", "output", "tmp", "runtime"}
RUNTIME_PREFIXES = {
    "backend/data", "backend/logs", "backend/uploads", "backend/backups", "backend/runtime",
    "frontend/logs", "frontend/coverage", "frontend/uploads", "frontend/runtime",
    "database/data", "database/backups", "database/dumps",
}
PRIVATE_SUFFIXES = {".env", ".log", ".db", ".sqlite", ".sqlite3", ".dump", ".pem", ".key", ".p12", ".pfx", ".har", ".zip", ".tar", ".gz", ".7z", ".rar"}
PRIVATE_NAMES = {"credentials.json", "secrets.json", "cookies.json", "cookies.txt", "browser-state.json", "storage-state.json", "storagestate.json", "auth-state.json", "authstate.json", "localstorage.json", "sessionstorage.json"}
BINARY_SUFFIXES = {".png", ".jpg", ".jpeg", ".ico", ".webp", ".gif", ".woff", ".woff2", ".ttf", ".eot", ".pdf"}


def excluded(relative):
    path = Path(relative)
    return (any(part in DENIED_DIRS for part in path.parts)
            or path.parts[0] in RUNTIME_ROOTS
            or any(relative == prefix or relative.startswith(prefix + '/') for prefix in RUNTIME_PREFIXES)
            or (path.name.startswith(".env") and path.name != ".env.example")
            or path.name.lower() in PRIVATE_NAMES
            or path.suffix.lower() == '.sql' and path.name.lower().startswith(('backup', 'dump'))
            or path.suffix.lower() in PRIVATE_SUFFIXES
            or any(part.startswith('.') for part in path.parts)
            and relative not in EXACT)


def reviewed_paths(paths):
    result = set()
    for value in paths:
        path = Path(value)
        if path.is_absolute() or '..' in path.parts or not path.parts:
            raise ValueError("Review paths must be project-relative files without '..'")
        result.add(path.as_posix())
    return result



def digest(data):
    return hashlib.sha256(data).hexdigest()


def snapshot(root, includes=(), excludes=()):
    root = Path(root)
    if root.is_symlink():
        raise ValueError("Project root must not be a symlink")
    root = root.resolve(strict=True)
    result = {}
    includes, excludes = reviewed_paths(includes), reviewed_paths(excludes)
    for relative in includes:
        if excluded(relative):
            raise ValueError(f"Private/runtime path cannot be included: {relative}")
        if not (root / relative).is_file():
            raise ValueError(f"Included file is missing: {relative}")
    if includes & excludes:
        raise ValueError("A file cannot be both included and excluded")

    def add(relative):
        if relative in excludes or excluded(relative):
            return
        path = root / relative
        for candidate in (path, *path.parents):
            if candidate == root:
                break
            if candidate.is_symlink():
                raise ValueError(f"Symlink not allowed in delivery sources: {relative}")
        if path.is_file():
            result[relative] = path.read_bytes()

    for relative in sorted(EXACT | includes):
        add(relative)
    for relative, suffixes in TREES.items():
        base = root / relative
        if base.is_symlink():
            raise ValueError(f"Symlink not allowed in delivery sources: {relative}")
        if not base.is_dir():
            continue
        # os.walk never follows directory links; reject them so omissions are visible.
        for directory, names, files in os.walk(base, followlinks=False):
            names[:] = sorted(name for name in names if not name.startswith('.') and name not in DENIED_DIRS)
            for name in names:
                if (Path(directory) / name).is_symlink():
                    raise ValueError("Symlink directory not allowed in delivery sources")
            for name in sorted(files):
                if name.startswith('.') or Path(name).suffix not in suffixes:
                    continue
                add((Path(directory) / name).relative_to(root).as_posix())
    for required in ("README.md", ".env.example", "compose.yaml", "backend/pom.xml", "backend/src/main/resources/schema.sql", "frontend/package.json", "frontend/package-lock.json", "frontend/.npmrc", "local.py", "docs/运维交付.md"):
        if required not in result:
            raise ValueError(f"Required delivery source missing: {required}")
    return dict(sorted(result.items()))



def inspect_sources(root, files, excludes=()):
    """Conservative preflight, not a proof that all business/private data is absent."""
    root = Path(root).resolve(strict=True)
    excludes = reviewed_paths(excludes)
    omitted = []
    for directory, names, names_files in os.walk(root, followlinks=False):
        names[:] = sorted(name for name in names
                          if not excluded((Path(directory) / name).relative_to(root).as_posix()))
        for name in names:
            path = Path(directory) / name
            if path.is_symlink():
                omitted.append(path.relative_to(root).as_posix() + ' (symlink directory)')
        for name in sorted(names_files):
            relative = (Path(directory) / name).relative_to(root).as_posix()
            if relative not in files and relative not in excludes and not excluded(relative):
                omitted.append(relative)
    secrets = set()
    for env in root.glob('.env*'):
        if env.name == '.env.example' or env.is_symlink() or not env.is_file():
            continue
        for line in env.read_text(encoding='utf-8', errors='replace').splitlines():
            key, separator, value = line.partition('=')
            value = value.strip().strip("\"'")
            if (separator and re.search(r'(?i)password|secret|token|api.?key', key)
                    and len(value) >= 8 and not value.startswith(('CHANGE_ME', '${'))):
                secrets.add(value.encode())
    findings = []
    # Values are deliberately never included in errors or reports.
    literal = re.compile(r"(?i)(?<![a-z0-9_:.-])[\"']?(?:[a-z0-9_.-]*(?:password|secret|token)|api[_-]?key)[\"']?\s*[:=]\s*[\"']([^\"'\n]{8,})[\"']")
    unquoted = re.compile(r'(?im)^\s*(?:export\s+)?(?:[a-z0-9_.-]*(?:password|secret|token)|api[_-]?key)\s*[:=]\s*([a-z0-9_./+=:@!#$%&*?~-]{8,})\s*$')
    private_key = re.compile(r'-----BEGIN (?:[A-Z]+ )?PRIVATE' + r' KEY-----')
    bearer = re.compile(r'(?i)bearer\s+[a-z0-9_./+=-]{20,}')
    for relative, content in files.items():
        if any(secret in content for secret in secrets):
            findings.append({'path': relative, 'reason': 'contains a private environment secret'})
        if Path(relative).suffix.lower() in BINARY_SUFFIXES:
            continue
        text = content.decode('utf-8', errors='replace')
        if private_key.search(text):
            findings.append({'path': relative, 'reason': 'contains a private key'})
        is_test = ('/src/test/' in relative or '/tests/' in relative
                   or Path(relative).name.startswith(('test_', 'test-'))
                   or Path(relative).stem.endswith(('.test', '.spec'))
                   or relative.startswith('frontend/scripts/check-'))
        if is_test:
            continue  # Fixed test examples are permitted; real .env secrets above are still rejected.
        for match in [*literal.finditer(text), *unquoted.finditer(text)]:
            value = match.group(1)
            if (value.startswith(('${', '$', 'CHANGE_ME', '<', 'replace-', 'example-', 'test-', 'mock-'))
                    or value in {'password', 'current-password', 'new-password', 'currentPassword', 'newPassword', 'confirmPassword'}
                    or not re.fullmatch(r'[a-zA-Z0-9_./+=:@!#$%&*?~-]{8,}', value)):
                continue
            findings.append({'path': relative, 'reason': 'possible hardcoded credential; review this file'})
            break
        if bearer.search(text):
            findings.append({'path': relative, 'reason': 'possible embedded bearer credential'})
    return {'files': sorted(files), 'omitted': sorted(omitted), 'findings': findings,
            'note': 'Checks cover paths, known local secrets and obvious text credentials; review business samples, documents and binary assets manually.'}


def checked_sources(root, includes=(), excludes=(), require_complete=False):
    files = snapshot(root, includes, excludes)
    report = inspect_sources(root, files, excludes)
    if report['findings']:
        details = '; '.join(item['path'] + ': ' + item['reason'] for item in report['findings'])
        raise ValueError('Sensitive content review required: ' + details)
    if require_complete and report['omitted']:
        raise ValueError('Unreviewed files omitted; inspect --check, then use --include/--exclude: '
                         + ', '.join(report['omitted']))
    return files


def delivery_destination(root, output):
    root = Path(root).resolve(strict=True)
    output = Path(output).absolute()
    if output == root or root in output.resolve().parents:
        raise ValueError('Delivery destination must be outside the source project')
    return output


def export_directory(root, output, includes=(), excludes=()):
    output = delivery_destination(root, output)
    files = checked_sources(root, includes, excludes, require_complete=True)
    output.mkdir(mode=0o700)  # Exclusive creation also rejects existing/dangling links.
    try:
        for relative, content in files.items():
            path = output / relative
            path.parent.mkdir(parents=True, exist_ok=True)
            with path.open('xb') as stream:
                stream.write(content)
    except BaseException:
        shutil.rmtree(output)  # Only the fresh directory reserved by this invocation.
        raise
    return {'output': str(output), 'files': len(files), 'status': 'exported; build/runtime acceptance is separate'}


def fingerprints(files):
    hashes = {name: digest(data) for name, data in files.items()}
    fingerprint = digest(json.dumps(hashes, sort_keys=True, separators=(',', ':')).encode())
    return hashes, fingerprint


def verification_record(path, fingerprint):
    result = {"native": {"status": "unknown"}, "container": {"status": "unknown"}}
    if path is None:
        return result
    value = json.loads(Path(path).read_text(encoding="utf-8"))
    if not isinstance(value, dict):
        raise ValueError("Verification must be a JSON object")
    if value.get("source_fingerprint") != fingerprint:
        raise ValueError("Verification fingerprint differs from current sources; retest before packaging")
    for mode in result:
        record = value.get(mode, {"status": "unknown"})
        if not isinstance(record, dict):
            raise ValueError(f"{mode} verification must be an object")
        if record.get("status") not in {"unknown", "passed", "failed"}:
            raise ValueError(f"Invalid {mode} verification status")
        if record["status"] != "unknown":
            if not all(record.get(key) for key in ("checked_at", "commands", "evidence")):
                raise ValueError(f"{mode} verification requires checked_at, commands and evidence")
            if not all(isinstance(record[key], str) for key in ('checked_at', 'evidence')):
                raise ValueError("Verification time and evidence must be strings")
            if not isinstance(record["commands"], list) or not all(isinstance(item, str) for item in record["commands"]):
                raise ValueError("Verification commands must be a list of redacted command strings")
        result[mode] = {key: record[key] for key in ("status", "checked_at", "commands", "evidence") if key in record}
    return result


def package(root, output, verification=None, includes=(), excludes=()):
    output = delivery_destination(root, output)
    files = checked_sources(root, includes, excludes)
    hashes, fingerprint = fingerprints(files)
    manifest = {
        "format": 1, "created_at": datetime.now(timezone.utc).isoformat(),
        "baseline": {"java": "17", "spring_boot": "3.5.16", "vue": "3 (package-lock.json)",
                     "node_build": "22", "maven_build": "3.9", "mysql": "8.4"},
        "source_fingerprint": fingerprint, "files": hashes,
        "verification": verification_record(verification, fingerprint),
        "verification_scope": "Recorded evidence for these sources; requires separate browser and ops acceptance.",
    }
    output = Path(output)
    # Exclusive create also protects existing/dangling symlinks. No source mutation.
    with output.open('xb') as stream:
        try:
            with zipfile.ZipFile(stream, 'w', zipfile.ZIP_DEFLATED) as archive:
                for name, content in files.items():
                    archive.writestr(name, content)
                archive.writestr("DELIVERY_MANIFEST.json", json.dumps(manifest, ensure_ascii=False, indent=2) + '\n')
        except BaseException:
            stream.close()
            output.unlink(missing_ok=True)
            raise
    return manifest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, default=Path(__file__).resolve().parents[1])
    action = parser.add_mutually_exclusive_group(required=True)
    action.add_argument('--output', type=Path, help='New ZIP path; existing paths are never overwritten')
    action.add_argument('--fingerprint', action='store_true')
    action.add_argument('--directory', type=Path, help='New clean source directory outside the project; no manifest or runtime data')
    action.add_argument('--check', action='store_true', help='Report omitted files and content findings without writing anything')
    parser.add_argument('--include', action='append', default=[], help='Reviewed extra project-relative source file; repeat as needed')
    parser.add_argument('--exclude', action='append', default=[], help='Reviewed project-relative file to omit; repeat as needed')
    parser.add_argument('--verification', type=Path, help='Optional redacted evidence JSON with matching source_fingerprint')
    args = parser.parse_args()
    try:
        if args.verification and (args.directory or args.check):
            raise ValueError('--verification applies only to optional ZIP archives')
        if args.check:
            files = snapshot(args.root, args.include, args.exclude)
            report = inspect_sources(args.root, files, args.exclude)
            print(json.dumps(report, ensure_ascii=False, indent=2))
            return 1 if report['findings'] or report['omitted'] else 0
        if args.directory:
            print(json.dumps(export_directory(args.root, args.directory, args.include, args.exclude), ensure_ascii=False))
        elif args.fingerprint:
            print(fingerprints(snapshot(args.root, args.include, args.exclude))[1])
        else:
            manifest = package(args.root, args.output, args.verification, args.include, args.exclude)
            print(json.dumps({"output": str(args.output.resolve()), "source_fingerprint": manifest['source_fingerprint'],
                              "verification": {mode: value['status'] for mode, value in manifest['verification'].items()}}, ensure_ascii=False))
        return 0
    except (ValueError, OSError, json.JSONDecodeError) as error:
        print(f"Delivery failed: {error}", file=sys.stderr)
        return 1


if __name__ == '__main__':
    raise SystemExit(main())

