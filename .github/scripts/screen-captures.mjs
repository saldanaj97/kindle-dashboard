#!/usr/bin/env node
// Publishes before/after screen captures for a PR. Run by
// .github/workflows/screen-captures.yml after both sides are rendered.
//
//   node screen-captures.mjs <before-dir> <after-dir>
//
// Pairs the PNGs by name, commits them to pr-<n>/ on the orphan pr-assets
// branch, and replaces the "Visual changes" section of the PR body (between
// the markers below) with a before/after table linked by commit SHA.
//
// Env: PR (number), REPO (owner/name), BASE_REF, BASE_SHA, HEAD_SHA, GH_TOKEN.

import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [beforeDir, afterDir] = process.argv.slice(2);
const { PR, REPO, BASE_REF, BASE_SHA, HEAD_SHA } = process.env;
if (!beforeDir || !afterDir || !/^\d+$/.test(PR ?? "") || !REPO || !HEAD_SHA) {
  console.error("usage: PR=<n> REPO=<owner/name> HEAD_SHA=<sha> node screen-captures.mjs <before-dir> <after-dir>");
  process.exit(2);
}

const START = "<!-- screen-captures:start -->";
const END = "<!-- screen-captures:end -->";
const BRANCH = "pr-assets";

const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], ...opts }).trim();
const pngs = (dir) => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".png")).sort() : []);

// --- Pair captures by name. A capture only on the head side is new. ---
const before = new Set(pngs(beforeDir));
const after = pngs(afterDir);
if (after.length === 0) {
  console.error(`no captures in ${afterDir}`);
  process.exit(1);
}
const rows = after.map((name) => ({ name: name.replace(/\.png$/, ""), before: before.has(name) }));

// --- Commit the images to pr-assets/pr-<n>/ (the branch is orphan, shared by all PRs). ---
const work = mkdtempSync(join(tmpdir(), "pr-assets-"));
const hasBranch = run("git", ["ls-remote", "--heads", "origin", BRANCH]) !== "";
if (hasBranch) {
  run("git", ["fetch", "--no-tags", "--depth=1", "origin", BRANCH]);
  run("git", ["worktree", "add", "--detach", work, "FETCH_HEAD"]);
} else {
  run("git", ["worktree", "add", "--detach", work]);
  run("git", ["checkout", "--orphan", BRANCH], { cwd: work });
  run("git", ["rm", "-rf", "--quiet", "."], { cwd: work });
}
const folder = `pr-${PR}`;
const short = HEAD_SHA.slice(0, 7);
mkdirSync(join(work, folder), { recursive: true });
for (const { name, before: hasBefore } of rows) {
  if (hasBefore) copyFileSync(join(beforeDir, `${name}.png`), join(work, folder, `${name}--before.png`));
  copyFileSync(join(afterDir, `${name}.png`), join(work, folder, `${name}--after.png`));
}
run("git", ["add", folder], { cwd: work });
const git = ["-c", "user.name=github-actions[bot]", "-c", "user.email=41898282+github-actions[bot]@users.noreply.github.com"];
const changed = run("git", ["status", "--porcelain"], { cwd: work }) !== "";
if (changed) {
  run("git", [...git, "commit", "--quiet", "-m", `chore: screen captures for #${PR} at ${short}`], { cwd: work });
  run("git", ["push", "--quiet", "origin", `HEAD:refs/heads/${BRANCH}`], { cwd: work });
}
const assetSha = run("git", ["rev-parse", "HEAD"], { cwd: work });
run("git", ["worktree", "remove", "--force", work]);

// --- Replace the section in the PR body. ---
const url = (file) => `https://raw.githubusercontent.com/${REPO}/${assetSha}/${folder}/${file}`;
const img = (file, alt) => `<img src="${url(file)}" alt="${alt}" width="300">`;
const lines = [
  START,
  "## Visual changes",
  "",
  `<sub>Before: \`${BASE_REF}\` @ ${BASE_SHA?.slice(0, 7)} · After: ${short} · rendered in CI with \`npm run preview\` from made-up data. The render time printed on each screen always differs.</sub>`,
  "",
  "| Capture | Before | After |",
  "|---|---|---|",
  ...rows.map(({ name, before: hasBefore }) =>
    `| \`${name}\` | ${hasBefore ? img(`${name}--before.png`, `${name} before`) : "new"} | ${img(`${name}--after.png`, `${name} after`)} |`),
  END,
];
const section = lines.join("\n");

// Drop the placeholder skip line the author left for CI, and a heading the
// removal left with nothing under it (usually "## Honest gaps").
const tidy = (text) => text
  .replace(/^.*Screenshots skipped:.*CI.*(\n|$)/gim, "")
  .replace(/^##[^\n]*\n\s*(?=^##\s|<!-- screen-captures:start -->|$(?![\s\S]))/gm, "")
  .trimEnd();

const body = run("gh", ["pr", "view", PR, "--repo", REPO, "--json", "body", "-q", ".body"]);
const start = body.indexOf(START);
const end = body.indexOf(END);
let next;
if (start !== -1 && end > start) {
  const after = body.slice(end + END.length).trim();
  next = `${tidy(body.slice(0, start))}\n\n${section}\n${after ? `\n${tidy(after)}\n` : ""}`;
} else {
  next = `${tidy(body)}\n\n${section}\n`;
}
if (next !== body) {
  const file = join(tmpdir(), `pr-${PR}-body.md`);
  writeFileSync(file, next);
  run("gh", ["pr", "edit", PR, "--repo", REPO, "--body-file", file]);
}
console.log(`published ${rows.length} capture(s) for #${PR} at ${assetSha.slice(0, 7)}`);
