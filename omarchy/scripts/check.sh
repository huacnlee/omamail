#!/usr/bin/env bash
# The Omarchy plugin entry's checks: the notice widget's helper, the root
# installers (../../install.sh, ../../install.ps1) and the release tooling
# release.yml runs. Run from anywhere: omarchy/scripts/check.sh
# Needs sh, bash, python3 with the cryptography package
# (python3-cryptography, for test_release.py) and shellcheck. Where the
# Omarchy shell is installed, `omarchy plugin validate .` from the root
# checks the plugin entry as Omarchy loads it.
set -euo pipefail
omarchy="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$omarchy"

sh tests/test_manifest.sh
sh tests/test_app_helper.sh
bash tests/test_release_notes.sh
bash tests/test_release_source.sh
bash tests/test_publish.sh
python3 tests/test_install.py
python3 tests/test_release.py

shellcheck notice/omamail-app.sh tests/test_manifest.sh tests/test_app_helper.sh
shellcheck ../install.sh
shellcheck -e SC1007 scripts/publish.sh scripts/bump.sh scripts/release-source.sh scripts/check.sh

