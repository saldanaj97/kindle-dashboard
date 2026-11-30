---
name: screen-before-after
description: Before/after screenshots for a PR in this repo that changes how a Kindle screen renders, or the screen simulator page. Use instead of the general ui-before-after skill when opening or updating such a PR here. The screens are PNGs from the Worker, not browser pages, so the captures come from `npm run preview`.
---

# Screen before/after

Show reviewers what a PR changes on the Kindle: the same screens rendered from the base branch and from the PR head, side by side in the PR body. The captures belong to one head SHA, so a later commit that changes rendering makes them stale.

**CI does this for you.** `.github/workflows/screen-captures.yml` runs on every non-draft PR from this repo that touches the files in step 1. It renders both sides, pushes the images, and keeps the PR body's `## Visual changes` section current on each push. So:

- When opening the PR, write `Screenshots skipped: captured by CI after this PR opens` under `## Honest gaps`. CI removes that line when it adds the section.
- Check that the "Screen captures" check passed, then look at the pairs (step 3).
- Follow the manual steps below only when CI can't run: a fork PR, a draft you want captured, or a failed run.

If you change the file list in step 1, change the workflow's `paths` to match.

## 1. Decide it applies

Get the changed files with `git diff --name-only $(git merge-base HEAD origin/main)...HEAD`. Use the first row that matches:

| Changed | Captures |
|---|---|
| `worker/src/screens/<name>.ts` | that screen |
| `worker/src/screens/frame.ts`, `worker/src/screens/index.ts`, `worker/src/render.ts`, `worker/src/png.ts`, `worker/src/freshness.ts`, `SCREEN_SIZE` or `SCREENS` in `worker/src/config.ts` | every screen |
| `@cf-wasm/satori`, `@resvg/resvg-wasm` or `@fontsource/*` versions in `worker/package.json` | every screen |
| `worker/sim/index.html` | the simulator page (step 4) |

Changes to tests, the contract, the ingest routes and `kindle/` don't count. Neither does a payload change that renders the same way.

## 2. Render both sides

`npm run preview` (run from `worker/`) starts a local `wrangler dev`, pushes the made-up payloads, and writes five PNGs per screen to `out/` at the repo root:

- `<screen>.png`: fresh
- `<screen>-stale.png`: 8 days old
- `<screen>-empty.png`: no data yet
- `<screen>-max.png`: largest allowed payload
- `<screen>-max-stale.png`: largest allowed payload, 8 days old

Capture all five for each affected screen.

1. **After:** on the PR branch, run `npm run preview`.
2. **Before:** add a worktree of the base outside this repo with `git worktree add <path> origin/main`, then:
   - run `npm ci` in its `worker/`;
   - copy `worker/.dev.vars` into it (local-only secrets; never commit it);
   - run `npm run preview` there.
3. Copy both sets into one scratch folder, named `<screen>[-variant]--before.png` and `--after.png`, for example `trade-plans-stale--before.png`.

Each PNG prints the render time, so that line always differs between the two sides. Every other difference should be one the diff explains.

## 3. Look at every pair

A pair is done when:

- it shows the change;
- nothing else moved;
- the image is 1072×1448.

Re-render a pair that doesn't meet that.

**Never capture the live Worker**, including the simulator's "live" mode. It shows the owner's real data, and this repo is public (standing rule 1).

## 4. The simulator page

Run `npm run sim`, then:

```sh
npx playwright screenshot --channel chrome --viewport-size "1500,1000" \
  --wait-for-timeout 4000 http://127.0.0.1:8790/ <scratch>/simulator--after.png
```

Use `--wait-for-timeout`, not a load event: the page holds an event stream open, so it never finishes loading. For the same reason, Chrome's own `--headless --screenshot` hangs here. For a changed page, capture the base the same way from its worktree. Keep it on local data.

## 5. Publish

The images go in the `pr-<n>/` folder of the `pr-assets` branch. Nothing deletes them, so merged PRs keep their images. They are public like the repo.

```sh
git fetch origin pr-assets
git worktree add --detach <tmp> origin/pr-assets
mkdir -p "<tmp>/pr-<n>" && cp <scratch>/*.png "<tmp>/pr-<n>/"
git -C <tmp> add "pr-<n>"
git -C <tmp> commit -m "chore: screenshots for #<n>"
git -C <tmp> push origin "HEAD:refs/heads/pr-assets"
sha=$(git -C <tmp> rev-parse HEAD)
git worktree remove <tmp>
```

In zsh, write `${sha}` with braces whenever text follows it: `$sha:r…` is read as a modifier.

Link each image by commit, not by branch, so later pushes don't change it: `https://raw.githubusercontent.com/<owner>/<repo>/${sha}/pr-<n>/<file>`.

## 6. PR body

```md
## Visual changes
<sub>Before: `main` @ <base-sha> · After: <head-sha> · rendered locally with `npm run preview`</sub>

| Capture | Before | After |
|---|---|---|
| trade-plans-stale | ![](…before.png) | ![](…after.png) |
```

For a new screen or page there is no before: show one screenshot of it. When opening a new PR, create it first, then push the images and add the section, since the folder needs the PR number.

If a capture isn't possible (the base won't build, for example), write `Screenshots skipped: <reason>` under `## Honest gaps` instead.

## 7. Clean up

- Stop the servers you started.
- Remove the base worktree with `git worktree remove <path>`.
- Leave the scratch PNGs until the PR body shows them.
