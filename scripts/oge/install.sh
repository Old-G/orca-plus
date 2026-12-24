#!/usr/bin/env bash
# OGE on this Mac, always built from origin/oge.
#   scripts/oge/install.sh            build, switch `current`, restart, check; a version that fails goes back
#   scripts/oge/install.sh rollback   back to the version before this one
#   scripts/oge/install.sh remove     stop the process and take it out of launchd (data stays)
# First install also needs OGE_PULSE_DB and OGE_RUNS_DIR (kept in config.json).
set -euo pipefail

label=com.oldg.oge
here=$(cd "$(dirname "$0")" && pwd)
home="$HOME/Library/Application Support/og-plus"
plist="$HOME/Library/LaunchAgents/$label.plist"
domain="gui/$(id -u)"
node=$(ls -d "$HOME"/.nvm/versions/node/v24.*/bin/node 2>/dev/null | sort -V | tail -1)
[ -x "$node" ] || { echo "oge: no Node 24 in ~/.nvm" >&2; exit 1; }
mkdir -p "$home/app"
chmod 700 "$home"

lock="$home/install.lock"
mkdir "$lock" 2>/dev/null || { echo "oge: another install is running ($lock)" >&2; exit 1; }
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"; rmdir "$lock"' EXIT

stop() {
  launchctl bootout "$domain/$label" 2>/dev/null || true
  for _ in $(seq 60); do
    launchctl print "$domain/$label" >/dev/null 2>&1 || return 0
    sleep 0.5
  done
  echo "oge: the old process did not leave" >&2
  return 1
}

# scripts/oge/oge.sb, and a port only if the owner wrote one into config.json: then that one listens on this Mac.
write_sandbox() {
  local port
  port=$("$node" -p 'const p = Number(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).port); Number.isInteger(p) && p > 0 && p < 65536 ? p : ""' "$home/config.json")
  cp "$here/oge.sb" "$home/oge.sb"
  [ -z "$port" ] || cat >> "$home/oge.sb" <<SB
(allow network-bind (local ip "localhost:$port"))
(allow network-inbound (local ip "localhost:$port"))
SB
}

write_plist() {
  local pulse
  pulse=$("$node" -p 'require("fs").realpathSync(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).pulseDb)' "$home/config.json")
  cat > "$plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>$label</string>
<key>ProgramArguments</key><array>
<string>/usr/bin/sandbox-exec</string><string>-D</string><string>OGE=$home</string>
<string>-D</string><string>PULSE_SHM=$pulse-shm</string><string>-f</string><string>$home/oge.sb</string>
<string>$node</string><string>--max-old-space-size=128</string><string>--max-semi-space-size=1</string>
<string>$home/current/oge.mjs</string><string>run</string>
</array>
<key>EnvironmentVariables</key><dict><key>SQLITE_TMPDIR</key><string>$home/tmp</string></dict>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
<key>ThrottleInterval</key><integer>30</integer>
<key>Nice</key><integer>10</integer>
<key>LowPriorityIO</key><true/>
<key>StandardOutPath</key><string>$home/oge.log</string>
<key>StandardErrorPath</key><string>$home/oge.log</string>
</dict></plist>
PLIST
}

start() {
  mkdir -p "$home/tmp"
  chmod 700 "$home/tmp"
  write_sandbox
  write_plist
  launchctl bootstrap "$domain" "$plist"
}

# The running process itself says which version it is, after a look that read the live base and the plans.
# Why not `ok`: a part that keeps failing must not send every new version back. Older versions say only `ok`.
healthy() {
  for _ in $(seq 90); do
    if "$node" "$home/current/oge.mjs" health 2>/dev/null |
      "$node" -e 'const h = JSON.parse(require("fs").readFileSync(0, "utf8")); process.exit((h.reading ?? h.ok) && h.version === process.argv[1] ? 0 : 1)' "$1" 2>/dev/null; then
      return 0
    fi
    sleep 1
  done
  return 1
}

version_of() { basename "$(readlink "$home/$1" 2>/dev/null || true)"; }
point() { ln -sfn "app/$2" "$home/$1"; }

switch_to() {
  local next=$1 before
  before=$(version_of current)
  stop
  point current "$next"
  if [ -e "$home/STOP" ]; then
    echo "oge: $next is in place, not started: remove \"$home/STOP\" and install again"
    return 0
  fi
  start
  if healthy "$next"; then
    [ -z "$before" ] || [ "$before" = "$next" ] || point previous "$before"
    echo "oge: $next runs${before:+ (was $before)}"
    # A part's failure does not take the version back, but it must not pass in silence.
    "$node" "$home/current/oge.mjs" health 2>/dev/null |
      "$node" -e 'for (const [name, why] of Object.entries(JSON.parse(require("fs").readFileSync(0, "utf8")).last.errors)) console.error(`oge: ${name} fails: ${why}`)' || true
    return 0
  fi
  echo "oge: $next did not come up" >&2
  tail -5 "$home/oge.log" >&2 || true
  stop
  if [ -n "$before" ] && [ "$before" != "$next" ]; then
    point current "$before"
    start
    healthy "$before" && echo "oge: back on $before" >&2
  fi
  return 1
}

case ${1:-install} in
install)
  repo=$(cd "$here/../.." && pwd)
  git -C "$repo" fetch -q origin +refs/heads/oge:refs/remotes/origin/oge
  version=$(git -C "$repo" rev-parse --short=12 origin/oge)
  if [ ! -f "$home/config.json" ]; then
    : "${OGE_PULSE_DB:?first install: the Orca+ base}" "${OGE_RUNS_DIR:?first install: the folder of plans}"
    "$node" -e 'const [file, pulseDb, runsDir] = process.argv.slice(1); require("fs").writeFileSync(file, JSON.stringify({ pulseDb, runsDir }, null, 2) + "\n", { mode: 0o600 })' \
      "$home/config.json" "$OGE_PULSE_DB" "$OGE_RUNS_DIR"
  fi
  git -C "$repo" archive origin/oge src/oge src/shared src/main scripts/oge package.json tsconfig.json | tar -x -C "$tmp"
  main=$(dirname "$(git -C "$repo" rev-parse --path-format=absolute --git-common-dir)")
  ln -s "$main/node_modules" "$tmp/node_modules"
  "$node" "$tmp/scripts/oge/build.mjs" "$tmp/oge.mjs" "$version"
  mkdir -p "$home/app/$version"
  mv "$tmp/oge.mjs" "$home/app/$version/oge.mjs"
  switch_to "$version"
  ;;
rollback)
  previous=$(version_of previous)
  [ -n "$previous" ] || { echo "oge: no version to go back to" >&2; exit 1; }
  switch_to "$previous"
  ;;
remove)
  stop
  rm -f "$plist"
  echo "oge: out of launchd; data stays in $home"
  ;;
*)
  sed -n '2,6p' "$0" >&2
  exit 2
  ;;
esac
