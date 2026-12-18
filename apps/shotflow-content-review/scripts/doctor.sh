#!/bin/sh
# Read-only prerequisites check. Requires only the operating system shell/tools.
# Native by default; --mode container checks optional local Docker delivery.
# It does not install software, start services or inspect secrets.
set -u
mode=native
case "$#" in
    0) ;;
    2) if [ "$1" = --mode ]; then mode=$2; else printf 'ERROR=invalid_arguments\n' >&2; exit 2; fi ;;
    *) printf 'ERROR=usage_doctor_mode_native_or_container\n' >&2; exit 2 ;;
esac
case "$mode" in native|container) ;; *) printf 'ERROR=invalid_mode\n' >&2; exit 2 ;; esac

probe_dir=$(mktemp -d "${TMPDIR:-/tmp}/company-doctor.XXXXXX") || exit 2
cleanup() { rm -rf -- "$probe_dir"; }
trap cleanup 0
trap 'exit 130' INT
trap 'exit 143' TERM HUP

# Bound even an installed-but-stuck Docker client. No watchdog subprocess remains.
run_limited() {
    "$@" >"$probe_dir/stdout" 2>"$probe_dir/stderr" &
    probe_pid=$!
    ticks=0
    while kill -0 "$probe_pid" 2>/dev/null; do
        if [ "$ticks" -ge 5 ]; then
            kill -TERM "$probe_pid" 2>/dev/null || :
            sleep 1
            kill -KILL "$probe_pid" 2>/dev/null || :
            wait "$probe_pid" 2>/dev/null || :
            return 124
        fi
        sleep 1
        ticks=$((ticks + 1))
    done
    wait "$probe_pid"
}

os=$(uname -s 2>/dev/null || printf unknown)
arch=$(uname -m 2>/dev/null || printf unknown)
printf 'OS=%s\nARCH=%s\nMODE=%s\n' "$os" "$arch" "$mode"

python_status=missing
python_path=
python_version=
set -- "${COMPANY_TOOL_PYTHON:-}" python3 python python3.13 python3.12
case "$os" in
    Darwin) set -- "$@" /opt/homebrew/bin/python3 /usr/local/bin/python3 ;;
    Linux) set -- "$@" /usr/local/bin/python3 ;;
esac
[ -z "${COMPANY_TOOL_PYTHON:-}" ] || set -- "$COMPANY_TOOL_PYTHON"
for candidate do
    [ -n "$candidate" ] || continue
    candidate_path=$(command -v "$candidate" 2>/dev/null || :)
    [ -n "$candidate_path" ] || continue
    # macOS can expose a developer-tools stub that opens an installation prompt.
    if [ "$os" = Darwin ] && [ "$candidate_path" = /usr/bin/python3 ]; then
        if ! run_limited xcode-select --print-path; then
            python_status=developer_tools_stub
            continue
        fi
    fi
    if run_limited "$candidate_path" --version; then
        line=$(cat "$probe_dir/stdout")
        case "$line" in
            'Python '*)
                version=${line#Python }
                case "$version" in ''|*[!0-9.a-zA-Z+-]*) continue ;; esac
                major=${version%%.*}
                tail=${version#*.}
                minor=${tail%%.*}
                case "$major:$minor" in
                    *[!0-9:]*|:*|*:) continue ;;
                esac
                python_status=too_old
                python_path=$candidate_path
                python_version=$version
                if [ "$major" -gt 3 ] || { [ "$major" -eq 3 ] && [ "$minor" -ge 9 ]; }; then
                    python_status=ready
                    break
                fi
                ;;
        esac
    fi
done
printf 'PYTHON=%s\nPYTHON_PATH=%s\nPYTHON_VERSION=%s\n' "$python_status" "$python_path" "$python_version"

managers=
for manager in brew apt-get dnf pacman zypper; do
    if command -v "$manager" >/dev/null 2>&1; then
        managers="${managers}${managers:+,}${manager}"
    fi
done
printf 'PACKAGE_MANAGERS=%s\n' "${managers:-none}"

# Probe an executable with validated version parsing only; raw diagnostics stay private.
# Explicit paths allow a project toolchain without changing the user's global PATH.
probe_native() {
    tool=$1
    tool_status=missing
    tool_path=
    tool_version=
    path_candidate=$(command -v "$tool" 2>/dev/null || :)
    case "$tool" in
        java)
            override=${COMPANY_TOOL_JAVA:-}
            set -- "$override" "$path_candidate" "${JAVA_HOME:-/nonexistent}/bin/java"
            case "$os" in
                Darwin) set -- "$@" /opt/homebrew/opt/openjdk@17/bin/java /usr/local/opt/openjdk@17/bin/java /Library/Java/JavaVirtualMachines/*/Contents/Home/bin/java ;;
                Linux) set -- "$@" /usr/lib/jvm/*/bin/java ;;
            esac ;;
        mvn)
            override=${COMPANY_TOOL_MAVEN:-}
            set -- "$override" "$path_candidate" "${MAVEN_HOME:-/nonexistent}/bin/mvn"
            case "$os" in Darwin|Linux) set -- "$@" /opt/homebrew/opt/maven/bin/mvn /usr/local/opt/maven/bin/mvn /opt/maven/bin/mvn ;; esac ;;
        node)
            override=${COMPANY_TOOL_NODE:-}
            set -- "$override" "$path_candidate"
            case "$os" in Darwin|Linux) set -- "$@" /opt/homebrew/opt/node@22/bin/node /usr/local/opt/node@22/bin/node /opt/node22/bin/node ;; esac ;;
        mysql|mysqld)
            if [ "$tool" = mysql ]; then override=${COMPANY_TOOL_MYSQL:-}; else override=${COMPANY_TOOL_MYSQLD:-}; fi
            set -- "$override" "$path_candidate"
            case "$os" in Darwin|Linux) set -- "$@" "/opt/homebrew/opt/mysql@8.4/bin/$tool" "/usr/local/opt/mysql@8.4/bin/$tool" "/usr/local/mysql/bin/$tool" ;; esac ;;
    esac
    [ -z "$override" ] || set -- "$override"
    for candidate_path do
        [ -n "$candidate_path" ] && [ -x "$candidate_path" ] || continue
        tool_status=unusable
        tool_path=$candidate_path
        if [ "$tool" = java ]; then flag=-version; elif [ "$tool" = mvn ]; then flag=-v; else flag=--version; fi
        if ! run_limited "$candidate_path" "$flag"; then
            # An explicit configuration is authoritative; never silently use another runtime.
            [ -z "$override" ] || break
            continue
        fi
        line=$(cat "$probe_dir/stdout" "$probe_dir/stderr")
        version=
        case "$tool" in
            java)
                # Java emits its version on stderr; extract the quoted version token.
                case "$line" in *' version "'*) version=${line#* version \"}; version=${version%%\"*} ;; esac ;;
            mvn)
                case "$line" in 'Apache Maven '*) version=${line#Apache Maven }; version=${version%%[!0-9.]*} ;; esac ;;
            node)
                case "$line" in v*) version=${line#v}; version=${version%%[!0-9.]*} ;; esac ;;
            mysql|mysqld)
                case "$line" in
                    *MariaDB*|*mariadb*) ;;
                    *' Ver '*) version=${line#* Ver }; version=${version%%[!0-9.]*} ;;
                esac ;;
        esac
        case "$version" in ''|*[!0-9.]*|.*) [ -z "$override" ] || break; continue ;; esac
        major=${version%%.*}
        tail=${version#*.}
        minor=${tail%%.*}
        case "$major:$minor" in *[!0-9:]*|:*|*:) [ -z "$override" ] || break; continue ;; esac
        tool_version=$version
        tool_status=unsupported
        case "$tool:$major:$minor" in
            java:17:*) tool_status=ready ;;
            mvn:3:9) tool_status=ready ;;
            node:22:*) if [ "$minor" -ge 12 ]; then tool_status=ready; fi ;;
            mysql:8:4|mysqld:8:4) tool_status=ready ;;
        esac
        [ "$tool_status" != ready ] || break
        [ -z "$override" ] || break
    done
    key=$tool
    case "$tool" in java) key=JAVA ;; mvn) key=MAVEN ;; node) key=NODE ;; mysql) key=MYSQL ;; mysqld) key=MYSQLD ;; esac
    on_path=false
    if [ -n "$tool_path" ] && [ "$tool_path" = "$path_candidate" ]; then on_path=true; fi
    printf '%s=%s\n%s_PATH=%s\n%s_VERSION=%s\n%s_ON_PATH=%s\n' "$key" "$tool_status" "$key" "$tool_path" "$key" "$tool_version" "$key" "$on_path"
    [ "$tool_status" = ready ]
}

if [ "$mode" = native ]; then
    native_ready=true
    for tool_name in java mvn node mysql mysqld; do
        if ! probe_native "$tool_name"; then native_ready=false; fi
    done
    if [ "$python_status" = ready ] && [ "$native_ready" = true ]; then
        printf 'READY=true\nRESULT=ready\n'
        exit 0
    fi
    printf 'READY=false\nRESULT=needs_setup\n'
    exit 2
fi

docker_path=$(command -v docker 2>/dev/null || :)
if [ -z "$docker_path" ] && [ "$os" = Darwin ]; then
    for candidate_path in /Applications/Docker.app/Contents/Resources/bin/docker "$HOME/.docker/bin/docker"; do
        if [ -x "$candidate_path" ]; then docker_path=$candidate_path; break; fi
    done
fi
docker_status=missing
compose_status=missing
daemon_status=not_checked
docker_target=unknown
if [ -n "$docker_path" ]; then
    if run_limited "$docker_path" --version; then docker_status=ready; else docker_status=unusable; fi
    if [ "$docker_status" = ready ]; then
        endpoint=
        if [ -n "${DOCKER_CONTEXT:-}" ]; then
            if run_limited "$docker_path" context inspect "$DOCKER_CONTEXT" --format '{{.Endpoints.docker.Host}}'; then
                endpoint=$(cat "$probe_dir/stdout")
            fi
        elif [ -n "${DOCKER_HOST:-}" ]; then
            endpoint=$DOCKER_HOST
        elif run_limited "$docker_path" context inspect --format '{{.Endpoints.docker.Host}}'; then
            endpoint=$(cat "$probe_dir/stdout")
        fi
        # Do not print the endpoint: remote URLs can include private hostnames or credentials.
        case "$endpoint" in
            unix:///*|npipe:////./pipe/*|npipe:////localhost/pipe/*|tcp://127.0.0.1:*|tcp://localhost:*|tcp://\[::1\]:*) docker_target=local ;;
            ssh://*|tcp://*|http://*|https://*|npipe://*) docker_target=remote ;;
        esac
        if run_limited "$docker_path" compose version --short; then
            compose_version=$(cat "$probe_dir/stdout")
            compose_version=${compose_version#v}
            compose_major=${compose_version%%.*}
            compose_status=unsupported
            case "$compose_major" in
                ''|*[!0-9]*) ;;
                *) if [ "$compose_major" -ge 2 ]; then compose_status=ready; fi ;;
            esac
        fi
        if run_limited "$docker_path" info --format '{{.ServerVersion}}'; then
            daemon_status=ready
        else
            daemon_status=unreachable
        fi
    fi
fi
printf 'DOCKER=%s\nDOCKER_PATH=%s\nCOMPOSE=%s\nDOCKER_DAEMON=%s\nDOCKER_TARGET=%s\n' "$docker_status" "$docker_path" "$compose_status" "$daemon_status" "$docker_target"

if [ "$python_status" = ready ] && [ "$docker_status" = ready ] && [ "$compose_status" = ready ] && [ "$daemon_status" = ready ] && [ "$docker_target" = local ]; then
    printf 'READY=true\nRESULT=ready\n'
    exit 0
fi
printf 'READY=false\nRESULT=needs_setup\n'
exit 2
