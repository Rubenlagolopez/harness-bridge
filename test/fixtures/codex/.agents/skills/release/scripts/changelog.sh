#!/usr/bin/env bash
set -euo pipefail
git log --merges --pretty=format:'- %s' "$(git describe --tags --abbrev=0)..HEAD"
