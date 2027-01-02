# Validation and local fork trades

Use the same tool versions as CI. Get the Node.js version from
[`.node-version`](../../.node-version), the pnpm version from `packageManager` in
[`package.json`](../../package.json), and the Bun version from `bun-version` in
the [CI workflow](../../.github/workflows/ci.yml). Install dependencies with
`pnpm install --frozen-lockfile`.

On macOS, install the [Brewfile tools](../../Brewfile) from the repository root
with `brew bundle --no-upgrade`. Use `actionlint` to check the GitHub Actions
workflows locally. Use the CI-pinned Bun release when reproducing CI. Install
the documented Foundry version separately for the Anvil tests.

## Repository checks

Run `pnpm run typecheck`, `pnpm run lint`, `pnpm run format:check`, `pnpm test`,
`pnpm run dead-code`, `pnpm run duplicates`, and `pnpm run dead-flags`.
`pnpm run verify:cdn` compares Swagger's pinned npm archive, CDN bytes, and
committed SHA-384 hashes. It checks both CSS and JavaScript.
Update the `swagger-ui-dist` package and the version and both hashes in
`packages/api/src/docs-assets.ts` in the same PR. Routine Swagger UI upgrades
use a manual PR so these pins stay in sync.

For optional local checks, use `pnpm run lint:fix` or `pnpm run format`
to apply fixes. Use `pnpm run test:coverage` for the coverage report.
The API suite uses Vitest with mocked viem and Spandex dependencies. Its
coverage threshold is 80%. The frontend suite uses Testing Library and jsdom.

If local HTTP tests time out or `tsx` reports `listen EPERM`, check whether the
sandbox blocks loopback listeners or local IPC sockets. If it does, rerun the
same command with access to the required socket. This can affect `pnpm test`
and `pnpm run dead-flags`.

## Browser checks

Install the browsers once with `pnpm exec playwright install chromium webkit`.
Run `pnpm run test:e2e`. The command builds the frontend, starts isolated API and
preview listeners at ports 3120 and 5180, and tests desktop Chromium and mobile WebKit.
It checks both themes, settings and keyboard focus, wallet selection, wallet
rejection, account/chain changes, failed receipts, Swagger base paths, and actual
browser rejection of altered CDN JavaScript. The Swagger browser tests serve
assets from the locked npm package and block other external browser requests.
Update the test dependency when you update the Swagger version and hashes in
`packages/api/src/docs-assets.ts`. Use `pnpm run verify:cdn` to verify the live
CDN files. Screenshots and traces go to
`test-results/`; the HTML report goes to `playwright-report/`.

## AmountFlow wallet checks on Anvil

Run `pnpm run test:wallet-amount-flow` with Foundry 1.10.0 installed. The
`linux / check` required status runs this command. It starts a disposable chain,
serves a fixed wallet-contracts response from `e2e/wallet-amount-flow/`,
deploys its interpreter and wallet factory, and replays bound
Flashprofits plans through CDR's quote and simulation entry point. The test
checks the actual wallet and venue balances after submitting the resulting
transactions. It covers a full V2 overfill, a larger ERC-4626 deposit, a
positive refund from a capped venue and Exact Output with unused funding.
The test runs each trade through the owner’s proxy and the same wallet with
both FlashAccount delegations. The test installs the verified historical runtime
from Ethereum and deploys the current account using the API's CREATE2 payload.
It checks both hashes and verifies `version()` returns `2.0.0` for the current
delegation. Flashprofits tests its live plan encoder
in the private backend's required validation suite.

## Local fork trades

Install Foundry's Anvil, then run `pnpm run test:fork` from the repo root.
The command starts its own loopback-only Anvil nodes and stops them on completion.
It funds Anvil's disposable development account on each fork. It does not use a
personal signing key. Browser transactions use the production EIP-1193 wallet path.

Use `FORK_RPC_URL_1` or `RPC_URL_1` for Ethereum. Use the NUC archive node
`https://ski-nuc-1.shorthair-fir.ts.net:18545` while Lambo is off. Base uses `FORK_RPC_URL_8453`, then `RPC_URL_8453`,
then the existing `ALCHEMY_API_KEY` from `.env`. Keep these credentials out of reports.

To test Ethereum while Base is deferred, run `pnpm test:fork -- --chains 1`.
The runner starts only the selected chains and runs their full trade assertions.
With no selection, it tests both Ethereum and Base.

Each run captures a block before starting each fork and explicitly pins Anvil to
that block. `test-results/fork-manifest.json` records the block number, hash, and
Anvil version. For replay, set `FORK_BLOCK_1` and `FORK_BLOCK_8453` to the recorded
numbers. The RPC sources must retain state for those blocks.

Tests cover ERC-20 approval and native-input swaps on Ethereum and Base. They check
on-chain receipts, allowance, exact ERC-20 input spending, and minimum output balances.
The UI must also show the updated balances after confirmation. Each test resets
its fork state. Quote services remain live dependencies; a missing
required route fails the test. The fork suite runs locally, not in GitHub CI.

Run `pnpm test:fork -- --chains 1 --grep "Velora Exact Output"` to verify a
Spandex BUY against the Ethereum fork. The test approves the WETH cap, executes
the API transaction and checks both balance changes against the simulation.

## Local production rollout

Install Docker Compose and `docker-rollout`. Start the isolated fixture with:

```sh
docker compose --project-name cdr-rollout-test --env-file /dev/null -f e2e/compose.rollout.yml up -d --build --wait
pnpm run test:rollout
docker compose --project-name cdr-rollout-test --env-file /dev/null -f e2e/compose.rollout.yml down
```

The fixture extends the production service settings. It uses its own network and
Traefik listener at `http://localhost:5190`. The test replaces both services while
sending requests, fails on any non-200 response, and checks container replacement,
health, restart counts, CPU caps, and nginx's stop signal.

## Dependency audit limits

CI runs `pnpm audit --audit-level=high` against the workspace lockfile. When
the audit reports high or critical findings, CI builds the API image and the
frontend builder stage. It compares the affected package names and versions
with the installed API packages, the browser bundle's Vite module metadata,
and the pinned Swagger UI package. Matching findings fail CI. Other high and
critical findings appear as warnings, including findings in build and test
tools. Audit or inventory failures fail the check.

The check uses package metadata. It cannot identify code embedded in a
third-party bundle without package metadata. The audit still covers the
workspace lockfile, including dependencies that the app does not ship.

The 2026-09-12 local run passed all four fork trades at Ethereum block 25963441
and Base block 51226066. See [fork evidence](../fork-validation.json) for the local
transaction hashes and measured balances. These hashes exist only on the disposable
forks. The same validation passed 611 unit tests, 20 desktop/mobile browser tests,
and 874 HTTP requests through the isolated rolling replacement with zero failures.
