#!/usr/bin/env bash
set -euo pipefail
case $- in *x*) set +x ;; esac

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
android_root="$(cd "$script_dir/.." && pwd)"
cd "$android_root"

: "${ANDROID_HOME:?ANDROID_HOME must point to the Android SDK}"
# Default Keystore path resolves canonical OPL/signing first while preserving historical
# Keychain entry names (`opl-link-android*`) and certificate 06656ff9... in place.
DEFAULT_OPL_SIGNING_KEYSTORE="$HOME/Library/Application Support/OPL/signing/opl-link-android-release.jks"
LEGACY_OPL_SIGNING_KEYSTORE="$HOME/Library/Application Support/OPL Link Android/signing/opl-link-android-release.jks"
if [[ -z "${OPL_ANDROID_RELEASE_KEYSTORE:-}" ]]; then
  if [[ -f "$DEFAULT_OPL_SIGNING_KEYSTORE" ]]; then
    OPL_ANDROID_RELEASE_KEYSTORE="$DEFAULT_OPL_SIGNING_KEYSTORE"
  else
    OPL_ANDROID_RELEASE_KEYSTORE="$LEGACY_OPL_SIGNING_KEYSTORE"
  fi
fi
OPL_ANDROID_RELEASE_KEY_ALIAS=${OPL_ANDROID_RELEASE_KEY_ALIAS:-opl-link-android}
export OPL_ANDROID_RELEASE_KEYSTORE OPL_ANDROID_RELEASE_KEY_ALIAS
readonly release_certificate_sha256=06656ff9f6f32d4e42670b3128391a8f6d5d350057ad816e049114b41923e814
provided_certificate=${OPL_ANDROID_RELEASE_CERT_SHA256:-$release_certificate_sha256}
provided_certificate=${provided_certificate//:/}
provided_certificate=$(printf '%s' "$provided_certificate" | tr '[:upper:]' '[:lower:]')
[[ "$provided_certificate" == "$release_certificate_sha256" ]] || {
  echo "Configured release certificate does not match the pinned release certificate" >&2
  exit 2
}
export OPL_ANDROID_RELEASE_CERT_SHA256="$release_certificate_sha256"
[[ -f "$OPL_ANDROID_RELEASE_KEYSTORE" ]] || { echo "Release keystore file is unavailable" >&2; exit 2; }
command -v security >/dev/null 2>&1 || { echo "macOS Keychain security command is required" >&2; exit 2; }

if ! store_password=$(security find-generic-password \
  -s opl-link-android-release-key \
  -a opl-link-android-release-keystore \
  -w 2>/dev/null); then
  echo "Keystore password is unavailable from macOS Keychain" >&2
  exit 2
fi
if ! key_password=$(security find-generic-password \
  -s opl-link-android-release-key \
  -a opl-link-android-release-key \
  -w 2>/dev/null); then
  unset store_password
  echo "Signing key password is unavailable from macOS Keychain" >&2
  exit 2
fi
[[ -n "$store_password" && -n "$key_password" ]] || {
  unset store_password key_password
  echo "A required macOS Keychain signing password is empty" >&2
  exit 2
}
export OPL_ANDROID_RELEASE_STORE_PASSWORD="$store_password"
export OPL_ANDROID_RELEASE_KEY_PASSWORD="$key_password"
unset store_password key_password
trap 'unset OPL_ANDROID_RELEASE_STORE_PASSWORD OPL_ANDROID_RELEASE_KEY_PASSWORD' EXIT

./gradlew :app:assembleRelease
raw_apk=app/build/outputs/apk/release/app-release.apk
out_apk=app/build/outputs/apk/release/OnePersonLab-Android-arm64.apk
cp "$raw_apk" "$out_apk"
python3 scripts/check-apk.py --release-certificate "$OPL_ANDROID_RELEASE_CERT_SHA256" "$out_apk"
shasum -a 256 "$out_apk" | awk '{print $1 "  OnePersonLab-Android-arm64.apk"}' > app/build/outputs/apk/release/Android-SHA256SUMS.txt
cat app/build/outputs/apk/release/Android-SHA256SUMS.txt
