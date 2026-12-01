**Tested on the device.** The loop runs on the real Kindle against the deployed Worker behind Cloudflare Access, in kiosk mode with deep sleep between refreshes. Battery life over days is not measured yet.

# Kindle client

`dashboard.sh` is a POSIX `sh` script (busybox ash) for the jailbroken Kindle. Each cycle it:

1. Sends one `GET` to `$BASE_URL/screen/$SCREEN.png` with the Cloudflare Access service token headers.
2. Checks the response is a PNG (8-byte signature). If so, it replaces `last.png` atomically.
3. On success, runs `eips -c` (clear) then `eips -g last.png`. The clear is only for new images, to limit ghosting.
4. On failure, logs one line and leaves the last good image on screen. If there has never been a good image, it prints `dashboard: no image yet` with `eips` text mode.
5. Sleeps for as long as the Worker's `x-refresh-seconds` header asks (see below), or `REFRESH_SECONDS` (default 600) when the header is missing or the fetch failed.

It makes no other network calls and triggers nothing. The token is passed to curl through stdin, so it is not in the process list, and it is never logged.

## Install

Everything lives in `/var/local/dashboard`, on the Kindle's internal ext3 partition. It survives reboots, a computer can't see it over USB, and `chmod` works there. Don't use `/mnt/us`: that is the USB drive, where any computer the Kindle is plugged into can copy files and permissions do nothing. `dashboard.sh` refuses a config there, and the cached `last.png` shows whatever the screen shows, so it stays off the drive too.

Over SSH as root:

1. Copy `dashboard.sh` to `/var/local/dashboard/dashboard.sh`.
2. Write `/var/local/dashboard/dashboard.conf` from `dashboard.conf.example` with your host and the service token, then `chmod 600` it. To send the token from 1Password, run the `ssh … 'cat > …'` inside `op-sa run … -- sh -c '…'`: `op run` replaces secret values in its own output with `<concealed by 1Password>`, so piping them out of it delivers that placeholder.
3. If the Kindle is lost, revoke the service token in Zero Trust.

`dashboard.conf` is gitignored. Never commit it.

## Run

Once, to test:

```sh
sh dashboard.sh --once
```

In the background (untested):

```sh
nohup sh dashboard.sh >/dev/null 2>&1 &
```

A scriptlet that starts the script is the other option (KUAL is obsolete on current jailbreaks). Logs go to `$CACHE_DIR/dashboard.log`. Only one copy runs at a time; a second start exits with "already running". `--once` exits 1 when the fetch fails.

`DASHBOARD_CONF=/path/to/file` points at a different config file.

## Kiosk mode (dashboard only)

`kiosk.sh` turns the Kindle into a dashboard-only display: it stops the Kindle interface (home screen, books, screensaver) and runs `dashboard.sh` in its place. `upstart/kindle-dashboard.conf` starts it at boot.

Install over SSH as root:

1. Copy `kiosk.sh` to `/var/local/dashboard/kiosk.sh`.
2. `mount -o remount,rw /`, write `upstart/kindle-dashboard.conf` to `/etc/upstart/kindle-dashboard.conf`, then `mount -o remount,ro /`.
3. Turn it on: `touch /mnt/us/KINDLE_DASHBOARD_KIOSK`, then reboot.

Turn it off: `rm /mnt/us/KINDLE_DASHBOARD_KIOSK && reboot`. To remove it completely, also delete `/etc/upstart/kindle-dashboard.conf` (remount `/` read-write first).

How it behaves at boot:

- With the switch file missing it changes nothing, not even the USB mode, so the Kindle and its USB drive mode behave as stock.
- It waits for the Kindle's storage (`/mnt/us`) to be mounted on the Kindle. While a computer has it mounted as a drive, the script leaves the USB mode and the interface alone, and you get the normal Kindle ("USB drive mode"). Once you eject the drive or unplug the cable, the kiosk starts.
- It then switches USB to network mode and starts dropbear, as Jobman's "Enable USB SSH" does, so SSH over USB works without the Jobman app.
- It stops the interface only if `dashboard.sh --check` passes and, when a computer is attached, USB SSH is up. Otherwise the normal Kindle stays, so the device is always recoverable.
- If the dashboard loop ever exits, it starts the Kindle interface again instead of leaving a frozen screen.
- dropbear runs in its own session, so SSH survives the kiosk job stopping.
- Stopping `x` and `lab126_gui` takes the whole interface down; `wifid`, `cmd`, `powerd`, `volumd` and `dbus` keep running, so Wi-Fi works.
- Logs go to `/var/local/dashboard/kiosk.log`.

Lessons from the device:

- **Never switch USB to network mode while a computer has the drive mounted.** An earlier version did, which is an unclean removal: the storage was left dirty, the Kindle refused to mount it on later boots and showed "Critical device error E3", and Jobman stopped opening. `dosfsck -n` found only the dirty flag; a boot without the Mac grabbing the drive mounted it again.
- USB SSH set from the Jobman app does not survive a reboot.
- With a computer attached at boot, the Kindle exports its storage as a drive, so `/mnt/us` (and any file on it) is invisible on the Kindle until USB leaves drive mode. The Kindle's own `/mnt/us/DONT_START_FRAMEWORK` switch fails for the same reason, so the kiosk uses its own logic.
- Jobman's boot recovery window did not appear on this device; don't count on it as an escape.

## Dry run on a Mac

```sh
DASHBOARD_CONF=./my-test.conf sh dashboard.sh --once --dry-run
```

Tap navigation off the device: start the Worker over HTTPS (`npx wrangler dev --local-protocol https --var ACCESS_DEV_BYPASS:1` from `worker/`), save its self-signed certificate as the config's `CA_BUNDLE`, set `NAV=1`, `TOUCH_CMD` to `touch-stub.sh` and `SCREEN="home"`, run without `--once` with `TOUCH_STUB_FILE` set, and append lines such as `tap 500 780` to that file. The log shows each `nav: tap x,y -> screen`.

The fetch still runs (so point `BASE_URL` at something safe); `eips` and `lipc-set-prop` are printed instead of run, with the secret masked. Set `CACHE_DIR` to a temp folder.

## Config

See `dashboard.conf.example`. Required: `BASE_URL` (must be `https://`), `SCREEN` (a screen name such as `home` or `trade-plans`), `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET`. Optional: `SERVER_REFRESH` (`1`, the default, follows the Worker's refresh header; `0` always waits `REFRESH_SECONDS`), `REFRESH_SECONDS` (at least 60; default 600), `REFRESH_MAX_SECONDS` (longest wait the Worker may ask for; at least 60; default 3600), `CACHE_DIR`, `CA_BUNDLE` (adds `curl --cacert`), `PREVENT_SCREENSAVER=1` (calls `lipc-set-prop com.lab126.powerd preventScreenSaver 1`; kiosk mode sets it itself), `SLEEP_MODE` (`awake`, the default, `suspend`, or `auto`; see below and Tap navigation), `NAV`, `TOUCH_CMD`, `NAV_IDLE_SECONDS`, `AWAKE_WINDOW_SECONDS`, `TOUCH_WAKE_PATH` (Tap navigation).

## Refresh timing

Each screen response carries `x-refresh-seconds`, the Worker's answer to "when should I fetch again", from the New York market clock:

- Regular session open (Mon to Fri, 09:30 to 16:00 New York): 300 s.
- Closed: 1800 s, shortened so the first fetch of the day lands about a minute after 09:30.

The script reads the header from the last good fetch and holds it between 60 s and `REFRESH_MAX_SECONDS`. A failed fetch retries after `REFRESH_SECONDS`. Each successful fetch logs the wait it chose (`next fetch in 300 s`). There is no holiday calendar, so a market holiday refreshes at the open rate. The values live in `REFRESH` in `worker/src/config.ts`.

## Deep sleep (`SLEEP_MODE=suspend`)

Between refreshes the loop turns Wi-Fi off, arms the RTC alarm (`/sys/class/rtc/rtc0/wakealarm`), suspends to RAM (`echo mem > /sys/power/state`), and turns Wi-Fi back on after waking. E-ink keeps the image with no power, so the Kindle can run on battery. Each successful refresh logs the battery level.

- It never suspends while a computer is on the USB cable (`/sys/class/udc/*/state` is `configured`), so plugging one in brings SSH back within one refresh.
- The kernel refuses to suspend while Wi-Fi is connected or the display is still updating (wake locks `WLAN`, `hwtcon_wakelock`, `cmdq_wakelock`); hence Wi-Fi off and a 5 s pause first. If it still refuses after 5 tries, that cycle sleeps awake and logs `suspend refused`.
- Use it with kiosk mode: with the Kindle interface running, its own wake locks keep the device from suspending.

## Tap navigation (`NAV=1`, not yet on the device)

With `NAV=1`, a tap opens another screen: set `SCREEN="home"`, tap a tile to open its screen, tap a screen's title to go back. After `NAV_IDLE_SECONDS` (default 120) without a tap, the Kindle returns to `SCREEN`. Each screen response carries an `x-nav` header (see the main README) that says where each tap goes; the script saves it next to the image as `nav.map` and looks taps up in it. A tap only ever fetches another screen, so it can't trigger anything (standing rule 2). Off by default: `NAV=0` behaves exactly as before.

**Touch reader.** `dashboard.sh` reads taps through `TOUCH_CMD`, a separate program with one job:

```
$TOUCH_CMD wait <seconds>    # prints "tap <x> <y>" in screen pixels and exits 0,
                             # or exits non-zero with no output on timeout
```

`touch-stub.sh` is a stand-in for dry runs off the device: it hands out taps written to `TOUCH_STUB_FILE`, one `tap <x> <y>` line each. **The real reader doesn't exist yet.** It needs these facts from the Kindle (over USB SSH):

1. Which input device is the touchscreen, and which is the power button: `cat /proc/bus/input/devices`.
2. Raw touch events while tapping each corner of the screen, to get the coordinate range, rotation and multi-touch protocol: `hexdump -v -e '16/1 "%02x " "\n"' /dev/input/eventN` (or `od` if `hexdump` is missing).
3. Which tools busybox has for a shell-only reader: `busybox --list | grep -E 'hexdump|od|timeout|dd'`.

**Power (`SLEEP_MODE=auto`).** Awake on a charger, deep sleep on battery:

- **On a charger** (`powerd`'s `isCharging`, or a battery status of `Charging` or `Full`): it never suspends, so taps work at any time.
- **On battery:** after each refresh it deep-sleeps until the next one. Waking it early opens a tap window: it fetches a fresh image and reads taps for `AWAKE_WINDOW_SECONDS` (default 90, longer after each tap). When the window ends, it goes back to `SCREEN` and sleeps again.
- **What wakes it early:** the power button should, as it does on a stock Kindle. A tap can too if the touch controller can be a wake source: set `TOUCH_WAKE_PATH` to the controller's `power/wakeup` file and the script writes `enabled` there before each suspend.

Both wake paths need checking on the device:

4. Power button: `echo 0 > /sys/class/rtc/rtc0/wakealarm; echo $(( $(cat /sys/class/rtc/rtc0/since_epoch) + 120 )) > /sys/class/rtc/rtc0/wakealarm; echo mem > /sys/power/state` with Wi-Fi off, press the button after ~20 s, and confirm it woke well before 120 s (`dmesg | tail`).
5. Tap: find the touch controller's wakeup file (`ls /sys/bus/i2c/devices/*/power/wakeup`, matched to the device from step 1), `echo enabled >` it, then repeat step 4 tapping the screen instead.
6. Charger detection: `lipc-get-prop com.lab126.powerd isCharging` and `cat /sys/class/power_supply/*/status`, on and off the charger.

If a tap can't wake it, the power button is the way in on battery. If neither works, `SLEEP_MODE=awake` keeps taps live on battery, at a battery cost the device check would measure.

## Device results

Verified on the real Kindle (KT5, firmware 5.19.2.0.1, jailbroken):

- Framebuffer is 1072 x 1448, matching `SCREEN_SIZE` in the Worker.
- The Kindle's curl 7.86 (OpenSSL 1.0.2q) reaches Cloudflare over HTTPS with TLS 1.2 and verifies the certificate. `CA_BUNDLE` is not needed.
- `curl -K -` (config from stdin, which keeps the token out of the process list) works.
- busybox has `head -c` and `od`, so the PNG signature check works.
- `eips -g` shows the Worker's 8-bit grayscale PNG crisply.
- Installed in `/var/local/dashboard`, `sh dashboard.sh --once` fetches `<your-domain>/screen/trade-plans.png` through Access with the service token and displays it (exit 0). With no Wi-Fi it logs "Could not resolve host", shows "no image yet" and exits 1.
- Deep sleep (MT8110 "Bellatrix", firmware 5.19.2.0.1): `echo mem > /sys/power/state` with the rtc0 wake alarm suspends on the first try once Wi-Fi is off and the display idle; it woke after 59 s of a 60 s alarm and Wi-Fi reconnected in 5 s. In the loop, a 2-minute refresh slept and redrew on time. With Wi-Fi on, the kernel refuses with "Device or resource busy".
- `/var/local` is ext3 (`/dev/mmcblk0p9`), survives reboots, and `chmod 600` holds there. `/mnt/us` is a FUSE view of a vfat image; the script refuses a config under it.

## Still untested

- Battery life with `SLEEP_MODE=suspend` over a day or more (only short runs so far).
- A failed fetch while offline recovering on the next cycle.
- Following the Worker's `x-refresh-seconds` header on the device, and deep sleeps of 30 minutes (only 1- and 2-minute sleeps so far). Check with `sh dashboard.sh --once`: the log line should end `next fetch in N s`.
