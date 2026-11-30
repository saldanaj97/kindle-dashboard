// Deploys with the gitignored wrangler.local.jsonc and refuses without it.
// The committed wrangler.jsonc has no KV namespace id, so a plain
// `wrangler deploy` would provision a new, empty namespace. Extra arguments
// pass through: `npm run deploy -- --dry-run`.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const workerDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const config = "wrangler.local.jsonc";

if (!existsSync(join(workerDir, config))) {
  console.error(
    `worker/${config} not found. Create it first (README, Deploying): a copy of wrangler.jsonc\n` +
      "with your route and KV namespace id. Not deploying: the committed wrangler.jsonc has no\n" +
      "KV id, so Wrangler would provision a new, empty namespace.",
  );
  process.exit(1);
}

const result = spawnSync(
  "npx",
  ["wrangler", "deploy", "--config", config, ...process.argv.slice(2)],
  { cwd: workerDir, stdio: "inherit" },
);
if (result.error) {
  console.error(`Could not start wrangler: ${result.error.message}`);
  process.exit(1);
}
process.exit(result.status ?? 1);
