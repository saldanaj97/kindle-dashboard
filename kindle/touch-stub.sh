#!/bin/sh
# Stand-in touch reader for dry runs off the device. Same contract as the real
# one (TOUCH_CMD in dashboard.sh):
#
#   touch-stub.sh wait <seconds>
#
# prints `tap <x> <y>` and exits 0 when a tap "lands", or exits 1 with no
# output after <seconds>. Taps come from TOUCH_STUB_FILE, one `tap <x> <y>`
# line each, taken from the top: append lines to it while dashboard.sh runs.

[ "$1" = wait ] || { echo "usage: $0 wait <seconds>" >&2; exit 2; }
secs=$2
case "$secs" in ''|*[!0-9]*) echo "seconds must be a whole number" >&2; exit 2 ;; esac
file=${TOUCH_STUB_FILE:?set TOUCH_STUB_FILE}

i=0
while [ "$i" -lt "$secs" ]; do
  if [ -s "$file" ]; then
    head -n 1 "$file"
    tail -n +2 "$file" > "$file.tmp" && mv "$file.tmp" "$file"
    exit 0
  fi
  sleep 1
  i=$((i + 1))
done
exit 1
