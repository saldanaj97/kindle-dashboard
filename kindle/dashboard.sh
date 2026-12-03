#!/bin/sh
# Kindle dashboard client. Fetches a screen PNG from the backend and shows it
# with eips. Display only: the only network call is one GET per cycle. The
# Worker's x-refresh-seconds header sets the wait before the next cycle.
# With NAV=1 a tap opens the screen the Worker's x-nav header names for that
# spot: still only GETs of screens, never an action.
#
# Usage: sh dashboard.sh [--once] [--dry-run] [--check]
#   --once      fetch and display one time, then exit
#   --check     validate the config and exit (1 if invalid or already running)
#   --dry-run   print the eips/lipc commands instead of running them
#               (same as DRY_RUN=1). The fetch still runs.
# Env: DASHBOARD_CONF overrides the config path (default: dashboard.conf next
#      to this script). Install under /var/local/dashboard: /mnt/us is the
#      USB drive, and the script refuses a config there.

ONCE=0
CHECK=0
DRY_RUN=${DRY_RUN:-0}
for arg in "$@"; do
  case "$arg" in
    --once) ONCE=1 ;;
    --dry-run) DRY_RUN=1 ;;
    --check) CHECK=1 ;;
    -h|--help) sed -n '2,15p' "$0"; exit 0 ;;
    *) echo "unknown argument: $arg" >&2; exit 2 ;;
  esac
done

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
CONF=${DASHBOARD_CONF:-$SCRIPT_DIR/dashboard.conf}
if [ ! -f "$CONF" ]; then
  echo "dashboard: config not found: $CONF" >&2
  exit 1
fi
# /mnt/us is the drive a computer sees over USB, where permissions do nothing:
# a token there can be copied by anyone who plugs the Kindle in.
case "$(cd "$(dirname "$CONF")" && pwd)/" in
  /mnt/us/*|/mnt/base-us/*)
    echo "dashboard: refusing a config on the USB drive ($CONF); move it to /var/local/dashboard" >&2
    exit 1 ;;
esac
# shellcheck disable=SC1090
. "$CONF"

REFRESH_SECONDS=${REFRESH_SECONDS:-600}
SERVER_REFRESH=${SERVER_REFRESH:-1}
REFRESH_MAX_SECONDS=${REFRESH_MAX_SECONDS:-3600}
CACHE_DIR=${CACHE_DIR:-/var/local/dashboard}
PREVENT_SCREENSAVER=${PREVENT_SCREENSAVER:-0}
CA_BUNDLE=${CA_BUNDLE:-}
SLEEP_MODE=${SLEEP_MODE:-awake}
case "$SLEEP_MODE" in
  awake|suspend|auto) ;;
  *) echo "dashboard: SLEEP_MODE must be awake, suspend or auto" >&2; exit 1 ;;
esac
# Tap navigation (off by default). TOUCH_CMD is the touch reader: run as
# `$TOUCH_CMD wait <seconds>`, it prints `tap <x> <y>` in screen pixels and
# exits 0 when a tap lands, or exits non-zero with no output on timeout.
NAV=${NAV:-0}
TOUCH_CMD=${TOUCH_CMD:-}
NAV_IDLE_SECONDS=${NAV_IDLE_SECONDS:-120}
AWAKE_WINDOW_SECONDS=${AWAKE_WINDOW_SECONDS:-90}
TOUCH_WAKE_PATH=${TOUCH_WAKE_PATH:-}
case "$NAV" in
  0|1) ;;
  *) echo "dashboard: NAV must be 0 or 1" >&2; exit 1 ;;
esac
for v in NAV_IDLE_SECONDS AWAKE_WINDOW_SECONDS; do
  eval "val=\$$v"
  case "$val" in
    ''|*[!0-9]*) echo "dashboard: $v must be a whole number" >&2; exit 1 ;;
  esac
  if [ "$val" -lt 10 ]; then
    echo "dashboard: $v must be at least 10" >&2
    exit 1
  fi
done
if [ "$NAV" = 1 ] && [ ! -x "$TOUCH_CMD" ]; then
  echo "dashboard: NAV=1 needs TOUCH_CMD, an executable touch reader" >&2
  exit 1
fi

missing=""
for v in BASE_URL SCREEN CF_ACCESS_CLIENT_ID CF_ACCESS_CLIENT_SECRET; do
  eval "val=\${$v:-}"
  [ -n "$val" ] || missing="$missing $v"
done
if [ -n "$missing" ]; then
  echo "dashboard: missing required config:$missing" >&2
  exit 1
fi
for v in REFRESH_SECONDS REFRESH_MAX_SECONDS; do
  eval "val=\$$v"
  case "$val" in
    ''|*[!0-9]*) echo "dashboard: $v must be a whole number" >&2; exit 1 ;;
  esac
  if [ "$val" -lt 60 ]; then
    echo "dashboard: $v must be at least 60" >&2
    exit 1
  fi
done
case "$SERVER_REFRESH" in
  0|1) ;;
  *) echo "dashboard: SERVER_REFRESH must be 0 or 1" >&2; exit 1 ;;
esac
# Screen names go into the URL, so only plain names.
case "$SCREEN" in
  *[!a-z0-9-]*) echo "dashboard: SCREEN must be a screen name (a-z, 0-9, -)" >&2; exit 1 ;;
esac
# The service token travels in headers, so never send it over plain HTTP.
case "$BASE_URL" in
  https://*) ;;
  *) echo "dashboard: BASE_URL must start with https://" >&2; exit 1 ;;
esac

# Files written here stay private to root: the cached image shows the screen,
# and the response headers can include an Access session cookie.
umask 077
mkdir -p "$CACHE_DIR" || { echo "dashboard: cannot create $CACHE_DIR" >&2; exit 1; }
LAST="$CACHE_DIR/last.png"
TMP="$CACHE_DIR/fetch.tmp"
HDR="$CACHE_DIR/fetch.headers"
LOG="$CACHE_DIR/dashboard.log"
NAVMAP="$CACHE_DIR/nav.map"
# The screen on show. SCREEN is where the loop starts and where it returns
# after NAV_IDLE_SECONDS without a tap.
current=$SCREEN
screen_url() { echo "${BASE_URL%/}/screen/$current.png"; }
URL=$(screen_url)

# One copy at a time: two loops would race on fetch.tmp. The PID file lives in
# /tmp (cleared on reboot) and is ignored when its process is gone, so a crash
# or power loss never blocks the next start.
PIDFILE=/tmp/kindle-dashboard.pid
if [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE" 2>/dev/null)" 2>/dev/null; then
  echo "dashboard: already running (pid $(cat "$PIDFILE"))" >&2
  exit 1
fi
[ "$CHECK" = 1 ] && { echo "dashboard: config ok"; exit 0; }
echo $$ > "$PIDFILE"
# Wi-Fi back on whatever happens: an exit mid-suspend must not strand it off.
trap 'rm -f "$PIDFILE"; [ -n "$touch_pid" ] && kill "$touch_pid" 2>/dev/null; [ "$wifi_off" = 1 ] && lipc-set-prop com.lab126.cmd wirelessEnable 1 >/dev/null 2>&1' EXIT
trap 'exit 130' INT TERM
wifi_off=0
touch_pid=""

log() {
  line="$(date '+%Y-%m-%d %H:%M:%S') $*"
  echo "$line" >&2
  echo "$line" >> "$LOG" 2>/dev/null
  # Keep the log small: trim to the last 200 lines once it passes ~100 KB.
  if [ -f "$LOG" ] && [ "$(wc -c < "$LOG")" -gt 100000 ]; then
    tail -n 200 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"
  fi
}

# Run a device command, or print it in dry-run mode.
run() {
  if [ "$DRY_RUN" = 1 ]; then
    echo "[dry-run] $*"
  else
    "$@"
  fi
}

is_png() {
  [ -s "$1" ] || return 1
  sig=$(head -c 8 "$1" | od -An -v -t x1 | tr -d ' \n')
  [ "$sig" = "89504e470d0a1a0a" ]
}

# Returns 0 when a new valid PNG replaced last.png.
fetch() {
  rm -f "$TMP" "$HDR"
  URL=$(screen_url)
  # Headers go in through a curl config on stdin, so the secret never appears
  # in the process list.
  # shellcheck disable=SC2086
  printf 'header = "CF-Access-Client-Id: %s"\nheader = "CF-Access-Client-Secret: %s"\n' \
    "$CF_ACCESS_CLIENT_ID" "$CF_ACCESS_CLIENT_SECRET" |
    curl -K - --silent --show-error --fail \
      --connect-timeout 15 --max-time 60 \
      ${CA_BUNDLE:+--cacert "$CA_BUNDLE"} \
      -D "$HDR" -o "$TMP" "$URL" 2>"$CACHE_DIR/curl.err"
  rc=$?
  if [ "$rc" -ne 0 ]; then
    log "fetch failed (curl exit $rc): $(head -n 1 "$CACHE_DIR/curl.err" 2>/dev/null)"
    rm -f "$TMP"
    return 1
  fi
  if ! is_png "$TMP"; then
    log "fetch failed: response is not a PNG"
    rm -f "$TMP"
    return 1
  fi
  mv "$TMP" "$LAST"
  # The tap map for the image now on screen; none when the Worker sent none.
  grep -i '^x-nav:' "$HDR" | sed 's/^[^:]*:[[:space:]]*//' | tr -d '\r' | tail -n 1 > "$NAVMAP"
  return 0
}

# The screen a tap at ($1, $2) opens, from the x-nav map of the image on
# screen; empty when the tap is outside every area. Entries are
# target:x,y,width,height separated by ";". Malformed entries are skipped.
nav_target() {
  [ -s "$NAVMAP" ] || return 0
  tr ';' '\n' < "$NAVMAP" | while IFS=':,' read -r t ax ay aw ah rest; do
    [ -z "$rest" ] || continue
    case "$t" in ''|*[!a-z0-9-]*) continue ;; esac
    for n in "$ax" "$ay" "$aw" "$ah"; do
      case "$n" in ''|*[!0-9]*) continue 2 ;; esac
    done
    if [ "$1" -ge "$ax" ] && [ "$1" -lt $((ax + aw)) ] && [ "$2" -ge "$ay" ] && [ "$2" -lt $((ay + ah)) ]; then
      echo "$t"
      break
    fi
  done
}

# Seconds to wait before the next fetch: the Worker's x-refresh-seconds
# header from the last good fetch, held to 60..REFRESH_MAX_SECONDS.
# REFRESH_SECONDS when the header is missing or unreadable, or SERVER_REFRESH=0.
next_wait() {
  w=""
  if [ "$SERVER_REFRESH" = 1 ] && [ -f "$HDR" ]; then
    w=$(grep -i '^x-refresh-seconds:' "$HDR" | sed -n 's/^[^:]*:[[:space:]]*\([0-9][0-9]*\)[[:space:]]*$/\1/p' | tail -n 1)
  fi
  case "$w" in ''|*[!0-9]*) echo "$REFRESH_SECONDS"; return ;; esac
  # Strip leading zeros so sh doesn't read the number as octal. More than six
  # digits could overflow sh arithmetic, so those count as the cap.
  w=$(echo "$w" | sed 's/^0*//')
  if [ -z "$w" ]; then w=60
  elif [ "${#w}" -gt 6 ] || [ "$w" -gt "$REFRESH_MAX_SECONDS" ]; then w=$REFRESH_MAX_SECONDS
  elif [ "$w" -lt 60 ]; then w=60
  fi
  echo "$w"
}

show() {
  if [ -s "$LAST" ]; then
    run eips -g "$LAST" || log "display failed: eips -g exited $?"
  else
    run eips 0 0 "dashboard: no image yet" || log "display failed: eips exited $?"
  fi
}

# A computer (not a wall charger) is on the USB cable: the gadget has been
# enumerated by a host, whether it is active or suspended.
host_connected() { grep -qxE 'addressed|configured|suspended' /sys/class/udc/*/state 2>/dev/null; }

# Deep sleep between refreshes (SLEEP_MODE=suspend): Wi-Fi off, the RTC alarm
# armed, suspend to RAM, then Wi-Fi back on. E-ink keeps the image with no
# power. The kernel refuses to suspend while Wi-Fi is connected or the display
# is still updating (wake locks WLAN, hwtcon_wakelock), hence Wi-Fi off and a
# pause first. An early wake (power button, charger) suspends again for the
# rest of the interval. Returns 1 when it could not suspend at all, so the
# caller sleeps awake instead.
# sleep in the background and wait for it, so TERM (initctl stop) is handled
# at once instead of after the whole interval.
nap() { sleep "$1" & wait $!; }

RTC=/sys/class/rtc/rtc0
# Arms the RTC alarm $1 seconds from now and checks it took; 1 if it did not.
arm_alarm() {
  now=$(cat "$RTC/since_epoch" 2>/dev/null)
  case "$now" in ''|*[!0-9]*) return 1 ;; esac
  target=$((now + $1))
  echo 0 > "$RTC/wakealarm" 2>/dev/null
  echo "$target" > "$RTC/wakealarm" 2>/dev/null
  [ "$(cat "$RTC/wakealarm" 2>/dev/null)" = "$target" ]
}
# With NAV=1, an early wake that is not the alarm (power button, a tap when
# the touch controller can wake the device, a charger plugged in) returns 2:
# someone wants to use the Kindle, so the caller opens the tap window.
suspend_for() {
  [ -w /sys/power/state ] && [ -w "$RTC/wakealarm" ] || return 1
  # Let a tap wake the device, where the touch controller supports it.
  # Untested on device: TOUCH_WAKE_PATH is the controller's power/wakeup file.
  [ "$NAV" = 1 ] && [ -n "$TOUCH_WAKE_PATH" ] && echo enabled > "$TOUCH_WAKE_PATH" 2>/dev/null
  woke=0
  t0=$(date +%s)
  lipc-set-prop com.lab126.cmd wirelessEnable 0 >/dev/null 2>&1
  wifi_off=1
  sleep 5
  refused=0
  slept=0
  while :; do
    left=$(( $1 - ($(date +%s) - t0) ))
    # Close enough: the rest is shorter than a suspend round trip.
    [ "$left" -lt 15 ] && break
    # A computer was plugged in (it may have woken us): stay awake for SSH.
    host_connected && break
    if ! arm_alarm "$left"; then
      log "could not arm the RTC wake alarm; not suspending"
      break
    fi
    sync
    if echo mem > /sys/power/state 2>/dev/null; then
      slept=1
      # Woken well before the alarm: by a person, not the clock.
      if [ "$NAV" = 1 ] && [ $(( $(date +%s) - t0 )) -lt $(( $1 - 15 )) ]; then
        woke=1
        break
      fi
    else
      refused=$((refused + 1))
      [ "$refused" -ge 5 ] && break
      sleep 3
    fi
  done
  echo 0 > "$RTC/wakealarm" 2>/dev/null
  lipc-set-prop com.lab126.cmd wirelessEnable 1 >/dev/null 2>&1
  wifi_off=0
  if [ "$slept" -ne 1 ]; then
    [ "$refused" -ge 5 ] && log "suspend refused $refused times (wake lock held); sleeping awake this cycle"
    left=$(( $1 - ($(date +%s) - t0) ))
    [ "$left" -gt 0 ] && nap "$left"
    return 0
  fi
  # Wi-Fi took about 5 s to reconnect in testing; give it up to a minute.
  n=0
  while [ "$n" -lt 12 ] && [ "$(lipc-get-prop com.lab126.wifid cmState 2>/dev/null)" != CONNECTED ]; do
    sleep 5
    n=$((n + 1))
  done
  [ "$woke" = 1 ] && { log "woken early; taps on for $AWAKE_WINDOW_SECONDS s"; return 2; }
  return 0
}

# On a charger: the gadget sees a power source, or powerd says it is charging.
# Untested on device.
on_charger() {
  [ "$(lipc-get-prop com.lab126.powerd isCharging 2>/dev/null)" = 1 ] && return 0
  grep -qxE 'Charging|Full' /sys/class/power_supply/*/status 2>/dev/null
}

# Whether to deep-sleep between refreshes now: suspend, or auto on battery.
should_suspend() {
  [ "$DRY_RUN" != 1 ] || return 1
  host_connected && return 1
  case "$SLEEP_MODE" in
    suspend) return 0 ;;
    auto) on_charger && return 1; return 0 ;;
    *) return 1 ;;
  esac
}

# Waits $1 seconds until the next refresh. Stays awake while a computer is
# attached, so SSH over USB keeps working: plug one in and the Kindle stops
# sleeping after its next wake-up.
wait_next() {
  if should_suspend; then
    suspend_for "$1"
    rc=$?
    [ "$rc" -ne 1 ] && return "$rc"
  fi
  nap "$1"
}

# --- Tap navigation (NAV=1) ---
# The loop waits for the next refresh, a tap, or the idle return to SCREEN,
# whichever comes first. Taps are read while the Kindle is awake: always
# when it doesn't deep-sleep, and for AWAKE_WINDOW_SECONDS after a refresh
# the person asked for (a tap, or waking it) when it does.
last_tap=0
awake_until=0

# Sets current to the screen to fetch next and returns 0 when something
# should be fetched before the scheduled refresh; returns 1 at the refresh.
wait_nav() {
  deadline=$(( $(date +%s) + $1 ))
  # Set when suspend is configured but fails: stay awake and keep reading taps.
  no_suspend=0
  while :; do
    now=$(date +%s)
    left=$((deadline - now))
    [ "$left" -le 0 ] && return 1
    # Back to SCREEN once nobody has tapped for a while.
    if [ "$current" != "$SCREEN" ] && [ $((now - last_tap)) -ge "$NAV_IDLE_SECONDS" ]; then
      log "nav: idle $NAV_IDLE_SECONDS s, back to $SCREEN"
      current=$SCREEN
      return 0
    fi
    if [ "$no_suspend" = 0 ] && should_suspend && [ "$now" -ge "$awake_until" ]; then
      # Leave SCREEN up while asleep, not a screen someone left open.
      if [ "$current" != "$SCREEN" ]; then
        current=$SCREEN
        return 0
      fi
      suspend_for "$left"
      rc=$?
      if [ "$rc" = 1 ]; then
        no_suspend=1
        continue
      fi
      [ "$rc" = 2 ] || return 1
      # Woken by a person: fresh image, then taps on.
      awake_until=$(( $(date +%s) + AWAKE_WINDOW_SECONDS ))
      return 0
    fi
    # Listen until the refresh, the idle return or the end of the window.
    listen=$left
    if [ "$current" != "$SCREEN" ]; then
      idle_left=$((last_tap + NAV_IDLE_SECONDS - now))
      [ "$idle_left" -lt "$listen" ] && listen=$idle_left
    fi
    if [ "$no_suspend" = 0 ] && should_suspend; then
      win_left=$((awake_until - now))
      [ "$win_left" -lt "$listen" ] && listen=$win_left
    fi
    [ "$listen" -lt 1 ] && listen=1
    # In the background and waited for, like nap, so TERM (initctl stop) is
    # handled at once instead of after the whole listen.
    started=$(date +%s)
    "$TOUCH_CMD" wait "$listen" > "$CACHE_DIR/touch.out" 2>/dev/null &
    touch_pid=$!
    wait "$touch_pid"
    touch_pid=""
    ev=$(head -n 1 "$CACHE_DIR/touch.out" 2>/dev/null)
    # A reader that fails at once (device missing or busy) must not spin.
    [ -z "$ev" ] && [ "$(date +%s)" -le "$started" ] && nap 1
    # Expect exactly "tap <x> <y>"; anything else is a timeout or noise.
    kind=""; tx=""; ty=""; extra=""
    read -r kind tx ty extra <<EOF2
$ev
EOF2
    [ "$kind" = tap ] && [ -z "$extra" ] || continue
    case "$tx" in ''|*[!0-9]*) continue ;; esac
    case "$ty" in ''|*[!0-9]*) continue ;; esac
    target=$(nav_target "$tx" "$ty")
    [ -n "$target" ] || continue
    log "nav: tap $tx,$ty -> $target"
    last_tap=$(date +%s)
    awake_until=$((last_tap + AWAKE_WINDOW_SECONDS))
    current=$target
    return 0
  done
}

if [ "$DRY_RUN" = 1 ]; then
  echo "[dry-run] curl -K - --fail ... -H 'CF-Access-Client-Id: $CF_ACCESS_CLIENT_ID' -H 'CF-Access-Client-Secret: ****' -o $TMP $URL"
fi

if [ "$PREVENT_SCREENSAVER" = 1 ] && { command -v lipc-set-prop >/dev/null 2>&1 || [ "$DRY_RUN" = 1 ]; }; then
  # Untested on device.
  run lipc-set-prop com.lab126.powerd preventScreenSaver 1
fi

while :; do
  if fetch; then
    ok=0
    # Full-screen clear first, only when there is a new image, to limit ghosting.
    # Skipped when the fetch failed so the last good image stays untouched.
    run eips -c
    show
    next=$(next_wait)
    # The headers can carry an Access session cookie; don't keep them.
    rm -f "$HDR"
    batt=$(lipc-get-prop com.lab126.powerd battLevel 2>/dev/null)
    log "ok: updated $LAST${batt:+ (battery $batt%)}, next fetch in $next s"
  else
    ok=1
    rm -f "$HDR"
    # Retry at the fixed rate: a failed response carries no usable header.
    next=$REFRESH_SECONDS
    # Keep the last good image. Only draw when nothing is on screen yet.
    [ -s "$LAST" ] || show
  fi
  # --once exits with the fetch result, so callers can tell a failed fetch.
  [ "$ONCE" = 1 ] && exit "$ok"
  if [ "$NAV" = 1 ]; then
    # After a failed fetch the last good image stays up, and so does its tap
    # map, so taps keep working from the screen actually shown. A failed tap
    # stays on the screen shown; a failed return to SCREEN keeps aiming at
    # SCREEN, retried at the refresh, so it can't bounce straight back.
    if [ "$ok" = 0 ]; then
      shown=$current
    elif [ "$current" != "$SCREEN" ]; then
      current=${shown:-$SCREEN}
    fi
    wait_nav "$next"
  else
    wait_next "$next"
  fi
done
