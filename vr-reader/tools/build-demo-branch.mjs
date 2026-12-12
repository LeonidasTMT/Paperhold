// Publish the static public demo to the `gh-pages` branch of this repo.
//
//   node tools/build-demo-branch.mjs
//
// The branch holds ONLY what a visitor needs: the reader app + the
// public-domain demo comic (demo/manifest.json + demo/pages/*.svg).
// GitHub Pages then serves it over https, which is what WebXR requires.
//
// Re-running overwrites the branch (force push), so it doubles as the
// deploy command whenever the reader or the comic changes.
import { execSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const reader = join(dirname(fileURLToPath(import.meta.url)), "..");
const repo = join(reader, "..");
const BRANCH = process.env.DEMO_BRANCH || "gh-pages";

const tmp = mkdtempSync(join(tmpdir(), "vr-ghpages-"));
const work = join(tmp, "w");
try {
  // fresh shallow clone of whatever branch is checked out right now, then
  // detach into an orphan (branch renames can't break this script)
  const srcBranch = execSync("git rev-parse --abbrev-ref HEAD", { cwd: repo })
    .toString()
    .trim();
  execSync(`git clone --quiet --depth 1 --branch ${srcBranch} "${repo}" "${work}"`, {
    stdio: "inherit",
  });
  execSync("git checkout --quiet --orphan demo", { cwd: work });
  for (const f of readdirSync(work)) {
    if (f !== ".git") rmSync(join(work, f), { recursive: true, force: true });
  }
  for (const item of ["index.html", "js", "vendor", "demo", "demo-qr.png"]) {
    cpSync(join(reader, item), join(work, item), { recursive: true });
  }
  execSync("git add -A", { cwd: work });
  execSync(
    'git -c user.name="vr-reader" -c user.email="vr-reader@local" commit --quiet -m "public demo: reader + public-domain comic"',
    { cwd: work },
  );
  // the temp clone's origin is this LOCAL repo; push to the real remote.
  // CI passes DEMO_REMOTE (token-authenticated) since the checkout's
  // extraheader auth doesn't follow the temp clone.
  const remote =
    process.env.DEMO_REMOTE ||
    execSync("git remote get-url origin", { cwd: repo }).toString().trim();
  execSync(`git push --quiet --force "${remote}" HEAD:${BRANCH}`, { cwd: work, stdio: "inherit" });
  console.log(`pushed ${BRANCH} - Pages will serve it at https://<user>.github.io/<repo>/`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}