import { MAX_INGEST_BYTES, PRODUCERS, REFRESH, SOURCES, isScreenName, isSourceName } from "./config";
import { refreshSeconds } from "./freshness";
import { bearerToken, secretMatches } from "./auth";
import { readBodyLimited } from "./body";
import { deleteLatest, putLatest } from "./store";
import { validatePayload } from "./validate";
import { loadScreen, loadTiles, renderHomeScreen, renderScreen } from "./screens";
import { checkAccess } from "./access";
import { HOME, formatNav } from "./nav";
import { HTML_HEADERS, homePage, screenPage } from "./web";

// Routes:
//   POST /ingest/<source>      producers push data; per-producer secret
//   DELETE /ingest/<source>    a producer clears its own source; same per-producer secret
//   GET  /screen/<name>.png    the Kindle fetches screens; behind Cloudflare Access
//   GET  /app[/<name>[.png]]   the web app: same tiles and screens for a browser; behind Access
// Nothing the Kindle can reach triggers an action (standing rule 2).

const json = (status: number, body: unknown, headers: HeadersInit = {}) =>
  Response.json(body, { status, headers: { "cache-control": "no-store", ...headers } });

async function handleIngest(request: Request, env: Env, source: string): Promise<Response> {
  if (request.method !== "POST" && request.method !== "DELETE") {
    return json(405, { error: "method not allowed" }, { allow: "POST, DELETE" });
  }
  if (!isSourceName(source)) return json(404, { error: "unknown source" });

  // Authenticate before anything else is done with the request: no body, content type or KV access first.
  const secretName = PRODUCERS[SOURCES[source].producer];
  if (!(await secretMatches(bearerToken(request), env[secretName]))) {
    return json(401, { error: "unauthorized" }, { "www-authenticate": "Bearer" });
  }

  // DELETE clears the stored payload. It never reads the body or looks at content headers.
  if (request.method === "DELETE") {
    await deleteLatest(env.DASHBOARD_KV, source);
    return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  }

  const contentType = request.headers.get("content-type") ?? "";
  if (!/^application\/json\s*(;|$)/i.test(contentType)) return json(415, { error: "content-type must be application/json" });

  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_INGEST_BYTES) return json(413, { error: "payload too large" });
  // Content-Length can be absent (chunked) or wrong, so count while reading.
  const bytes = await readBodyLimited(request, MAX_INGEST_BYTES);
  if (!bytes) return json(413, { error: "payload too large" });

  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return json(400, { error: "body is not valid JSON" });
  }

  const result = validatePayload(source, payload);
  if (!result.valid) return json(422, { error: "payload does not match the contract", details: result.errors });

  await putLatest(env.DASHBOARD_KV, source, payload, new Date());
  return new Response(null, { status: 204 });
}

/** GET/HEAD only, and Access's JWT verified before anything else. Null when the request may go on. */
async function guard(request: Request, env: Env, what: string): Promise<Response | null> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return json(405, { error: "method not allowed" }, { allow: "GET, HEAD" });
  }
  // Verify Access's JWT before anything else, so even unknown names can't be
  // probed without it.
  const access = await checkAccess(request, env);
  if (!access.ok) {
    // Generic body: callers learn nothing about the Worker's config. The reason goes to logs.
    console.warn(`${what}: 403 (${access.reason})`);
    return json(403, { error: "forbidden" });
  }
  return null;
}

/** A rendered screen PNG with the headers the Kindle reads. */
async function screenResponse(request: Request, env: Env, name: string): Promise<Response> {
  const now = new Date();
  const headers: Record<string, string> = {
    "content-type": "image/png",
    "cache-control": "no-store",
    // When the Kindle should fetch again: fast while the market is open, slow while closed.
    "x-refresh-seconds": String(refreshSeconds(now, REFRESH)),
  };
  let png: Uint8Array;
  if (name === HOME) {
    const home = await renderHomeScreen(env, now);
    png = home.png;
    headers["x-data-stale"] = home.stale ? "1" : "0";
    headers["x-nav"] = formatNav(home.nav);
  } else if (isScreenName(name)) {
    const screen = await renderScreen(name, env, now);
    png = screen.png;
    headers["x-data-stale"] = screen.freshness.stale ? "1" : "0";
    headers["x-market-open"] = screen.freshness.marketClosed ? "0" : "1";
    headers["x-nav"] = formatNav(screen.nav);
    if (screen.asOf) headers["x-data-as-of"] = screen.asOf;
  } else {
    return json(404, { error: "unknown screen" });
  }
  return new Response(request.method === "HEAD" ? null : png, { headers });
}

async function handleScreen(request: Request, env: Env, name: string): Promise<Response> {
  return (await guard(request, env, "screen")) ?? screenResponse(request, env, name);
}

/** The web app: Home tiles at /app, a screen at /app/<name>, its PNG at /app/<name>.png. */
async function handleApp(request: Request, env: Env, rest: string): Promise<Response> {
  const denied = await guard(request, env, "app");
  if (denied) return denied;
  const now = new Date();
  const refresh = refreshSeconds(now, REFRESH);
  const html = (body: string) => new Response(request.method === "HEAD" ? null : body, { headers: HTML_HEADERS });

  if (rest === "" || rest === "/") return html(homePage(await loadTiles(env, now), now, env.DISPLAY_TZ, refresh));
  const png = rest.match(/^\/([a-z0-9-]+)\.png$/);
  if (png) return screenResponse(request, env, png[1]!);
  const page = rest.match(/^\/([a-z0-9-]+)$/);
  if (page && isScreenName(page[1]!)) {
    const { asOf, freshness } = await loadScreen(page[1], env, now);
    return html(screenPage({ name: page[1], asOf, freshness, now, timeZone: env.DISPLAY_TZ, refreshSeconds: refresh }));
  }
  return json(404, { error: "not found" });
}

export default {
  async fetch(request, env): Promise<Response> {
    const { pathname } = new URL(request.url);
    const ingest = pathname.match(/^\/ingest\/([a-z0-9-]+)$/);
    if (ingest) return handleIngest(request, env, ingest[1]!);
    const screen = pathname.match(/^\/screen\/([a-z0-9-]+)\.png$/);
    if (screen) return handleScreen(request, env, screen[1]!);
    const app = pathname.match(/^\/app(\/.*)?$/);
    if (app) return handleApp(request, env, app[1] ?? "");
    return json(404, { error: "not found" });
  },
} satisfies ExportedHandler<Env>;
