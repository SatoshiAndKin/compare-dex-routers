import { readFileSync } from "node:fs";
import process from "node:process";

const repository = "SatoshiAndKin/spandex";
const commitPattern = /^[a-f0-9]{40}$/;
const minimumAgeMs = 72 * 60 * 60 * 1000;

async function readGitHub(path, fetch) {
  const response = await fetch(`https://api.github.com/repos/${repository}/${path}`, {
    cache: "no-store",
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": "compare-dex-routers-spandex-updater",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    signal: globalThis.AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new Error(`Spandex GitHub lookup for ${path} failed with HTTP ${response.status}.`);
  }
  return response.json();
}

export async function selectSpandexUpdate(
  pinned,
  { fetch = globalThis.fetch, now = Date.now() } = {}
) {
  if (!commitPattern.test(pinned)) throw new Error("Expected a full Spandex Git commit pin.");
  const { ref, object } = await readGitHub("git/ref/heads/main", fetch);
  const head = object?.sha;
  if (
    ref !== "refs/heads/main" ||
    object?.type !== "commit" ||
    typeof head !== "string" ||
    !commitPattern.test(head)
  ) {
    throw new Error("GitHub did not return a commit for Spandex main.");
  }
  if (head === pinned) return { revision: pinned };

  const pulls = await readGitHub(`commits/${head}/pulls`, fetch);
  const publications = pulls
    .filter(
      (pull) =>
        pull.base?.ref === "main" &&
        pull.base.repo?.full_name === repository &&
        pull.merge_commit_sha === head &&
        typeof pull.merged_at === "string"
    )
    .map((pull) =>
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(pull.merged_at)
        ? Date.parse(pull.merged_at)
        : NaN
    );
  if (publications.length === 0 || publications.some((time) => !Number.isFinite(time))) {
    return { revision: pinned, deferred: `Spandex ${head} has no verified merge into fork main.` };
  }

  const eligibleAt = Math.max(...publications) + minimumAgeMs;
  if (now < eligibleAt) {
    return {
      revision: pinned,
      deferred: `Spandex ${head} is eligible on ${new Date(eligibleAt).toISOString()}.`,
    };
  }
  return { revision: head };
}

if (import.meta.main) {
  const manifest = JSON.parse(readFileSync("packages/api/package.json", "utf8"));
  const pinned = /^github:SatoshiAndKin\/spandex#([a-f0-9]{40})&path:\/packages\/core$/.exec(
    manifest.dependencies["@spandex/core"]
  )?.[1];
  const { revision, deferred } = await selectSpandexUpdate(pinned);
  if (deferred) process.stderr.write(`${deferred} Skipping the update.\n`);
  // The reviewed workflow skips branch and PR creation when the selection equals the current pin.
  process.stdout.write(`${revision}\n`);
}
