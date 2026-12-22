#!/bin/bash

# Required parameters:
# @raycast.schemaVersion 1
# @raycast.title Toggle Monitor Input
# @raycast.mode silent
# @raycast.packageName System
#
# Optional parameters:
# @raycast.icon 🖥️
# @raycast.needsConfirmation false
#
# Documentation:
# @raycast.description Switch LG ULTRAFINE to the other Mac's input (HDMI 1 <-> USB-C) via BetterDisplay CLI
# @raycast.author Duc Vu
# @raycast.authorURL https://github.com/vaduc079

BD_CLI="/opt/homebrew/bin/betterdisplaycli"
DISPLAY_NAME="LG ULTRAFINE"
HDMI1_HOST="duc-mac-mini"
USBC_SOURCE="16"   # USB-C (LG alt) — use 15 if your monitor uses "DP 2 / USB-C (LG alt)"
HDMI1_SOURCE="17"  # HDMI 1 (LG alt)

# Use LocalHostName so corporate DNS/VPN doesn't affect host detection.
host=$(scutil --get LocalHostName)

if [ "$host" = "$HDMI1_HOST" ]; then
  target_source="$USBC_SOURCE"
  target_label="USB-C"
else
  target_source="$HDMI1_SOURCE"
  target_label="HDMI 1"
fi

if "$BD_CLI" perform -name="$DISPLAY_NAME" -changeInputSource="$target_source" >/dev/null 2>&1; then
  echo "Switched $DISPLAY_NAME to $target_label"
else
  echo "Failed to switch $DISPLAY_NAME to $target_label" >&2
  exit 1
fi
