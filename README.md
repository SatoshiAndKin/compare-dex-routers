> **WARNING: This is a vibe coded prototype. Use at your own risk.**

# compare-dex-routers

Compare DEX quotes in one ranked list and execute a selected route through your wallet.
The [Spandex](https://www.spandex.exchange/) SDK supplies quotes from providers including Curve.

Public URL: https://swap.satoshiandkin.com/. The API uses `/api` on the same origin.
See [private access](TAILSCALE.md) for the operator health check.

![Web UI screenshot](docs/screenshot.png)

## Coinbase Advanced estimates

The comparison page shows a separate Coinbase Advanced estimate from public
order-book depth. No Coinbase account or API key is required. The browser assumes
a [0.90% U.S. entry-tier taker fee](https://www.coinbase.com/blog/were-lowering-fees-for-many-active-traders-on-coinbase-advanced)
by default. Enter your own fee under the Settings gear to save it locally, or save
an empty rate to see prices before fees. Coinbase One Basic provides no Advanced
fee rebate. The estimate never supplies wallet execution data or changes DEX rankings.

Assets and direct spot markets come from Coinbase's public currency/network and
Advanced Trade catalogs, refreshed every five minutes. This covers listed assets
on the app's supported EVM chains, including BAL, without a per-asset market
allowlist. Identity uses chain and Coinbase-published contract addresses, including
explicit token-address links. Coinbase omits some L2 USDC contracts; those entries
use Circle's published addresses only when Coinbase lists that network. Native
assets use the chain's native currency. Decimals come from the selected contract.
Unverified addresses and ambiguous identities are rejected; symbols alone never
identify an asset. Wrapped or bridged assets qualify only when Coinbase explicitly
identifies that representation. Pairs requiring multiple exchange trades remain
unavailable; USD is not silently substituted for USDC.

Both exact-input and target-output estimates consume book depth. Limit-only
markets show that a limit price must take available liquidity. The API rejects
insufficient depth, closed markets, and stale or invalid data. The estimate assumes
funds are already on Coinbase. Deposit/withdrawal costs, network costs, wrapping,
account/region eligibility, and exchange order-size rounding are excluded. Check
Coinbase's final preview before trading. Public API:
`GET /coinbase-estimate?chainId=1&from=0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE&to=0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48&amount=1&mode=exactIn&takerFeePercent=0.6`.
The rate in this example is an assumption, not Coinbase's published fee schedule.

Sources: [currency/network catalog](https://docs.cdp.coinbase.com/api-reference/exchange-api/rest-api/currencies/get-all-known-currencies),
[spot markets](https://docs.cdp.coinbase.com/api-reference/advanced-trade-api/rest-api/public/list-public-products),
[Circle USDC contracts](https://developers.circle.com/stablecoins/usdc-contract-addresses),
[public order books](https://docs.cdp.coinbase.com/api-reference/advanced-trade-api/rest-api/public/get-public-product-book)
and [Coinbase One benefits](https://help.coinbase.com/en/coinbase/other-topics/coinbase-one/benefit-disclosures).

## Quick start

On macOS, run `brew bundle --no-upgrade` from the repository root to install the
tools in the [Brewfile](Brewfile). Configure fnm for your shell, then run
`fnm install` and `fnm use` to select the Node.js version in `.node-version`.
Corepack can run the repository's pinned pnpm version with `corepack pnpm`.

Use Node.js 26.15.1, pnpm 12.10.0, and Bun 1.4.4. Bun builds the pinned Spandex Git dependency during installation. Docker and CI install these versions.

```sh
cp env.example .env   # set RPC_URL_<chainId> or ALCHEMY_API_KEY
pnpm install
pnpm run dev           # starts API at :3100 and frontend at :5173
```

Open `http://localhost:5173` to use the UI. The API defaults to port 3100. If `.env` sets `PORT`, the Vite proxy uses that port.

## Features

- Searchable chain selector (filter by name or chain ID)
- Token autocomplete from built-in and custom tokenlists, with source labels when symbols collide
- Wallet connection via ERC-6963 discovery with `window.ethereum` fallback
- Approve + Swap flow with chain switching and transaction status tracking
- Quote age and manual refresh. Swap refreshes the selected route before confirmation.
- Server recommendation from token amounts, simulated gas use, and chain-native RPC gas prices
- MEV protection guidance (Flashbots Protect on Ethereum, sequencer details on L2s)
- Slippage presets (10, 50, 100, 300 bps) plus custom input
- Clear (X) button on token inputs to quickly reset selections
- Duplicate token guard — selecting the same token in both fields swaps them automatically
- Space-themed retro design with light and dark modes
- Full addresses everywhere, no truncation (responsive font sizing via CSS `clamp()`)

## Tokenlist management

Token autocomplete reads from `packages/api/static/tokenlist.json` plus any custom remote tokenlists you add via the settings panel.

- Add custom tokenlist URLs (fetched directly from the browser)
- Toggle individual lists on/off; URLs and toggle states persist in `localStorage`
- Chain mismatch warnings when a list has no tokens for the selected chain
- Paste an unknown contract address to trigger on-chain ERC-20 metadata lookup, then save to your local token list
- Export/import local tokens as [Uniswap-format tokenlist](https://tokenlists.org/) JSON
- Trust warning for custom tokenlist sources
- Unavailable custom lists remain saved for the next startup

## Supported chains

| Chain     | ID    |
| --------- | ----- |
| Ethereum  | 1     |
| Base      | 8453  |
| Arbitrum  | 42161 |
| Optimism  | 10    |
| Polygon   | 137   |
| BSC       | 56    |
| Avalanche | 43114 |

## API

### `GET /quote`

Query eligible providers in parallel and return all results in one response. The browser calls `/api/quote`; direct API requests use `/quote`. Both Compose files and Vite strip the `/api` prefix.

| Param         | Required | Description                                                                          |
| ------------- | -------- | ------------------------------------------------------------------------------------ |
| `chainId`     | yes      | Chain ID (see table above)                                                           |
| `from`        | yes      | Input token address                                                                  |
| `to`          | yes      | Output token address                                                                 |
| `amount`      | yes      | Human-readable input for `exactIn`, desired output for `targetOut`                   |
| `slippageBps` | no       | Slippage tolerance in basis points (default `50`)                                    |
| `sender`      | no       | Account used to build and simulate execution data; omit for a non-executable preview |

| `mode` | no | `exactIn` (default) or `targetOut` |

`/quote` returns `quotes`, structured `failures`, `recommendation`, `recommendation_reason`, and `recommendation_basis`. Each successful provider result uses the `Quote` schema. It includes raw decimal amount strings, a nullable route graph, chain-native gas fields, and nullable `execution: { to, data, value, approval }`. `execution` is null without a sender. Only quotes with successful simulations can provide execution data.

The recommendation compares values after gas when every route has comparable gas and conversion data. Otherwise, it compares raw amounts and states this in the result. Polygon uses POL, BSC uses BNB, and Avalanche uses AVAX. `targetOut` is an output target; the returned output remains an estimate.

Changing a token, amount, mode, slippage, chain, account, or wallet invalidates displayed quotes. Approval state belongs to the chain, account, token, spender, and required input amount. The app checks the wallet context again before each transaction. It submits transactions through the connected wallet RPC. Configure private RPC protection in the wallet; the app does not sign or submit Flashbots raw transactions.

The API reads the wallet's ERC-20 `balanceOf` (or native balance) and simulates funded routes without modifying token storage. Unfunded or disconnected accounts still receive provider quotes, labeled `simulation_status: "not_run"`, without execution calldata or swap gas estimates. Refresh after funding to simulate. `simulation_basis: "wallet_balance"` and `wallet_readiness: "unchecked"` distinguish simulation from transaction readiness: the SDK supplies native gas funds for simulation, and the wallet separately checks actual gas affordability.

The browser refreshes the selected provider before approval or swap and after approval confirms. Confirmation shows the refreshed route. Account, network, allowance, token balance, gas balance, and fresh fees are checked through the wallet before submission; failed or unknown checks block submission. Gas limits retain the 20% margin.

`/config` includes each chain's native asset independently of token lists. The canonical native address is `0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE`. ETH appears as **ETH — Native**, separately from WETH. Clicking the sell balance selects Exact Input and fills the exact ERC-20 balance, or the native balance less an estimated gas reserve. The receive balance is informational. Missing fee data prevents automatic native entry.

See `/api/docs` for the complete contract. Run `pnpm run generate:types` after a schema change.

### `GET /tokenlist`

Returns the contents of `packages/api/static/tokenlist.json`.

### `GET /token-metadata`

Looks up on-chain ERC-20 metadata for a given token address. Used by the UI for unrecognized token detection.

| Param     | Required | Description                |
| --------- | -------- | -------------------------- |
| `chainId` | yes      | Chain ID (see table above) |
| `address` | yes      | Token contract address     |

### `GET /chains`

Returns the list of supported chains.

### `GET /health`

Health check endpoint.

### `GET /metrics`

Prometheus-compatible metrics (enabled via `METRICS_ENABLED`).

### `GET /`

Interactive web UI.

## Environment variables

Copy `env.example` to `.env` and fill in your keys.

To show **WalletConnect** in **Connect Wallet**, set `WALLETCONNECT_PROJECT_ID`
on the API server to this app's [Reown project ID](https://dashboard.reown.com/).
If the project uses an origin allowlist, add the URL where users open the app.
For the Tank deployment, set the variable in the protected API environment
before deploying. The browser receives the project ID from `/api/config`.

| Variable              | Required         | Description                                     |
| --------------------- | ---------------- | ----------------------------------------------- |
| `ALCHEMY_API_KEY`     | conditional      | Required only for chains without `RPC_URL_<id>` |
| `ZEROX_API_KEY`       | no               | 0x API key                                      |
| `RPC_URL_<id>`        | no               | Per-chain RPC override (e.g. `RPC_URL_8453`)    |
| `CURVE_ENABLED`       | no               | Enable Curve Finance quotes (all 7 chains)      |
| `METRICS_ENABLED`     | no               | Enable the `/metrics` endpoint                  |
| `SENTRY_DSN`          | no               | Sentry DSN for error tracking                   |
| `VITE_SENTRY_DSN`     | no               | Public browser Sentry DSN, set at build time    |
| `VITE_SENTRY_RELEASE` | with browser DSN | Full checked-out Git commit, set at build time  |
| `LOG_LEVEL`           | no               | Log level (default `info`)                      |

Browser reporting uses the separate `compare-dex-routers-frontend` project.
The Svelte SDK captures unhandled errors and promise rejections. It sends only
exception classes and generated-code locations; messages, wallet/provider data,
URLs, request bodies, user details, attachments and breadcrumbs are excluded.
Tracing, replay, profiling and session capture are not enabled. Uploads require
verified HTTPS, refuse redirects, and abort after two seconds. With no browser
DSN, the app creates no Sentry client. CD supplies the production DSN and full
commit automatically; changing either build value requires rebuilding the image.

## Dependency builds

The app pins `SatoshiAndKin/spandex` at `f63d05f41c22825f6a684e48451cfff37b54b1ae`, rebased on upstream `9bdca4c76bd58b9e25607607f46c59be0829e700`, with SDK-owned Node workers and browser/ESM/CommonJS entry points. The package builds its ESM, CommonJS, and type exports with `prepack`. `pnpm-workspace.yaml` permits the build only for this exact Git package. Update the pin and build allowlist together. No local module aliases or dependency export overrides are required.

The workspace uses a three-day release age policy and strict build allowlist. `js-yaml@4.3.1` is overridden to the patched 4.3.2 because a transitive generator dependency pins the affected version.

TypeScript 7.0.2 provides the `tsc` command for API, frontend TypeScript, and tooling checks. The official `@typescript/typescript6` package supplies the JavaScript compiler API that Svelte and ESLint still require. Svelte templates retain the full `svelte-check` diagnostics. Its native `--tsgo` mode currently reports errors from deleted components ([upstream issue #3157](https://github.com/sveltejs/language-tools/issues/3157)).

The OpenAPI generator has its own workspace at `tools/openapi`, with the TypeScript 5 API required by its peer contract. Run `pnpm run generate:types` from the root to regenerate and format the client types. CI checks that this command reproduces the committed output.

## Development

All commands run from the repo root and delegate to workspaces (`packages/api`, `packages/frontend`).

```sh
pnpm run dev             # dev server with file watch
pnpm run typecheck       # type-check without emitting
pnpm run lint            # lint with ESLint
pnpm run lint:fix        # lint and auto-fix
pnpm run format          # format with Prettier
pnpm test                # run tests (Vitest)
pnpm run test:coverage   # tests with coverage
```

## Production

```sh
cd packages/api && pnpm start    # API server
cd packages/frontend && pnpm run build && pnpm run preview  # Frontend
```

Or with Docker:

```sh
docker compose up --build -d
docker compose down       # to stop
```

### Zero-downtime deploys

GitHub Actions builds both production images and queues deployment on Tank after a merge. Automatic merges explicitly dispatch CD after CI succeeds. The Tank worker verifies commit-specific image digests and deploys the private K3s Helm release. See the [production deployment runbook](docs/runbooks/deployment.md) for completion checks and retries.

### Subtree Synchronization

The `traefik-proxy` directory is managed as a git subtree. To sync changes with the upstream repository:

**Pull latest changes from upstream:**

```bash
git subtree pull --prefix traefik-proxy git@github.com:SatoshiAndKin/traefik-proxy.git main --squash
```

**Push local changes to upstream:**

```bash
git subtree push --prefix traefik-proxy git@github.com:SatoshiAndKin/traefik-proxy.git main
```

### Reliability and browser validation

WalletConnect uses a pinned dependency and a lazy Vite bundle. Swagger
uses exact CDN URLs with SHA-384 integrity checks. Run `pnpm run verify:cdn` when
updating those assets.

Enabled token lists refresh once every 24 hours while the page is visible. Settings
also has a manual **Refresh token lists** button. A failed refresh keeps the last
valid tokens and shows an error. The API revalidates configured token-list files on
request, so file changes do not require a restart.

Run `pnpm run test:e2e` for desktop/mobile browser checks and `pnpm run test:fork`
for local Ethereum and Base trades. See the [testing runbook](docs/runbooks/testing.md)
for setup, RPC selection, replay, and test artifacts.
