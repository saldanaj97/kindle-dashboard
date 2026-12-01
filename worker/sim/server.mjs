#!/usr/bin/env node
// Screen simulator: shows the dashboard screens the way the Kindle will, from
// the local Worker (hot reloaded) or the deployed one.
//
//   npm run sim                                   local Worker only
//   SIM_LIVE_URL=https://<your-domain> op-sa run --environment <id> -- npm run sim
//                                                 also the live Worker
//
// Starts `wrangler dev` (local only, no Cloudflare account), serves the page
// at http://127.0.0.1:8790, and makes the Kindle's own request,
// GET <base>/screen/<name>.png, on the page's behalf. For the live Worker it
// adds the Access service token headers from CF_CLIENT_ID / CF_CLIENT_SECRET
// (the names in the project's 1Password environment), so the token never
// reaches the browser. Pushing data goes to the local Worker only; the live
// Worker is read-only here. Binds to 127.0.0.1 only.

import { spawn } from "node:child_process";
import { watch } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const workerDir = resolve(here, "..");
const repoDir = resolve(workerDir, "..");
const PORT = Number(process.env.SIM_PORT ?? 8790);
// No default: live mode needs the deployment's own URL.
const LIVE_BASE = (process.env.SIM_LIVE_URL ?? "").replace(/\/$/, "");

// Same list as scripts/preview.mjs: screen -> source -> the local ingest secret.
// Home has no source of its own: it shows a tile per screen.
const SCREENS = [
  { screen: "home", source: null, secretVar: null },
  { screen: "trade-plans", source: "trade-plans", secretVar: "INGEST_SECRET_TRADING" },
  { screen: "market-summary", source: "market-summary", secretVar: "INGEST_SECRET_SUMMARY" },
  { screen: "daily-check", source: "daily-check", secretVar: "INGEST_SECRET_DAILY_CHECK" },
];
const SCREEN_SIZE = { width: 1072, height: 1448 };

const live = LIVE_BASE && process.env.CF_CLIENT_ID && process.env.CF_CLIENT_SECRET
  ? { id: process.env.CF_CLIENT_ID, secret: process.env.CF_CLIENT_SECRET }
  : null;

async function readDevVars() {
  let text;
  try {
    text = await readFile(join(workerDir, ".dev.vars"), "utf8");
  } catch {
    throw new Error("worker/.dev.vars is missing. Run: cp worker/.dev.vars.example worker/.dev.vars");
  }
  const vars = {};
  for (const line of text.split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"]*)"?\s*$/);
    if (m) vars[m[1]] = m[2];
  }
  return vars;
}

function startDev() {
  // Its own persistence dir, so simulator data never mixes with `npm run dev`.
  const persist = join(repoDir, "out", ".wrangler-sim-state");
  const child = spawn(
    "npx",
    ["wrangler", "dev", "--port", "0", "--ip", "127.0.0.1", "--var", "ACCESS_DEV_BYPASS:1", "--persist-to", persist, "--show-interactive-dev-session=false"],
    { cwd: workerDir, stdio: ["ignore", "pipe", "pipe"], detached: true },
  );
  return new Promise((resolveReady, reject) => {
    let log = "";
    const timer = setTimeout(() => reject(new Error(`wrangler dev did not start:\n${log}`)), 60_000);
    const onData = (buf) => {
      const text = buf.toString();
      log += text;
      if (/Reloading|Updated and ready|Ready on/i.test(text)) broadcast("worker", text.trim().split("\n").pop());
      // wrangler rebuilt after a change under src/ (or a contract it imports):
      // open pages re-fetch the screen from the new build.
      if (/updated and ready/i.test(text)) broadcast("screens", "worker rebuilt");
      const m = log.match(/Ready on (http:\/\/[^\s]+)/);
      if (m && timer) {
        clearTimeout(timer);
        resolveReady({ child, url: m[1].replace(/\/$/, "") });
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("exit", (code) => {
      reject(new Error(`wrangler dev exited (${code}):\n${log}`));
      broadcast("worker", `wrangler dev exited (${code})`);
    });
  });
}

// --- Server-sent events: tell open pages to re-fetch or reload. ---
const clients = new Set();
function broadcast(event, data = "") {
  for (const res of clients) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

// The page itself reloads when index.html changes.
function watchPage() {
  let timer;
  watch(here, { recursive: false }, (_type, file) => {
    if (file !== "index.html") return;
    clearTimeout(timer);
    timer = setTimeout(() => broadcast("page", file), 100);
  });
}

// --- The Kindle's request, and the same checks dashboard.sh makes. ---
function inspectPng(bytes) {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const isPng = bytes.length > 33 && sig.every((b, i) => bytes[i] === b);
  if (!isPng) return { isPng: false };
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { isPng: true, width: v.getUint32(16), height: v.getUint32(20), depth: bytes[24], colorType: bytes[25] };
}

async function fetchScreen(target, screen, localUrl) {
  if (!SCREENS.some((s) => s.screen === screen)) return { error: `unknown screen ${screen}` };
  if (target === "live" && !live) return { error: "live needs SIM_LIVE_URL, CF_CLIENT_ID and CF_CLIENT_SECRET (see README, Simulator)" };
  const base = target === "live" ? LIVE_BASE : localUrl;
  const url = `${base}/screen/${screen}.png`;
  const headers = target === "live"
    ? { "CF-Access-Client-Id": live.id, "CF-Access-Client-Secret": live.secret }
    : {};
  const started = performance.now();
  let res;
  try {
    res = await fetch(url, { headers, redirect: "manual", signal: AbortSignal.timeout(60_000) });
  } catch (err) {
    return { target, url, error: `request failed: ${err.cause?.code ?? err.message}` };
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  const ms = Math.round(performance.now() - started);
  const png = inspectPng(bytes);
  const pick = ["content-type", "cache-control", "x-data-stale", "x-data-as-of", "x-refresh-seconds", "x-nav", "location"];
  const out = {
    target,
    url,
    status: res.status,
    ms,
    bytes: bytes.length,
    headers: Object.fromEntries(pick.filter((h) => res.headers.has(h)).map((h) => [h, res.headers.get(h)])),
    png,
    expected: SCREEN_SIZE,
  };
  if (png.isPng) out.image = `data:image/png;base64,${Buffer.from(bytes).toString("base64")}`;
  else out.body = new TextDecoder().decode(bytes.slice(0, 500));
  return out;
}

async function readJson(file) {
  return JSON.parse(await readFile(file, "utf8"));
}

function send(res, status, body, type = "application/json") {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  res.end(type === "application/json" ? JSON.stringify(body) : body);
}

async function readBody(req, limit = 256 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error("body too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const vars = await readDevVars();
await mkdir(join(repoDir, "out"), { recursive: true });
if (process.argv.includes("--fresh")) await rm(join(repoDir, "out", ".wrangler-sim-state"), { recursive: true, force: true });
console.log("starting wrangler dev…");
const { child, url: localUrl } = await startDev();
watchPage();

const server = createServer(async (req, res) => {
  const u = new URL(req.url, "http://127.0.0.1");
  // Same-origin page only: refuse requests another site's page might send.
  // A Host check stops DNS rebinding: another site's name pointed at 127.0.0.1.
  if (req.headers.host !== `127.0.0.1:${PORT}` && req.headers.host !== `localhost:${PORT}`) return send(res, 403, { error: "forbidden host" });
  const origin = req.headers.origin;
  if (origin && origin !== `http://127.0.0.1:${PORT}` && origin !== `http://localhost:${PORT}`) return send(res, 403, { error: "forbidden origin" });
  try {
    if (req.method === "GET" && (u.pathname === "/" || u.pathname === "/index.html")) {
      return send(res, 200, await readFile(join(here, "index.html"), "utf8"), "text/html; charset=utf-8");
    }
    if (req.method === "GET" && u.pathname === "/api/config") {
      return send(res, 200, { screens: SCREENS.map(({ screen, source }) => ({ screen, source })), size: SCREEN_SIZE, live: Boolean(live), liveBase: LIVE_BASE, localBase: localUrl });
    }
    if (req.method === "GET" && u.pathname === "/api/fetch") {
      return send(res, 200, await fetchScreen(u.searchParams.get("target") ?? "local", u.searchParams.get("screen") ?? "", localUrl));
    }
    const example = u.pathname.match(/^\/api\/example\/([a-z-]+)$/);
    if (req.method === "GET" && example) {
      const src = SCREENS.find((s) => s.source && s.source === example[1]);
      if (!src) return send(res, 404, { error: "unknown source" });
      const file = u.searchParams.get("variant") === "max"
        ? join(workerDir, "test", "fixtures", `${src.source}-max.json`)
        : join(repoDir, "contract", "examples", `${src.source}.json`);
      return send(res, 200, await readJson(file));
    }
    const ingest = u.pathname.match(/^\/api\/ingest\/([a-z-]+)$/);
    if (req.method === "POST" && ingest) {
      // Local Worker only: the simulator never writes to the deployed one.
      const src = SCREENS.find((s) => s.source && s.source === ingest[1]);
      if (!src) return send(res, 404, { error: "unknown source" });
      const body = await readBody(req);
      const r = await fetch(`${localUrl}/ingest/${src.source}`, {
        method: "POST",
        headers: { authorization: `Bearer ${vars[src.secretVar]}`, "content-type": "application/json" },
        body,
      });
      const text = await r.text();
      let parsed;
      try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
      return send(res, 200, { status: r.status, body: parsed });
    }
    if (req.method === "GET" && u.pathname === "/api/events") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
      res.write(": connected\n\n");
      clients.add(res);
      req.on("close", () => clients.delete(res));
      return;
    }
    send(res, 404, { error: "not found" });
  } catch (err) {
    send(res, 500, { error: err.message });
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`simulator: http://127.0.0.1:${PORT}  (local Worker ${localUrl}; live ${live ? LIVE_BASE : "off: set SIM_LIVE_URL, CF_CLIENT_ID and CF_CLIENT_SECRET to enable"})`);
});

function shutdown() {
  // npx starts wrangler, which starts workerd; signal the whole group.
  try { process.kill(-child.pid, "SIGINT"); } catch { child.kill("SIGINT"); }
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
