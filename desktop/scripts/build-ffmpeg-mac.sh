#!/bin/bash
set -euo pipefail

version=8.1.1
checksum=b6863adde98898f42602017462871b5f6333e65aec803fdd7a6308639c52edf3
target="$1"
archive="$target/ffmpeg-${version}.tar.xz"
mkdir -p "$target"
if [[ ! -f "$archive" ]]; then
  /usr/bin/curl --fail --location --retry 2 --output "$archive.part" "https://ffmpeg.org/releases/ffmpeg-${version}.tar.xz"
  mv "$archive.part" "$archive"
fi
printf '%s  %s\n' "$checksum" "$archive" | /usr/bin/shasum -a 256 --check

stamp="$(/usr/bin/shasum -a 256 "$0" | cut -d ' ' -f 1)"
if [[ -x "$target/ffmpeg" && -x "$target/ffprobe" && -f "$target/build-sha" && "$(cat "$target/build-sha")" == "$stamp" ]]; then
  exit 0
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
/usr/bin/tar -xf "$archive" -C "$work"
cd "$work/ffmpeg-${version}"

# Standalone executables using only macOS libraries. Soundscape handles network I/O.
./configure --cc=/usr/bin/clang --disable-autodetect --enable-audiotoolbox \
  --disable-doc --disable-debug --disable-network --disable-ffplay --disable-avdevice \
  --enable-static --disable-shared
/usr/bin/make -j "$(getconf _NPROCESSORS_ONLN)" ffmpeg ffprobe
/usr/bin/install -m 755 ffmpeg ffprobe "$target"
/usr/bin/install -m 644 COPYING.LGPLv2.1 "$target"
printf '%s\n' "$stamp" > "$target/build-sha"
