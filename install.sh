#!/bin/sh
# Sets up Reichman Courses on a Mac (or Linux) in the apps you name: claude, chatgpt, claude-code
# (all of them if you name none).
# If Node.js is missing, it is downloaded from nodejs.org, checked, and kept in the connector's own
# folder. No administrator password, and nothing else on the computer changes.
set -eu

main() {
  case "$(uname -s)" in
    Darwin) os=darwin; data="$HOME/Library/Application Support/runi-connector" ;;
    Linux) os=linux; data="${XDG_CONFIG_HOME:-$HOME/.config}/runi-connector" ;;
    *) fail "On Windows, use install.ps1 instead." ;;
  esac

  if ! usable_node; then
    if [ -x "$data/node/bin/node" ]; then PATH="$data/node/bin:$PATH"; fi
    usable_node || download_node
  fi
  npx -y --package="${RUNI_PACKAGE:-reichman-courses-connector@latest}" reichman-courses-connector install "$@"
}

fail() { echo "$1" >&2; exit 1; }

usable_node() {
  command -v npx >/dev/null 2>&1 &&
    node -e 'process.exit(parseInt(process.versions.node) >= 20 ? 0 : 1)' >/dev/null 2>&1
}

download_node() {
  case "$(uname -m)" in
    arm64 | aarch64) arch=arm64 ;;
    x86_64) arch=x64 ;;
    *) fail "This computer's processor isn't supported." ;;
  esac
  echo "Getting Node.js from nodejs.org..."
  site="https://nodejs.org/dist/latest-v24.x"
  work=$(mktemp -d)
  trap 'rm -rf "$work"' EXIT
  curl -fsSL "$site/SHASUMS256.txt" -o "$work/sums" || fail "Couldn't reach nodejs.org. Check the internet connection and try again."
  line=$(grep -E "  node-v[0-9.]+-$os-$arch\.tar\.gz\$" "$work/sums") || fail "Node.js has no version for this computer."
  file=${line##* }
  curl -fsSL "$site/$file" -o "$work/$file" || fail "Couldn't download Node.js. Try again."
  if command -v shasum >/dev/null 2>&1; then sum=$(shasum -a 256 "$work/$file"); else sum=$(sha256sum "$work/$file"); fi
  [ "${sum%% *}" = "${line%% *}" ] || fail "The Node.js download was damaged. Try again."
  mkdir "$work/node"
  tar -xzf "$work/$file" -C "$work/node" --strip-components 1
  mkdir -p "$data"
  rm -rf "$data/node"
  mv "$work/node" "$data/node"
  PATH="$data/node/bin:$PATH"
}

main "$@"
