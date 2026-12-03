# Kindle Dashboard

Turns a jailbroken Kindle into an e-ink dashboard. Producers in the cloud push data to a small backend, the backend draws each screen as a PNG, and the Kindle only downloads and shows images.

Status: the backend, Home and its three screens (trade plans, market summary, daily check) and the web app are deployed behind Cloudflare Access (the owner's domain is not in the repo; see Deploying to set up your own). No producer pushes real data yet. The Kindle client runs on a jailbroken Kindle in kiosk mode with deep sleep; battery life over days and a few details are not tested yet (see `kindle/README.md`).

## How it fits together

```
Producers (cloud)                  Backend (Cloudflare Worker)                Kindle
─────────────────                  ───────────────────────────                ──────
trading data fetcher  ──POST──▶    /ingest/<source>   (secret per producer)
AI summary agent      ──POST──▶    stores latest data (KV), history (D1) later
dev board, weather …  ──POST──▶    renders each screen to a grayscale PNG
                                   /screen/<name>.png ◀──GET (Access token)── curl + eips -g
```

- **Backend:** a Cloudflare Worker. It owns the ingest API, storage, rendering, and the data contract producers follow.
- **Producers:** live with the data they report. Each one authenticates with its own secret and pushes data to, or clears, only its own source.
- **Kindle client:** a shell script on the jailbroken Kindle that fetches a screen, shows it with `eips -g`, and sleeps for as long as the Worker's `x-refresh-seconds` header says: 5 minutes while the market is open, 30 minutes while it is closed. It holds only a Cloudflare Access service token.

## Run it locally

Needs Node 22+ and npm. Everything below runs on your machine only; nothing touches a Cloudflare account.

```sh
cd worker
npm install
cp .dev.vars.example .dev.vars   # local-only ingest secrets
npm test                         # Vitest inside the Workers runtime
npm run typecheck
npm run preview                  # writes screen PNGs to ../out/ (gitignored)
npm run sim                      # screen simulator on http://127.0.0.1:8790
npm run dev                      # wrangler dev on http://localhost:8787
```

`npm run preview` starts `wrangler dev`, pushes the made-up payloads in `contract/examples/` through the real ingest route, and saves each screen three ways: `out/<screen>.png` (fresh data), `out/<screen>-stale.png` (data 8 days old, so the stale banner shows) and `out/<screen>-empty.png` (no data yet).

### Screen simulator

`npm run sim` shows each screen the way the Kindle will, without the device: the 1072×1448 panel inside a Kindle-sized bezel, with optional 16-level gray and paper tone. It starts its own `wrangler dev` and re-fetches the screen whenever the Worker rebuilds, so edits under `worker/src/` show up in a second or two.

- **Same request as the Kindle.** It fetches `GET /screen/<name>.png` and shows what `dashboard.sh` would check: status, PNG size, bit depth, the `x-data-stale`, `x-data-as-of` and `x-refresh-seconds` headers, and whether the Kindle would display the image or keep its last one.
- **Tap navigation.** Click the screen to tap it: the simulator looks the click up in the screen's `x-nav` header and opens the target, as the Kindle client will. **Outline tap areas** draws them. With Home selected, the data buttons push every source.
- **Data.** Buttons push the contract example or the largest allowed payload, fresh or 8 days old, through the real ingest route. You can also edit the JSON and push it; contract errors show in the page. Pushes only ever go to the local Worker.
- **Live.** Started with `SIM_LIVE_URL=https://<your-domain>` and the Access service token in `CF_CLIENT_ID` / `CF_CLIENT_SECRET` (for example `SIM_LIVE_URL=https://<your-domain> op-sa run --environment <id> -- npm run sim`), it can also fetch the deployed screens, read-only. Without `SIM_LIVE_URL` live mode is off. The token stays in the server process and never reaches the browser.
- `npm run sim -- --fresh` starts with empty local data. `SIM_PORT` changes the port. It listens on 127.0.0.1 only.

With `npm run dev` running, try the routes by hand:

```sh
curl -i -X POST http://localhost:8787/ingest/trade-plans \
  -H "Authorization: Bearer local-dev-trading-secret" \
  -H "Content-Type: application/json" \
  --data @../contract/examples/trade-plans.json          # 204
curl -o /tmp/trade-plans.png http://localhost:8787/screen/trade-plans.png
```

A missing or wrong secret gets `401`. A producer can clear its source with `DELETE /ingest/<source>` and the same secret. The data contract, clearing a source and every response code are in [contract/README.md](contract/README.md).

## Screens

| Screen | Route | Source | Stale after (market hours) |
|---|---|---|---|
| Home: one tile per screen below, each with its own data time and STALE reason | `/screen/home.png` | all of them | each tile follows its own screen |
| Open trade plans: entry, stop, target, distance to stop, max loss | `/screen/trade-plans.png` | `trade-plans` | 20 min |
| Pre-market and end-of-day summary | `/screen/market-summary.png` | `market-summary` | pre-market 7 h, end-of-day 30 min |
| Daily check: memory and setup report, items waiting on the owner | `/screen/daily-check.png` | `daily-check` | weekday schedule, not market hours (below) |

The daily check is not a market screen, so its age is judged by the wall clock. The routine that produces it runs on weekdays at 07:58 Central and pushes when it finishes, after writing the same report to the owner's notes. The screen shows STALE once 09:00 Central passes on a weekday with no push from that day ("Missed the run due Tue 9:00 AM CST"). Friday's report stays fresh over the weekend until Monday 09:00. A run that fails still pushes, with status `failed` and the reason, so the screen shows **RUN FAILED** instead of passing off the last good report as today's.

Every screen prints its data time and the render time. A black **STALE** banner means a data problem and lists each reason: no data yet, an unreadable or future data time, or data older than the screen allows. Age is market-hours age: only the time the regular session (Mon to Fri, 09:30 to 16:00 New York, daylight saving aware) was open between the data time and now counts. Trade-plan data from Friday 15:55 is fresh all weekend and goes stale at 09:46 on Monday. A summary's limit depends on its `session`: a pre-market summary gets one full session plus 30 minutes, so it stays fresh through its own session; an end-of-day summary gets 30 minutes, so it stays fresh overnight and shows STALE at 10:00 New York time if no pre-market summary has replaced it. Because market-hours age stops while the market is closed, a missing summary cannot be flagged before the open or in the evening. The banner shows the market-hours age next to the limit; the wall-clock age is on the data line.

A closed market is not a data problem. Trade plans show a separate outlined **MARKET CLOSED** notice beside the title. The summary screen leaves it out, because its pre-market or end-of-day label already says so. "Closed" uses the New York clock (Mon to Fri, 09:30 to 16:00) plus the producer's `market_status`. The age check uses the clock only, so a producer that stops pushing still goes stale. There is no holiday calendar: on a holiday or after a half-day close, the clock treats the market as open, so trade plans show STALE once their data passes the limit.

Screens never clip silently. Each body has a fixed height; trade plans show as many plans as fit (4, or 3 under the STALE banner) and the summary shows the points that fit, each followed by a `+ N more not shown` line. The summary's watch and plan-count footer always stays on screen. `npm run preview` also writes `-max` and `-max-stale` variants from the largest payloads the contract allows (`worker/test/fixtures/`).

Rendering: [Satori](https://github.com/vercel/satori) (through `@cf-wasm/satori`, which loads its WebAssembly the way Workers require) lays out the screen and emits SVG, [resvg](https://github.com/thx/resvg-js) rasterises it, and the Worker converts the pixels to an 8-bit grayscale PNG at 1072 x 1448. The screen size is one value, `SCREEN_SIZE` in `worker/src/config.ts`. The font is Atkinson Hyperlegible (SIL OFL), chosen for legibility at a distance.

## Home, tap navigation and the web app

**Home** (`/screen/home.png`) shows a tile per screen: its state at a glance (open plans and the one closest to its stop, the summary's session and headline, the daily check's status and first decision), its data time, and its STALE reason. A tile and its full screen are built from the same loaded payload, so they always agree about freshness. A stop hit or a failed run shows inverted.

**Tap map.** Every screen response carries an `x-nav` header listing its tap areas in screen pixels, one `target:x,y,width,height` per area, separated by `;`:

```
x-nav: trade-plans:48,228,976,360;market-summary:48,608,976,360;daily-check:48,988,976,360
```

On Home each tile opens its screen; on a full screen the header (title and data line) goes back to Home. The Worker derives the areas from the same constants that lay out the screen, so the picture and the map can't drift. Targets are plain screen names: a tap only ever fetches another screen, never triggers an action. `npm run sim` uses the header too: click the simulated screen to tap it, and tick **Outline tap areas** to see them.

**Web app** (`/app`): the same tiles and screens for a phone or laptop, behind Cloudflare Access like the screens.

| Route | Shows |
|---|---|
| `/app` | Home tiles as HTML, each a link to its screen |
| `/app/<screen>` | The screen as the Kindle shows it, with its data time and STALE reason as text |
| `/app/<screen>.png` | The same PNG as `/screen/<screen>.png` |

It is read-only: GET and HEAD only, no scripts, no forms, a strict Content-Security-Policy, and every string a producer sent is escaped. Pages reload on the same schedule as the Kindle (`x-refresh-seconds`). Locally, `npm run dev` serves it at `http://localhost:8787/app`.

### Owner: Access for the web app

The current Access application only lets the Kindle's service token through, so a browser gets a 403 until you add a sign-in for yourself. In Zero Trust:

1. Open the dashboard's Access application (the one with path `screen/*`) and add a public hostname: your domain with path `app`. That covers `/app` and everything under it. Keep the `screen/*` hostname; replacing it locks the Kindle out.
2. Add a policy to the same application: action **Allow**, include **Emails** = your own email. Keep the existing **Service Auth** policy for the Kindle, and check that the new policy shows as attached to the application, not only saved under Policies.
3. If the zone has a WAF custom rule that blocks unknown paths on this hostname (for example one that allows only `/screen/` and `/ingest/`), add two exceptions to it: `/app` together with `/app/` and everything under it, and `/cdn-cgi/access/`, which is where Access finishes the sign-in. Without them a browser gets Cloudflare's block page instead of the sign-in, or a block page right after signing in.
4. Check: open `https://<your-domain>/app` in a private window. You get the Access sign-in, then the tiles. `curl -i https://<your-domain>/app` without a token still returns a redirect or 403. `curl -i https://<your-domain>/cdn-cgi/access/authorized` returns an Access error (400), not the WAF block page (403). An unknown path such as `/nope` still returns 403. With the Kindle's `CF-Access-Client-*` headers, `/screen/home.png` still returns a PNG.

Which sign-in methods you see depends on the account. Newer Zero Trust accounts use **Cloudflare** (your Cloudflare account) as the only login method, so One-time PIN isn't offered unless you add it under Integrations, Identity providers. With the Cloudflare login, the first sign-in from a fresh browser can end on the Cloudflare dashboard instead of the app; open `/app` again in the same window and it goes straight through.

If you'd rather keep the browser in its own Access application (path `app`, the Allow policy), its AUD tag differs from the Kindle's. Set both on the Worker, comma-separated: `npx wrangler secret put ACCESS_AUD` with `<kindle-aud>,<web-aud>`. The Worker accepts a token for either.

## Deploying

The committed `worker/wrangler.jsonc` holds nothing that belongs to one Cloudflare account: no domain, no KV namespace id, no Access team domain or AUD. You supply those when you deploy. These steps change your Cloudflare account, so run them yourself.

The Worker needs the **Workers Paid plan**. Each screen render is CPU-bound layout and rasterising: measured locally under `wrangler dev` at about 200 ms per trade-plans render and 330 ms per summary render with the largest payloads (about 100 ms with the examples). That is far over the Free plan's 10 ms CPU limit and well inside the Paid plan's default 30 s. `npx wrangler deploy --dry-run` (local build, no account change) measures the bundle at about 3.4 MiB, 1.2 MiB gzipped, inside the Paid plan's 10 MB limit. With the Kindle fetching every 5 minutes while the market is open and every 30 minutes while it is closed, that is about 2,900 renders a month.

1. **Access first.** In Zero Trust, create a service token for the Kindle, then a self-hosted Access application for `<your-domain>` (for example `dashboard.example.com`) with path `screen/*` and one policy: action **Service Auth**, include that service token. Leave `/ingest` outside the application; the producer secrets protect it. Note your team domain (`https://<team>.cloudflareaccess.com`) and the application's **Application Audience (AUD) Tag**. They are not sensitive, but they are account-specific, so the Worker reads them as the secrets `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD`. It verifies Access's signed JWT on every `/screen/*` request and answers 403 when these are empty or the JWT is missing or invalid, so a misconfigured Access application blocks the screens instead of exposing them.
2. **Secrets in a password manager.** Keep the service token (`CF_CLIENT_ID`, `CF_CLIENT_SECRET`), one random ingest secret per producer (`INGEST_SECRET_TRADING`, `INGEST_SECRET_SUMMARY`, `INGEST_SECRET_DAILY_CHECK`), and the two Access values (`ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`) together, for example in a 1Password Environment.
3. **Your domain and KV namespace.** Add a route to `worker/wrangler.jsonc`, next to the existing comment:
   ```jsonc
   "routes": [{ "pattern": "dashboard.example.com", "custom_domain": true }],
   ```
   The `kv_namespaces` entry has no `id`, so the first `wrangler deploy` provisions a namespace and writes its id back into the file (Wrangler's automatic provisioning). Commit that id in your fork, or create the namespace yourself (`npx wrangler kv namespace create DASHBOARD_KV`) and put the id in the entry. `workers_dev` and `preview_urls` stay `false`, so the screens have no URL that skips Access.

   To keep your domain and ids out of git (for example in a public fork), copy the file to `worker/wrangler.local.jsonc` instead (gitignored), add the route and the KV `id` there, and deploy with `npm run deploy` (from `worker/`) instead of `npx wrangler deploy`. It runs `wrangler deploy --config wrangler.local.jsonc`, passes extra arguments through, and refuses to run when the local config is missing. Do not run plain `npx wrangler deploy` when you use a local config: the committed file has no KV id, so Wrangler would provision a new, empty namespace. Re-copy the file when `wrangler.jsonc` changes.
4. **First deploy.** Wrangler will not deploy a Worker whose `secrets.required` are unset, and `wrangler secret put` needs the Worker to exist, so the first deploy passes the secrets in a temporary file that is deleted afterwards (with a local config, replace the final `npx wrangler deploy` with `npm run deploy`):
   ```sh
   cd worker && op-sa run --environment <environment-id> -- sh -c 'f=$(mktemp) && trap "rm -f \"$f\"" EXIT && printf "INGEST_SECRET_TRADING=%s\nINGEST_SECRET_SUMMARY=%s\nINGEST_SECRET_DAILY_CHECK=%s\nACCESS_TEAM_DOMAIN=%s\nACCESS_AUD=%s\n" "$INGEST_SECRET_TRADING" "$INGEST_SECRET_SUMMARY" "$INGEST_SECRET_DAILY_CHECK" "$ACCESS_TEAM_DOMAIN" "$ACCESS_AUD" > "$f" && npx wrangler deploy --secrets-file "$f"'
   ```
   Without 1Password, write the five `NAME=value` lines to a temporary file yourself and pass it to `npx wrangler deploy --secrets-file`. Later deploys are plain `npx wrangler deploy` (`npm run deploy` with a local config); the secrets stay on the Worker. When a new producer secret is added to `secrets.required` (such as `INGEST_SECRET_DAILY_CHECK`), set it on the existing Worker with `npx wrangler secret put <NAME>` before the next deploy; Wrangler refuses to deploy while a required secret is unset.
5. **Check Access before any producer pushes real data:** `curl -i https://<your-domain>/screen/trade-plans.png` without the token must return a redirect or 403, not a PNG. With the two `CF-Access-Client-*` headers it must return the PNG.
6. Put the service token's Client ID and Secret in `/var/local/dashboard/dashboard.conf` on the device, never on its USB drive (see [kindle/README.md](kindle/README.md)).

`wrangler types` (`npm run types`) generates `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` as plain `string` because they are declared in `secrets.required`.

### Owner: moving the existing deployment to this layout

The first deployment kept the domain, KV id and Access values in `wrangler.jsonc`. After this change they live in a gitignored `worker/wrangler.local.jsonc` and in Worker secrets. Do these in order, from the repository root, before the next deploy:

1. **Put the two Access values in the 1Password Environment** as `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD`. The current values are the ones in `git show 6eaf289:worker/wrangler.jsonc` (and in Zero Trust, under the Access application).
2. **Create the local config** with the route and the existing KV namespace id taken from that same old file:
   ```sh
   cd worker && cp wrangler.jsonc wrangler.local.jsonc
   ```
   In `wrangler.local.jsonc`, add `"routes": [{ "pattern": "<current domain>", "custom_domain": true }],` and change the KV entry to `{ "binding": "DASHBOARD_KV", "id": "<current KV namespace id>" }` (both from the old file). Do not deploy with the committed `wrangler.jsonc`: with no `id`, Wrangler provisions a new, empty namespace, and the docs do not say it reuses the one already bound.
3. **Dry run (no account change):** `npm run deploy -- --dry-run` (from `worker/`). The bindings table must show `DASHBOARD_KV` with the old namespace id.
4. **Deploy and set both secrets in one step**, using the step 4 command above with its `npx wrangler deploy` replaced by `npm run deploy`, so it ends `npm run deploy -- --secrets-file "$f"`. The old `ACCESS_*` plain-text variables are not in the new config, so this deploy removes them and adds the secrets of the same names in the same version. Only the two Access secrets are new; the ingest secrets stay on the Worker.
5. **Check:** the route still lists the domain (Workers & Pages, the Worker, Settings, Domains & Routes); the unauthenticated `curl -i https://<current domain>/screen/trade-plans.png` returns a redirect or 403; with the `CF-Access-Client-*` headers it returns a PNG; and `x-data-as-of` on a screen still shows data pushed before the deploy (the KV namespace is unchanged).
6. If step 4 fails with a name collision between a variable and a secret, delete the two variables in the dashboard (Settings, Variables and Secrets) and run step 4 again. In the gap `/screen/*` answers 403 (the Worker fails closed) and the Kindle keeps its last image.

## Planned screens

| Screen | Source |
|---|---|
| Watchlist with quote times and a stale banner | Trading producer |
| Pending trade approvals reminder | Trading producer |
| Strategy scoreboard | Backtest results |

Later: dev status board, weather and calendar, focus timer.

## Repository layout

```
worker/     Cloudflare Worker: ingest API, KV storage, rendering, screen routes, tests
contract/   JSON Schema per source, plus made-up example payloads
kindle/     Shell script for the Kindle (fetch, display, sleep); parts tested on the device
```

## Device

Tested target: Kindle 11th generation (2022, KT5). Jailbreak guides: [kindlemodding.org](https://kindlemodding.org/).

## License

[MIT](LICENSE)
