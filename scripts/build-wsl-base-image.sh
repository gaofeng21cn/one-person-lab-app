#!/usr/bin/env bash
set -euo pipefail

# Build a clean, deterministic Ubuntu 24.04 x64 WSL2 base rootfs archive
# (`opl-wsl-base-x64.tar.zst` + `opl-wsl-base-x64.manifest.json`) with common
# system dependencies and GitHub CLI pre-installed so Windows Standard & Full
# cold-boot provisioning avoids slow runtime apt/cli.github.com downloads.

OUT_DIR="${1:-dist/wsl-base}"
BASE_IMAGE="${OPL_WSL_BASE_IMAGE:-ubuntu:24.04}"
ARCHIVE_NAME="opl-wsl-base-x64.tar.zst"
MANIFEST_NAME="opl-wsl-base-x64.manifest.json"
mkdir -p "$OUT_DIR"

command -v docker >/dev/null 2>&1 || { echo "docker is required to build $ARCHIVE_NAME" >&2; exit 1; }
command -v zstd >/dev/null 2>&1 || { echo "zstd is required to compress $ARCHIVE_NAME" >&2; exit 1; }

CONTAINER_NAME="opl-wsl-base-build-$$"
ROOTFS_TAR="$OUT_DIR/opl-wsl-base-x64.tar"
ARCHIVE_PATH="$OUT_DIR/$ARCHIVE_NAME"
MANIFEST_PATH="$OUT_DIR/$MANIFEST_NAME"
cleanup() {
  docker rm -f "$CONTAINER_NAME" >/dev/null 2>&1 || true
  rm -f "$ROOTFS_TAR"
}
trap cleanup EXIT

docker pull --platform linux/amd64 "$BASE_IMAGE" >/dev/null
docker create --platform linux/amd64 --name "$CONTAINER_NAME" "$BASE_IMAGE" sleep infinity >/dev/null
docker start "$CONTAINER_NAME" >/dev/null

docker exec "$CONTAINER_NAME" /bin/bash -euo pipefail -c '
export DEBIAN_FRONTEND=noninteractive
apt-get -o Acquire::Retries=3 -o Acquire::http::Timeout=30 update
apt-get -o Acquire::Retries=3 -o Acquire::http::Timeout=30 install -y --no-install-recommends \
  ca-certificates curl git ffmpeg python3 build-essential unzip zstd libatomic1 sudo
install -d -m 0755 /etc/apt/keyrings
curl --fail --location --connect-timeout 20 --max-time 120 --retry 3 \
  https://cli.github.com/packages/githubcli-archive-keyring.gpg \
  -o /etc/apt/keyrings/githubcli-archive-keyring.gpg
chmod 0644 /etc/apt/keyrings/githubcli-archive-keyring.gpg
printf "%s\n" "deb [arch=amd64 signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
  > /etc/apt/sources.list.d/opl-github-cli.list
apt-get -o Acquire::Retries=3 -o Acquire::http::Timeout=30 update
apt-get -o Acquire::Retries=3 -o Acquire::http::Timeout=30 install -y --no-install-recommends gh
if ! id opl >/dev/null 2>&1; then
  useradd --create-home --shell /bin/bash opl
fi
install -d -m 0755 /opt/opl/studio-runtime /opt/opl/studio-bootstrap /etc/opl-studio
install -d -o opl -g opl -m 0700 /home/opl/.codex /home/opl/code /home/opl/.local /home/opl/.local/state /home/opl/.local/state/opl
printf "{\"schema\":\"opl_windows_wsl_base_ready.v1\",\"ubuntu\":\"24.04\",\"arch\":\"x64\",\"built_at\":\"%s\"}\n" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > /etc/opl-studio/wsl-base-ready.json
apt-get clean
rm -rf /var/lib/apt/lists/* /var/cache/apt/archives/* /tmp/* /var/tmp/*
'

docker stop "$CONTAINER_NAME" >/dev/null
docker export "$CONTAINER_NAME" -o "$ROOTFS_TAR"
zstd -q -19 --long=27 -T0 -f "$ROOTFS_TAR" -o "$ARCHIVE_PATH"
rm -f "$ROOTFS_TAR"

SHA256="$(sha256sum "$ARCHIVE_PATH" | awk '{print $1}')"
SIZE_BYTES="$(wc -c < "$ARCHIVE_PATH" | tr -d ' ')"
cat > "$MANIFEST_PATH" <<EOF
{
  "schema": "opl_windows_wsl_base.v1",
  "ubuntu_version": "24.04",
  "arch": "x64",
  "archive_name": "$ARCHIVE_NAME",
  "sha256": "$SHA256",
  "size_bytes": $SIZE_BYTES,
  "preinstalled": [
    "ca-certificates",
    "curl",
    "git",
    "ffmpeg",
    "python3",
    "build-essential",
    "unzip",
    "zstd",
    "libatomic1",
    "gh"
  ]
}
EOF
echo "Built $ARCHIVE_PATH ($SIZE_BYTES bytes, sha256:$SHA256)"
