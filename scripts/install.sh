#!/usr/bin/env bash
# Builds llama-webui from this clone and installs it for the current user, with a systemd user service that keeps it
# running. Run it again after a `git pull` to update. `usage` below has the options; the tests are in install.test.ts.
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
SERVICE=llama-webui
# First lines of the files this script writes: it only ever replaces or removes a file that has it.
MARKER='# Written by scripts/install.sh of llama-webui'

usage() {
  cat <<'EOF'
Usage: scripts/install.sh [options]

Builds llama-webui from this clone, installs it for the current user and keeps it running with a systemd user
service. Run it again to update: the data and the settings of the service are kept.

Options:
  --bin-dir <dir>   folder of the llama-webui command (default: ~/.local/bin); the build itself goes to
                    ~/.local/lib/llama-webui
  --host <address>  listen address of the service (default: 127.0.0.1); 0.0.0.0 opens it to the local network,
                    without authentication
  --port <port>     port of the service (default: 7860)
  --linger          keep your user services running without a session (loginctl enable-linger)
  --no-service      install the command only
  --uninstall       remove the service, the command and the build; the data folder is kept
  -h, --help        show this help

--host and --port are remembered by the next runs.
EOF
}

step() { printf '\n==> %s\n' "$*"; }
note() { printf '    %s\n' "$*"; }
die() {
  printf 'install.sh: %s\n' "$*" >&2
  exit 1
}
bad_usage() {
  printf 'install.sh: %s (see --help)\n' "$*" >&2
  exit 2
}

# --- Options ---------------------------------------------------------------------------------------------------------

[ -n "${HOME:-}" ] || die 'HOME is not set'
bin_dir=$HOME/.local/bin
host='' port='' linger=0 service=1 uninstall=0

while [ $# -gt 0 ]; do
  case $1 in
    --bin-dir | --host | --port)
      [ -n "${2:-}" ] || bad_usage "$1 needs a value"
      case $1 in
        --bin-dir) bin_dir=$2 ;;
        --host) host=$2 ;;
        --port) port=$2 ;;
      esac
      shift 2
      ;;
    --linger) linger=1 && shift ;;
    --no-service) service=0 && shift ;;
    --uninstall) uninstall=1 && shift ;;
    -h | --help) usage && exit 0 ;;
    *) bad_usage "unknown option $1" ;;
  esac
done

if [ -n "$host" ] && ! [[ $host =~ ^[A-Za-z0-9.:_-]+$ ]]; then bad_usage "invalid --host $host"; fi
if [ -n "$port" ] && ! { [[ $port =~ ^[1-9][0-9]{0,4}$ ]] && [ "$port" -le 65535 ]; }; then
  bad_usage "invalid --port $port"
fi
[ "$service$uninstall" != 01 ] || bad_usage '--no-service does not go with --uninstall'
if [ -n "$host$port" ] || [ "$linger" = 1 ]; then
  [ "$service" = 1 ] || bad_usage '--host, --port and --linger are for the service: not with --no-service'
  [ "$uninstall" = 0 ] || bad_usage '--host, --port and --linger do not go with --uninstall'
fi

[ "$(uname -s)" = Linux ] || die 'llama-webui runs on Linux only'
[ "$EUID" -ne 0 ] || die 'run it as your user, not as root: it installs into your home'

case $bin_dir in /*) ;; *) bin_dir=$PWD/$bin_dir ;; esac
command=$bin_dir/llama-webui
lib_parent=$HOME/.local/lib
lib=$lib_parent/llama-webui
unit_dir=${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user
unit=$unit_dir/$SERVICE.service
drop_ins=$unit.d

# --- What is already there -------------------------------------------------------------------------------------------

exists() { [ -e "$1" ] || [ -L "$1" ]; }
ours() { [ -f "$1" ] && [ ! -L "$1" ] && grep -qF "$MARKER" "$1"; }

# Before anything is built or removed: a command from `npm install -g`, a unit written by hand or another folder stays.
for file in "$command" "$unit"; do
  if [ "$file" = "$unit" ] && [ "$service" = 0 ]; then continue; fi
  if exists "$file" && ! ours "$file"; then
    die "$file was not written by this script: remove it first (npm uninstall -g llama-webui for a release)"
  fi
done
if exists "$lib" && { [ -L "$lib" ] || [ ! -f "$lib/llama-webui.mjs" ]; }; then
  die "$lib is not an installation of llama-webui: move it first"
fi

if [ "$service" = 1 ] && { [ "$uninstall" = 0 ] || exists "$unit"; }; then
  systemctl --user show-environment >/dev/null 2>&1 ||
    die 'no systemd user session here (systemctl --user does not answer): log in as this user, or use --no-service'
fi

# --- Uninstall -------------------------------------------------------------------------------------------------------

if [ "$uninstall" = 1 ]; then
  if exists "$unit"; then
    step 'Removing the service'
    systemctl --user disable --now "$SERVICE"
    rm -f "$unit" "$drop_ins/10-host.conf" "$drop_ins/10-port.conf"
    # A drop-in of `systemctl --user edit` is the user's: its folder stays with it.
    if [ -d "$drop_ins" ]; then rmdir --ignore-fail-on-non-empty "$drop_ins"; fi
    systemctl --user daemon-reload
    systemctl --user reset-failed "$SERVICE" 2>/dev/null || true
  fi
  step 'Removing the command and the build'
  exists "$command" || note "no command in $bin_dir (give the --bin-dir of the installation, if it had one)"
  rm -f "$command"
  rm -rf "$lib"
  note "Kept: your data (${XDG_DATA_HOME:-$HOME/.local/share}/llama-webui by default), your models and llama.cpp."
  exit 0
fi

# --- Build -----------------------------------------------------------------------------------------------------------

cd "$ROOT"
command -v node >/dev/null || die 'Node.js is not in the PATH'
command -v pnpm >/dev/null || die 'pnpm is not in the PATH (npm install -g pnpm)'
wanted=$(node -p 'require("./package.json").engines.node')
wanted=${wanted#>=}
found=$(node -p process.versions.node)
[ "$(printf '%s\n' "$wanted" "$found" | sort -V | head -n 1)" = "$wanted" ] ||
  die "Node.js $wanted or later is needed, $(command -v node) is $found"
# The program itself: `command -v node` may be a shim or, with fnm, a link that goes away with the shell.
node=$(node -p process.execPath)

step 'Installing the dependencies'
# NODE_ENV=production would leave out what the build needs.
env -u NODE_ENV pnpm install --frozen-lockfile
step 'Building'
env -u NODE_ENV pnpm build

# --- Install ---------------------------------------------------------------------------------------------------------

step 'Installing'
mkdir -p "$bin_dir" "$lib_parent"
# The new build is copied next to the old one and tried, then takes its place by two renames.
work=$(mktemp -d "$lib_parent/.llama-webui.XXXXXX")
cleanup() {
  # Stopped between the two renames: the old build goes back.
  if [ -d "$work/old" ] && [ ! -e "$lib" ]; then mv "$work/old" "$lib"; fi
  rm -rf "$work"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

cp -R app/.output "$work/new"
version=$("$node" "$work/new/llama-webui.mjs" --version) || die 'the build does not start'

cat >"$work/command" <<EOF
#!/usr/bin/env bash
$MARKER
node=$(printf %q "$node")
if [ ! -x "\$node" ]; then
  echo "llama-webui: \$node is gone: run scripts/install.sh again from the clone" >&2
  exit 1
fi
exec "\$node" $(printf %q "$lib/llama-webui.mjs") "\$@"
EOF
chmod 755 "$work/command"

if [ -d "$lib" ]; then mv "$lib" "$work/old"; fi
mv "$work/new" "$lib"
mv "$work/command" "$command"
note "$version: $command"
case ":$PATH:" in
  *":$bin_dir:"*) ;;
  *) note "$bin_dir is not in your PATH: add it to run llama-webui by its name." ;;
esac

if [ "$service" = 0 ]; then
  if ours "$unit"; then note "The service was left alone: systemctl --user restart $SERVICE runs the new build."; fi
  exit 0
fi

# --- Service ---------------------------------------------------------------------------------------------------------

step 'Starting the service'
# `%` starts a specifier in a unit; a quoted value also escapes `\` and `"`.
unit_path() { printf '%s' "${1//%/%%}"; }
unit_quoted() {
  local value=${1//\\/\\\\}
  value=${value//\"/\\\"}
  printf '"%s"' "$(unit_path "$value")"
}

mkdir -p "$unit_dir"
cat >"$unit" <<EOF
$MARKER
# The next run replaces this file: put your changes in a drop-in, with \`systemctl --user edit $SERVICE\`.
[Unit]
Description=llama-webui
Documentation=https://sharkezz.github.io/llama-webui/
# A start that keeps failing (a port in use) is given up after 5 tries in a minute.
StartLimitIntervalSec=60
StartLimitBurst=5

[Service]
ExecStart=$(unit_quoted "$command")
WorkingDirectory=$(unit_path "$lib")
Restart=on-failure
RestartSec=2
# Only llama-webui gets the stop signal: it saves what runs, then stops llama-server itself.
KillMode=mixed
# llama-server killed for lack of memory does not take llama-webui down with it.
OOMPolicy=continue

[Install]
WantedBy=default.target
EOF

# One file per option: a run that gives one keeps the other.
drop_in() {
  mkdir -p "$drop_ins"
  printf '%s\n[Service]\nEnvironment=%s\n' "$MARKER" "$2" >"$drop_ins/$1"
}
if [ -n "$host" ]; then drop_in 10-host.conf "LLAMA_WEBUI_HOST=$host"; fi
if [ -n "$port" ]; then drop_in 10-port.conf "LLAMA_WEBUI_PORT=$port"; fi

systemctl --user daemon-reload
systemctl --user enable --quiet "$SERVICE"
# Forgets the failed starts of before, which could refuse this one.
systemctl --user reset-failed "$SERVICE" 2>/dev/null || true
since=$(date +%s)
systemctl --user restart "$SERVICE"

journal() { journalctl --user --unit "$SERVICE" --since "@$since" --output cat --no-pager 2>/dev/null || true; }
state() { systemctl --user show --property ActiveState --value "$SERVICE"; }
ready=''
for ((i = 0; i < 60; i++)); do
  ready=$(journal | grep -oE 'ready \(.*' | tail -n 1 || true)
  if [ -n "$ready" ] || [ "$(state)" = failed ]; then break; fi
  sleep 0.5
done
if [ -z "$ready" ] && [ "$(state)" = active ] && [ -z "$(journal)" ]; then
  # Without a persistent journal, a user may not read the output of their own services.
  ready='running (its journal cannot be read, so its address is not shown)'
fi
if [ -z "$ready" ]; then
  journal | tail -n 20 >&2
  die "the service did not report ready: systemctl --user status $SERVICE"
fi
note "$ready"

if [ "$linger" = 1 ]; then
  loginctl enable-linger || die 'the service runs, but lingering could not be enabled (loginctl enable-linger)'
  note 'Your user services now keep running without a session.'
elif [ "$(loginctl show-user "$(id -u)" --property Linger --value 2>/dev/null || true)" != yes ]; then
  note 'It stops when you log out. To keep it running: loginctl enable-linger (or --linger here).'
fi

cat <<EOF

    systemctl --user status $SERVICE       its state
    journalctl --user -u $SERVICE -f       its output
    systemctl --user edit $SERVICE         its environment and options
EOF
