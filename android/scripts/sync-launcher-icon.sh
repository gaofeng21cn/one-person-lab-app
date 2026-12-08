#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
android_root="$(cd "$script_dir/.." && pwd)"
repo_root="$(cd "$android_root/.." && pwd)"
res_dir="$android_root/app/src/main/res"

src_icon="${1:-$repo_root/assets/branding/opl-app-logo.png}"
if [[ ! -f "$src_icon" ]]; then
  echo "Source OPL App icon not found: $src_icon" >&2
  exit 1
fi
command -v magick >/dev/null 2>&1 || { echo "ImageMagick (magick) is required" >&2; exit 1; }

tmp_dir="$(mktemp -d)"
trap 'rm -rf "$tmp_dir"' EXIT

master_bg="$tmp_dir/master-bg.png"
fg_scaled="$tmp_dir/fg-scaled.png"
fg_mask="$tmp_dir/fg-mask.png"
master_fg="$tmp_dir/master-fg.png"
round_base="$tmp_dir/round-base.png"

magick -size 1080x1080 \
  -define gradient:vector="0,0 1080,1080" \
  gradient:"#FAFCFF-#E4ECF9" \
  -colorspace sRGB "$master_bg"

# Crop strictly inside the macOS outer rounded-square drop-shadow bezel (circle center 512,512 radius 370px)
magick -size 1024x1024 xc:black \
  -fill white -draw "circle 512,512 512,142" \
  -blur 0x16 -colorspace Gray "$fg_mask"

magick "$src_icon" -colorspace sRGB -alpha set \
  "$fg_mask" -alpha off -compose CopyOpacity -composite \
  -crop 800x800+112+112 +repage \
  -filter Lanczos -resize 720x720 PNG32:"$fg_scaled"

magick "$master_bg" "$fg_scaled" \
  -gravity center -compose Over -composite \
  -colorspace sRGB PNG32:"$master_fg"

density_fg=(
  "mipmap-mdpi:108"
  "mipmap-hdpi:162"
  "mipmap-xhdpi:216"
  "mipmap-xxhdpi:324"
  "mipmap-xxxhdpi:432"
)
for entry in "${density_fg[@]}"; do
  bucket="${entry%%:*}"
  size="${entry##*:}"
  mkdir -p "$res_dir/$bucket"
  magick "$master_fg" -filter Lanczos -resize "${size}x${size}" PNG32:"$res_dir/$bucket/ic_launcher_foreground.png"
done

magick "$master_fg" -gravity center -crop 720x720+0+0 +repage "$round_base"

density_legacy=(
  "mipmap-mdpi:48"
  "mipmap-hdpi:72"
  "mipmap-xhdpi:96"
  "mipmap-xxhdpi:144"
  "mipmap-xxxhdpi:192"
)
for entry in "${density_legacy[@]}"; do
  bucket="${entry%%:*}"
  size="${entry##*:}"
  mkdir -p "$res_dir/$bucket"

  r_rect="$(awk -v s="$size" 'BEGIN { printf "%.2f", s * 0.225 }')"
  max_xy="$(awk -v s="$size" 'BEGIN { printf "%.2f", s - 0.5 }')"
  rect_mask="$tmp_dir/mask-rect-$size.png"
  magick -size "${size}x${size}" xc:none \
    -fill white -draw "roundrectangle 0.5,0.5 $max_xy,$max_xy $r_rect,$r_rect" \
    -alpha extract "$rect_mask"
  magick "$round_base" -colorspace sRGB -filter Lanczos -resize "${size}x${size}" -alpha set \
    "$rect_mask" -compose CopyOpacity -composite \
    PNG32:"$res_dir/$bucket/ic_launcher.png"

  half="$(awk -v s="$size" 'BEGIN { printf "%.2f", s / 2.0 }')"
  round_mask="$tmp_dir/mask-round-$size.png"
  magick -size "${size}x${size}" xc:none \
    -fill white -draw "circle $half,$half $half,0.5" \
    -alpha extract "$round_mask"
  magick "$round_base" -colorspace sRGB -filter Lanczos -resize "${size}x${size}" -alpha set \
    "$round_mask" -compose CopyOpacity -composite \
    PNG32:"$res_dir/$bucket/ic_launcher_round.png"
done

echo "Synced One Person Lab Android icons from $src_icon"
