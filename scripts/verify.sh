#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

usage() {
  cat <<'USAGE'
Usage:
  scripts/verify.sh [lane...]

Lanes:
  smoke             Active shell structural quick check. This is the default.
  active-shell      Full active shell validation commands from the shell adapter.
  release-boundary  Flat workflow validation and release unit/integration tests.
  structure         Active shell and flat workflow static checks without release packaging.
  full              active-shell + release-boundary.

This wrapper intentionally does not publish releases or run VM smoke tests. Use
the GitHub Actions workflows or explicit npm scripts for those lanes.
USAGE
}

run_lane() {
  local lane="$1"
  case "$lane" in
    smoke)
      npm run ensure:shell
      npm test
      ;;
    active-shell)
      npm run ensure:shell
      npm run test:full
      ;;
    release-boundary)
      npm run ensure:shell
      npm run test:release
      ;;
    structure)
      npm run ensure:shell
      npm test
      npm run validate:workflows
      ;;
    full)
      run_lane active-shell
      run_lane release-boundary
      ;;
    -h|--help|help)
      usage
      ;;
    *)
      printf 'Unknown verify lane: %s\n\n' "$lane" >&2
      usage >&2
      return 2
      ;;
  esac
}

if [ "$#" -eq 0 ]; then
  set -- smoke
fi

for lane in "$@"; do
  run_lane "$lane"
done
