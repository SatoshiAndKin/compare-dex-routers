import process from "node:process";

const response = await globalThis.fetch(
  "https://api.github.com/repos/SatoshiAndKin/spandex/git/ref/heads/main",
  {
    cache: "no-store",
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": "compare-dex-routers-spandex-updater",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    signal: globalThis.AbortSignal.timeout(15_000),
  }
);
if (!response.ok) {
  throw new Error(`Spandex ref lookup failed with HTTP ${response.status}.`);
}

const { ref, object } = await response.json();
if (
  ref !== "refs/heads/main" ||
  object?.type !== "commit" ||
  typeof object.sha !== "string" ||
  !/^[a-f0-9]{40}$/.test(object.sha)
) {
  throw new Error("GitHub did not return a commit for Spandex main.");
}

process.stdout.write(`${object.sha}\n`);
