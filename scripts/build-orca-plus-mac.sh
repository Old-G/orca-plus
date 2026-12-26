#!/usr/bin/env bash
# Builds Orca Plus.app (shown as "Orca+") for this Mac's architecture into dist/ (not notarized).
#
#   scripts/build-orca-plus-mac.sh          dist/mac-<arch>/Orca Plus.app only
#   scripts/build-orca-plus-mac.sh --dmg    also a .dmg next to it
#   ORCA_BUILD_COMMIT=<full SHA> scripts/build-orca-plus-mac.sh --js-only
#   Use a fresh, clean worktree for --js-only. ORCA_PLUS_MODULES_FROM may name a sibling
#   with matching dependencies to clone before the build, without running install hooks.
#
# ORCA_PLUS_PACKAGING=1 switches electron-builder to Orca+'s identity (bundle id, name, URL
# scheme, release repo); without it the config builds stock Orca.
set -euo pipefail

cd "$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
target=dir
js_only=0
for option in "$@"; do
  case "$option" in
    --dmg) target=dmg ;;
    --js-only) js_only=1 ;;
    *) echo "build-orca-plus-mac: unknown option $option" >&2; exit 2 ;;
  esac
done
if [ "$js_only" = 1 ]; then
  [ "${ORCA_PLUS_TYPECHECK:-0}" = 0 ] && [ -z "${ORCA_CLI_BUILD_COMPILER:-}" ] &&
    [ -n "${ORCA_BUILD_COMMIT:-}" ] ||
    { echo "build-orca-plus-mac: expected an exact ORCA_BUILD_COMMIT and no type checker" >&2; exit 1; }
  if [ -n "${NODE_OPTIONS:-}" ] || [ -n "${NODE_PATH:-}" ]; then
    echo "build-orca-plus-mac: expected empty NODE_OPTIONS and NODE_PATH" >&2
    exit 1
  fi
  export ORCA_PLUS_JS_ONLY=1
elif [ -n "${ORCA_PLUS_JS_ONLY:-}" ] || [ -n "${ORCA_PLUS_MODULES_FROM:-}" ]; then
  echo "build-orca-plus-mac: use --js-only explicitly" >&2
  exit 1
fi
ORCA_BUILD_COMMIT="${ORCA_BUILD_COMMIT-$(git rev-parse --verify HEAD)}"
export ORCA_BUILD_COMMIT
check_source() {
  local changes
  changes=$(git status --porcelain --untracked-files=normal)
  if ! [[ "$ORCA_BUILD_COMMIT" =~ ^[0-9a-f]{40}$ ]] ||
     [ "$ORCA_BUILD_COMMIT" != "$(git rev-parse --verify HEAD)" ] || [ -n "$changes" ]; then
    echo "build-orca-plus-mac: expected a clean tree at the pinned commit" >&2
    exit 1
  fi
}
check_source
# Why sysctl: under Rosetta `uname -m` says x86_64 on Apple silicon, and an x64 package then
# fails for want of x64 native modules (happened to a ship started from a translated process).
if [ "$(sysctl -n hw.optional.arm64 2>/dev/null)" = 1 ]; then arch=arm64; else arch=x64; fi
echo "build-orca-plus-mac: arch $arch"

# Why: with another Rust the terminal host fails only at packaging, after the long steps, and the file
# watcher sidecar is silently left out. native/rust-toolchain.toml names the version; nothing is downloaded here.
rust_is() {
  local tool said
  for tool in rustc cargo; do
    # From native/, where a rustup proxy reads the pin; without the variable it would download that toolchain.
    said=$(cd native && RUSTUP_AUTO_INSTALL=0 "${2:+$2/}$tool" --version 2>/dev/null) || return 1
    case "$said" in "$tool $1" | "$tool $1 "*) ;; *) return 1 ;; esac
  done
}
use_pinned_rust() {
  local version cache="$HOME/.cache/orca-plus-rust" cpu=aarch64
  [ "$arch" = arm64 ] || cpu=x86_64
  version=$(sed -nE 's/^channel *= *"([0-9]+\.[0-9]+\.[0-9]+)".*/\1/p' native/rust-toolchain.toml)
  if [ -z "$version" ]; then
    echo "build-orca-plus-mac: no exact version in native/rust-toolchain.toml" >&2
    return 1
  fi
  if rust_is "$version" ""; then
    echo "build-orca-plus-mac: Rust $version from PATH"
  elif rust_is "$version" "$cache/$version/bin"; then
    export PATH="$cache/$version/bin:$PATH"
    echo "build-orca-plus-mac: Rust $version from $cache/$version"
  else
    cat >&2 <<EOF
build-orca-plus-mac: needs Rust $version (native/rust-toolchain.toml); PATH has $(rustc --version 2>/dev/null || echo none).
With rustup: rustup toolchain install $version
Without it, once:
  C="$cache"; mkdir -p "\$C/dl"; cd "\$C/dl"; n=rust-$version-$cpu-apple-darwin; b=https://static.rust-lang.org/dist
  curl -fsS --proto '=https' -O \$b/\$n.tar.xz.sha256 && curl -fsS --proto '=https' -O \$b/\$n.tar.xz
  shasum -a 256 -c \$n.tar.xz.sha256 && mkdir -p x && tar -xJf \$n.tar.xz -C x &&
    ./x/\$n/install.sh --prefix="\$C/$version" --components=rustc,cargo,rust-std-$cpu-apple-darwin --disable-ldconfig
EOF
    return 1
  fi
}
use_pinned_rust

# Why: older Node lacks node:sqlite in builtinModules, so the packaged-deps guard rejects the bundle late.
node_major=$(node -p 'process.versions.node.split(".")[0]')
if [ "$node_major" -lt 24 ]; then
  echo "build-orca-plus-mac: needs Node 24+ (package.json engines), found $(node --version) at $(command -v node)" >&2
  exit 1
fi

export ORCA_PLUS_PACKAGING=1
export CSC_IDENTITY_AUTO_DISCOVERY=false
# Why: an ad-hoc signature's designated requirement is its cdhash, so macOS drops every
# privacy grant (Desktop, Full Disk Access, Accessibility) on each rebuild. A stable local
# certificate keeps them. Create it once with scripts/orca-plus-signing-cert.sh.
# A9: the local certificate has no team id, so the Keychain item «orca Safe Storage» trusts one
# build at a time and every ship asks «Always Allow» again. An Apple Developer certificate
# (Apple Development / Developer ID Application) carries a team id the Keychain trusts across
# builds: name it in ORCA_PLUS_SIGN_IDENTITY. Unset = the local certificate, as before.
signing_identity="${ORCA_PLUS_SIGN_IDENTITY:-Orca+ Local Signing}"
if security find-identity -v -p codesigning | grep -qF "\"$signing_identity\""; then
  mac_identity="$signing_identity"
elif [ "$js_only" = 1 ] || [ -n "${ORCA_PLUS_SIGN_IDENTITY:-}" ]; then
  # Why stop: an ad hoc build would drop every privacy grant; a typo must not cost that.
  echo "build-orca-plus-mac: the requested signing identity is not trusted here" >&2
  exit 1
else
  echo "build-orca-plus-mac: no trusted \"$signing_identity\" certificate; signing ad hoc (privacy grants reset on every rebuild)" >&2
  mac_identity=-
fi
export ORCA_COMPUTER_MACOS_SIGN_IDENTITY="$mac_identity"
if [ "$js_only" = 1 ]; then
  if [ -n "${ORCA_PLUS_MODULES_FROM:-}" ]; then
    donor=$(cd "$ORCA_PLUS_MODULES_FROM" && pwd -P)
    # The pnpm store links are relative to the checkout depth.
    if [ "$(dirname "$donor")" != "$(dirname "$(pwd -P)")" ] || [ "$donor" = "$(pwd -P)" ]; then
      echo "build-orca-plus-mac: dependency source must be a sibling checkout" >&2
      exit 1
    fi
    for manifest in package.json pnpm-lock.yaml pnpm-workspace.yaml config/pnpmfile.cjs \
      src/packages/process-host/package.json native/windows-*/package.json \
      mobile/package.json mobile/pnpm-lock.yaml mobile/pnpm-workspace.yaml; do
      cmp "$manifest" "$donor/$manifest"
    done
    for modules in node_modules mobile/node_modules; do
      if [ -e "$modules" ] || [ -L "$modules" ] || [ -L "$donor/$modules" ] || [ -L mobile ] ||
         [ ! -d "$donor/$modules" ] || [ ! "$donor/$modules/@orca/process-host" -ef "$donor/src/packages/process-host" ]; then
        echo "build-orca-plus-mac: expected fresh checkout and local source for $modules" >&2
        exit 1
      fi
    done
    cp -cR "$donor/node_modules" node_modules
    cp -cR "$donor/mobile/node_modules" mobile/node_modules
  fi
  export TSX_DISABLE_CACHE=1
  node --import tsx --conditions=orca-source scripts/build-orca-plus-js.mjs --release
fi
# Why: stock Orca's helper owns com.stablyai.orca.computer-use in TCC; sharing it would let
# Orca+'s grants and permission resets overwrite the stock helper's.
export ORCA_COMPUTER_MACOS_BUNDLE_ID=com.oldg.orca-plus.computer-use
export ORCA_COMPUTER_MACOS_DISPLAY_NAME="Orca+ Computer Use"
export COREPACK_ENABLE_DOWNLOAD_PROMPT=0
# Why: upstream main never bumps package.json (release tags live on release branches), so About
# would claim a months-old version; number the build after the newest upstream release instead.
ORCA_LOCAL_BUILD_VERSION=$(node config/scripts/orca-plus-build-version.mjs)
export ORCA_LOCAL_BUILD_VERSION
echo "build-orca-plus-mac: version $ORCA_LOCAL_BUILD_VERSION"

if [ "$js_only" = 1 ]; then
  # Keep package-manager hooks out of the release path. Regenerate the mobile inputs in this checkout.
  (
    cd mobile
    node scripts/build-terminal-webview-engine.mjs
    node scripts/build-katex-page-style.mjs
    node scripts/build-terminal-document-script.mjs
    node scripts/build-compressed-locale-catalogs.mjs
  )
  node config/scripts/remote-host-build/wsl-guest/build-wsl-guest.mjs
  node config/scripts/desktop-build/execution/run-electron-vite-build.mjs
  node config/scripts/runtime-verification/skills-cli/verify-skills-cli-runtime.cjs out
  node config/scripts/development/web-client/project-renderer-web-client.mjs
  node config/scripts/web-build/execution/verify-web-build.mjs
  node config/scripts/build/mobile-web-app/build-mobile-web-app-bundle.mjs
  node config/scripts/build/mobile-web-app/verify-mobile-web-app-bundle.mjs
else
  if [ ! -d mobile/node_modules/expo-router ]; then
    (cd mobile && corepack pnpm install --frozen-lockfile)
  fi
  if [ "${ORCA_PLUS_TYPECHECK:-0}" = 1 ]; then
    scripts/typecheck-once.sh
  fi
  # build:desktop:assets, with the phone page kept when its sources did not change.
  for part in build:wsl-guest build:cli build:electron-vite verify:built-skills-cli build:web-from-renderer; do
    corepack pnpm run "$part"
  done
  node scripts/orca-plus-reuse-output.mjs mobile-web
  node config/scripts/build/mobile-web-app/verify-mobile-web-app-bundle.mjs
fi

# Why this list: electron-builder packs these helpers since the 01.12 upstream sync; afterPack stops on a
# missing menu-bar app. Same list as build-native-for-platform.mjs.
node scripts/orca-plus-reuse-output.mjs mac-helpers
if [ "$js_only" = 1 ]; then
  node config/scripts/native-build/node-addons/ensure-native-runtime.mjs --runtime=electron
  builder=(node node_modules/electron-builder/cli.js)
else
  corepack pnpm run ensure:electron-runtime
  builder=(corepack pnpm exec electron-builder)
fi
# Why electronDist: the installed Electron is the same version; skipping the download avoids
# flaky networks. Without a certificate, identity "-" still gives the bundle a valid signature.
# Why timestamp none: a local build needs no secure timestamp, and fetching one per file from
# Apple added ~10 minutes to every signed build.
check_source
"${builder[@]}" --config config/electron-builder.config.cjs --mac "$target" "--$arch" \
  -c.electronDist=node_modules/electron/dist "-c.mac.identity=$mac_identity" -c.mac.timestamp=none
check_source
# Why: electron-builder treats the sidecar as optional and packs the app without it, on the slower Node watcher.
check_rust_helpers() {
  local name
  for name in orca-terminal-host orca-sidecar; do
    if ! "$1/Contents/Resources/bin/$name" --version >/dev/null 2>&1; then
      echo "build-orca-plus-mac: $name is missing from the app or does not start; see its cargo output above" >&2
      return 1
    fi
  done
}
if [ "$arch" = arm64 ]; then app_dir=dist/mac-arm64; else app_dir=dist/mac; fi
check_rust_helpers "$app_dir/Orca Plus.app"
if [ "$js_only" = 1 ]; then
  node scripts/verify-orca-plus-mac.mjs "$ORCA_BUILD_COMMIT"
fi
echo "build-orca-plus-mac: $(ls -d dist/mac*/"Orca Plus.app" 2>/dev/null | head -1)"
