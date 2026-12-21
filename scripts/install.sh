#!/usr/bin/env sh
# Installs wherdr v3 on a Linux machine, with or without wherdr v2:
#
#   sh scripts/install.sh            # from a checkout of the v3 branch
#   sh install.sh                    # alone: clones the v3 branch first
#
# Installs herdr-core (hc) with its official installer when it is missing, then
# runs install-v3-beside-v2.sh --yes --import-if-found: hc and wherdr start as
# systemd --user services and it prints the address. A v2 found on the machine
# is imported (and left running); none found is a plain v3 install.
# --dry-run prints the plan only; other options go to install-v3-beside-v2.sh
# (--help). Exit codes: those of install-v3-beside-v2.sh.
#
# Everything is inside main(), called on the last line: a download cut short
# runs nothing.
main() {
  HC_INSTALL_URL="https://releases.herdr.dev/core/install.sh"
  REPO="https://github.com/afloury/wherdr.git"
  for a in "$@"; do
    case "$a" in -h|--help) exec_installer "$@"; return ;; esac
  done
  if [ "$(uname -s)" != "Linux" ]; then
    echo "ERROR unsupported-os: this installer sets up systemd --user services (Linux); on macOS or Windows follow docs/installation.md" >&2
    exit 3
  fi
  dry=0
  for a in "$@"; do [ "$a" = "--dry-run" ] && dry=1; done
  if ! command -v hc >/dev/null 2>&1 && [ ! -x "$HOME/.local/bin/hc" ]; then
    if [ "$dry" = 1 ]; then
      echo "PLAN install herdr-core (hc) with its official installer ($HC_INSTALL_URL) into ~/.local/bin"
    else
      echo "OK installing herdr-core (hc): curl -fsSL $HC_INSTALL_URL | sh"
      curl -fsSL "$HC_INSTALL_URL" | sh || { echo "ERROR missing-hc: the herdr-core installer failed" >&2; exit 3; }
    fi
  fi
  exec_installer "$@"
}

# install-v3-beside-v2.sh beside this script, else from a fresh clone of the v3 branch.
exec_installer() {
  here=$(CDPATH= cd -- "$(dirname -- "$0")" 2>/dev/null && pwd || echo "")
  if [ -n "$here" ] && [ -f "$here/install-v3-beside-v2.sh" ]; then
    exec sh "$here/install-v3-beside-v2.sh" --yes --import-if-found "$@"
  fi
  command -v git >/dev/null 2>&1 || { echo "ERROR missing-git: git is not installed" >&2; exit 3; }
  src=$(mktemp -d "${TMPDIR:-/tmp}/wherdr-setup.XXXXXX")
  git clone -q --depth 1 -b v3 "$REPO" "$src" || { echo "ERROR clone-failed: git clone $REPO failed" >&2; exit 5; }
  exec sh "$src/scripts/install-v3-beside-v2.sh" --yes --import-if-found "$@"
}

main "$@"
