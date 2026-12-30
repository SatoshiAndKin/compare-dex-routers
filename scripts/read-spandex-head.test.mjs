import assert from "node:assert/strict";
import test from "node:test";
import { selectSpandexUpdate } from "./read-spandex-head.mjs";

const pinned = "a".repeat(40);
const upstream = "b".repeat(40);
const repository = "SatoshiAndKin/spandex";
const origin = `https://api.github.com/repos/${repository}`;
const merge = {
  base: { ref: "main", repo: { full_name: repository } },
  merge_commit_sha: upstream,
  merged_at: "2026-12-28T19:11:31Z",
};

function github(head, pulls) {
  return async (url) => {
    if (url === `${origin}/git/ref/heads/main`) {
      return globalThis.Response.json({
        ref: "refs/heads/main",
        object: { type: "commit", sha: head },
      });
    }
    assert.equal(url, `${origin}/commits/${head}/pulls`);
    assert.notEqual(pulls, undefined, "An unchanged pin needs no publication lookup");
    return globalThis.Response.json(pulls);
  };
}

test("keeps the current pin until the exact fork commit is 72 hours old", async () => {
  const fetch = github(upstream, [merge]);
  const early = await selectSpandexUpdate(pinned, {
    fetch,
    now: Date.parse("2026-12-31T19:11:30.999Z"),
  });
  assert.equal(early.revision, pinned);
  assert.match(early.deferred, /2026-12-31T19:11:31\.000Z/);

  assert.deepEqual(
    await selectSpandexUpdate(pinned, { fetch, now: Date.parse("2026-12-31T19:11:31Z") }),
    { revision: upstream }
  );
});

test("skips a matching pin without a publication lookup", async () => {
  assert.deepEqual(await selectSpandexUpdate(pinned, { fetch: github(pinned) }), {
    revision: pinned,
  });
});

test("keeps the current pin when publication evidence is missing or unrelated", async () => {
  for (const pulls of [
    [],
    [{ ...merge, merge_commit_sha: pinned }],
    [{ ...merge, base: { ...merge.base, ref: "development" } }],
    [{ ...merge, merged_at: null }],
    [{ ...merge, merged_at: "2026-12-28" }],
  ]) {
    const result = await selectSpandexUpdate(pinned, { fetch: github(upstream, pulls) });
    assert.equal(result.revision, pinned);
    assert.match(result.deferred, /no verified merge/);
  }
});
