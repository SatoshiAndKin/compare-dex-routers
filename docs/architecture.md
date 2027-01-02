# Architecture

## Overview

```
                         ┌───────────────────────────────────────┐
                         │              Traefik (:80)            │
                         │          path-based routing           │
                         └──────┬────────────────────┬──────────┘
                                │                    │
                   /api/*, manifest            all other paths
                   strip /api                     (priority 1)
                      (priority 10)                  │
                                │                    │
                    ┌───────────▼──────┐   ┌────────▼─────────┐
                    │   API (:3100)    │   │ Frontend (nginx)  │
                    │  packages/api    │   │ packages/frontend │
                    │  Node.js + tsx   │   │  Svelte 5 SPA     │
                    └──────────────────┘   └──────────────────┘
```

The frontend is a Svelte 5 SPA served by nginx. The API is a Node.js server run with `tsx` (TypeScript without a build step). Traefik sits in front of both and routes by path prefix. API routes get higher priority so they match first; everything else falls through to the SPA.

## Monorepo structure

```
compare-dex-routers/
├── packages/
│   ├── api/           # Backend HTTP server (@compare-dex/api)
│   └── frontend/      # Svelte 5 SPA (@compare-dex/frontend)
├── scripts/generate-api-types.ts  # Generates frontend types from API spec
├── docker-compose.yml # Local Docker stack (build from source)
├── docker-compose.prod.yml  # Production stack (pre-built images)
├── traefik-proxy/     # Traefik reverse-proxy config
└── package.json       # Root workspace config (pnpm workspaces)
```

Both packages are managed through pnpm workspaces. Root-level scripts (`pnpm run typecheck`, `pnpm test`, etc.) fan out to each workspace.

## API (`packages/api`)

Plain `node:http` server. Runs via `tsx` so TypeScript files execute directly, no build step.

### Modules

| Module              | Responsibility                                                                                                                                                 |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `server.ts`         | HTTP request routing, response handling, token-list loading, quote orchestration                                                                               |
| `config.ts`         | Chain definitions (7 chains), Spandex router setup with providers (0x, KyberSwap, Nordstern, LiFi, Relay, Velora), viem public clients, token metadata helpers |
| `quote.ts`          | Query-parameter parsing and validation (`chainId`, `from`, `to`, `amount`, `slippageBps`, `sender`, `mode`)                                                    |
| `quotes.ts`         | Unified provider quote formatting, simulation filtering, and recommendation arithmetic                                                                         |
| `quote-response.ts` | Shared Zod response schemas and API types                                                                                                                      |
| `redaction.ts`      | Credential removal before logs, errors, and Sentry                                                                                                             |
| `gas-price.ts`      | Exact chain-native gas prices from RPC with per-block caching                                                                                                  |
| `analytics.ts`      | In-memory quote event tracking — success rates, latency, top pairs and chains                                                                                  |
| `error-insights.ts` | Error pattern aggregation — counts, deduplication, and threshold alerting                                                                                      |
| `metrics.ts`        | Prometheus-compatible metrics (request counts, durations, errors, uptime)                                                                                      |
| `feature-flags.ts`  | Environment-based feature flags (`CURVE_ENABLED`, `METRICS_ENABLED`)                                                                                           |
| `logger.ts`         | Structured logging via pino with sensitive-value scrubbing (API keys, private keys, tokens)                                                                    |
| `sentry.ts`         | Sentry initialization, scoped Pino reporting, and shutdown flush                                                                                               |
| `tracing.ts`        | `x-request-id` propagation — reads or generates a UUID per request                                                                                             |
| `env.ts`            | `.env` file loader (imported first, before any other module reads `process.env`)                                                                               |

Spandex owns Curve execution in a persistent Node worker thread, packaged with the SDK. The site registers normal `curve()` and has no worker protocol, loader, or provider-specific error handling. Shared SDK infrastructure owns request IDs, deadlines, serialized errors, crashes, cleanup, restart, and idle termination. Its synchronous catalog and route
computation cannot block the HTTP event loop or make the network providers miss
their quote deadlines. Spandex still evaluates every configured provider in
parallel, and the API still simulates each quote before selection. The worker
reuses Curve instances per chain and RPC URL. A cold Curve catalog can exceed the shared ten-second quote deadline; network providers still run independently and their successes remain in the response. The SDK retires an aborted worker once no callers remain, and a later request starts a fresh worker. Worker errors settle pending requests, and
the next request can start a new worker. Idle workers do not keep the API process
alive.

### API endpoints

| Method | Path                                     | Description                                         |
| ------ | ---------------------------------------- | --------------------------------------------------- |
| `GET`  | `/health`                                | Health check                                        |
| `GET`  | `/chains`                                | Supported chains list                               |
| `GET`  | `/config`                                | Feature flags and runtime config                    |
| `GET`  | `/quote`                                 | All provider results, failures, and recommendation  |
| `GET`  | `/tokenlist`                             | Token lists                                         |
| `GET`  | `/token-metadata`                        | On-chain token metadata lookup                      |
| `GET`  | `/flashprofits/flash-accounts`           | Ethereum FlashAccount versions, current first       |
| `POST` | `/flashprofits/wallet-contracts/refresh` | Refresh the API’s one-hour wallet contract cache    |
| `GET`  | `/allowed-tokenlist.json`                | Flashprofits routing graph tokens for the selectors |
| `GET`  | `/blocked-tokenlist.json`                | Public mirror of the Flashprofits blocked list      |
| `GET`  | `/metrics`                               | Prometheus-compatible metrics                       |
| `GET`  | `/analytics`                             | Quote analytics summary                             |
| `GET`  | `/errors`                                | Error pattern insights                              |
| `GET`  | `/docs`                                  | API documentation UI (Swagger)                      |
| `GET`  | `/openapi.json`                          | OpenAPI spec (also at `/openapi.yaml`)              |

### USD display values

`usd-price.ts` batches DeFiLlama USD prices for the native asset and both trade
tokens. Requests have a two-second timeout. The API caches prices for 60 seconds
and missing prices for 30 seconds. Native USD display prices have a ten-minute
source-age limit. The API returns nullable dollar values plus `usd_conversion`
provenance. The API ranks routes in native currency, including required wallet
approvals, before it calculates USD values.
Raw rankings omit gas-adjusted USD totals.

The API also compares the value paid and received before gas for each route.
The check uses both token prices when they are at most 35 minutes old and have
confidence of at least 0.8. This limit covers feeds that update about every
30 minutes. A failed refresh can use the last price within the applicable age
limit. The native asset and its canonical wrapper share one reference price.
The confirmation dialog uses the refreshed route. It shows the percentage
shortfall and its dollar value. The API subtracts the value received from the
value paid using the same token prices. It rounds the percentage down to whole
basis points and returns the exact dollar difference in `shortfall_usd`.
A shortfall at or above the threshold shows a warning and a **Swap Anyway**
button. The API reads `DEFILLAMA_WARNING_BPS` and serves the default through
`/config` as `defillamaWarningBps`. It uses 50 basis points (0.50%) when the
value is missing or outside the integer range 0 to 10000. A saved threshold
in Settings takes priority across chains. A threshold of 0% warns on
any shortfall. If DeFiLlama cannot supply a reliable price for either token,
the DEX results and confirmation dialog both warn that the price check is
unavailable. The dialog shows **Swap Anyway** regardless of the threshold.

### Flashprofits first-trade gas

For a connected wallet, the API simulates required Flashprofits deployments
before the approval and swap. The gas-adjusted comparison includes the missing
shared contracts and per-wallet executor. The wallet submits each required
deployment first, then CDR refreshes the quote. If the first trade cannot be
simulated, CDR shows a next-step deployment estimate when available and leaves
the total gas cost unknown.

## Allowed and denied token lists

CDR includes tokens from the Flashprofits routing graph in both selectors by
default. In Settings, clear **Flashprofits allowed token list** to exclude that
source. Tokens from other enabled lists remain available. The API reads the
Flashprofits token list and skips entries with missing metadata. When configured
with a persistent cache path, CDR writes each changed usable snapshot atomically.
It can serve the saved list immediately after restarting while Flashprofits is
unavailable. A cold Flashprofits configured-token response can fill an empty
picker. CDR keeps any saved graph snapshot during that fallback. The browser
retries a stale or unavailable Flashprofits list every minute while visible.
The denied list also applies to tokens from this source.

In Settings, add an HTTPS Token Lists JSON URL under **Personal ignore lists**.
Enabled lists hide matching tokens in both selectors by chain ID and address.
The browser saves the URL and enabled state. Use each list's toggle or remove
button to restore its tokens to the selectors when another list supplies them.

The API checks the reviewed Flashprofits list for updates on demand, at most
once per minute. It keeps the last valid copy in memory if a refresh fails.
It republishes the list at `/api/blocked-tokenlist.json` in the [Token Lists
format](https://github.com/Uniswap/token-lists) with the source, reason, and
evidence URL on each token. An entry identifies a blocked contract by chain ID
and address.

The API filters the default lists and returns HTTP 403 with the provenance
when an input or output token is blocked. Both selectors also filter custom and
saved tokens, and quote ranking excludes provider routes with a listed token
in the disclosed hop data. Providers can omit hop data. Entering a blocked
address shows the reason and a link to the source. Turn off **Filter blocked
tokens and routes** in Settings to allow adding the token and to receive a
warning with its provenance at swap confirmation. If the API has never received a valid snapshot, the public mirror
returns HTTP 503 and regular token and quote requests continue.

## Frontend (`packages/frontend`)

A Svelte 5 SPA built with Vite. In production it is served as static files by nginx.

### Components (`src/lib/components/`)

| Component                       | Purpose                                                          |
| ------------------------------- | ---------------------------------------------------------------- |
| `CompareForm.svelte`            | Main form — ties together chain, token, and amount inputs        |
| `ChainSelector.svelte`          | Chain picker dropdown                                            |
| `TokenInput.svelte`             | Token address input with metadata lookup                         |
| `AmountFields.svelte`           | Swap amount and mode (exactIn / exactOut)                        |
| `SlippagePresets.svelte`        | Slippage tolerance selector                                      |
| `QuoteResults.svelte`           | Container for quote comparison results                           |
| `QuoteCard.svelte`              | Individual quote summary card                                    |
| `QuoteDetails.svelte`           | DEX info popover content (gas, route, explorer links, approvals) |
| `WalletButton.svelte`           | Wallet connect/disconnect button                                 |
| `WalletProviderMenu.svelte`     | Wallet provider selection menu                                   |
| `SwapConfirmationModal.svelte`  | Swap confirmation dialog                                         |
| `SettingsModal.svelte`          | Token-list management and wallet RPC guidance                    |
| `UnrecognizedTokenModal.svelte` | Warning for unknown token addresses                              |
| `ChainMismatchWarning.svelte`   | Warning when wallet chain differs from selected chain            |
| `QuoteRefresh.svelte`           | Manual refresh control and quote age                             |
| `ThemeToggle.svelte`            | Light/dark theme toggle                                          |

Transaction status links carry the submitted chain ID and full hash. Explorer
defaults come from viem chain metadata; users can save a per-chain HTTPS explorer
base URL in Settings. Links use `/tx/{hash}` and retain the submitted chain when
the wallet changes networks. Explorer preferences share the existing local
preferences storage and survive trade preference updates.

### Stores (`src/lib/stores/`)

All stores use Svelte 5 runes (`$state`, `$derived`).

| Store                        | Purpose                                                                   |
| ---------------------------- | ------------------------------------------------------------------------- |
| `comparisonStore.svelte.ts`  | Quote comparison state — fetching, results, errors                        |
| `formStore.svelte.ts`        | Form input values (chain, tokens, amount)                                 |
| `formLifecycle.svelte.ts`    | Chain defaults and metadata resolution before comparison                  |
| `tokensStore.svelte.ts`      | Selected token metadata                                                   |
| `tokenListStore.svelte.ts`   | Token list loading and search                                             |
| `balanceStore.svelte.ts`     | On-chain token balance fetching                                           |
| `walletStore.svelte.ts`      | Wallet connection state and provider management                           |
| `transactionStore.svelte.ts` | Swap transaction lifecycle (submit, confirm, error)                       |
| `settingsStore.svelte.ts`    | Settings dialog visibility; private RPC guidance stays in the wallet flow |
| `preferencesStore.svelte.ts` | Persisted user preferences (localStorage)                                 |
| `themeStore.svelte.ts`       | Theme state (light/dark)                                                  |
| `configStore.svelte.ts`      | Backend feature-flag state                                                |
| `urlSync.svelte.ts`          | Two-way URL ↔ form state synchronization                                  |

### API client

`openapi-fetch` with types generated from the API's Zod schemas (`pnpm run generate:types`). Quote and token calls go through a typed client in `src/lib/api.ts`. In development Vite proxies API requests to the local server; in production Traefik routes them.

## Request flow

Flashprofits started as a flash-arbitrage system and now also supplies quotes
and transaction data for general trading. CDR consumes that wallet quote service.
It simulates the wallet transaction, and the user signs it. Flashprofits runs
its own arbitrage pipeline separately, with its own funding and settlement.

Flashprofits lists router IDs and display names in `routers`. CDR reads
each result by its ID and uses its display name for provider selection.
The router ID identifies the search. The route's `walletExecution.kind`
determines how the wallet executes the trade.

| Flashprofits result field | CDR provider        | Search                                |
| ------------------------- | ------------------- | ------------------------------------- |
| `amount-flow-highs`       | Flashprofits HiGHS  | Routes within the requested hop limit |
| `single-hop-direct`       | Flashprofits Direct | One hop                               |

For wallet quotes, CDR requests execution
classification before resolving any proxy. A venue-direct response is
simulated as a transaction from the connected wallet. CDR resolves the
Flashprofits execution account only for an AmountFlow route and requests a plan
bound to the original quote head and route ID. When the registry advertises
YOLO, CDR uses an owner-only YoloProxy, including for wallets with an existing
FlashAccount delegation. Each clone uses YoloProxyImplementation and stores its
own immutable owner in its code. CDR verifies YoloFactory, the implementation,
the clone code, and its owner. The wallet approves its own clone for the ERC-20 input cap. With an older registry, CDR
still uses a verified FlashAccount delegation at the wallet address. CDR keeps indicative prices
visible when no usable wallet transaction is available. An ERC-20 Uniswap V4
router trade requires existing Permit2 permission for the router. CDR can
prepare the token approval to Permit2 when needed. After approval, CDR refreshes
all enabled providers and checks the wallet's allowances against each fresh
route's maximum spend. It shows the best route the wallet can execute with
those allowances. A provider that changes its spender may also supply a fresh
route for its previous spender. The wallet can review a better route that
needs another approval as a separate choice. CDR can simulate and request an
allowance reset before raising an existing allowance. Verified
Exact Output quotes display the simulated debit and rank by that debit plus
gas. The wallet checks the execution deadline on the connected chain before
submission.
The guarded Exact Output path requires the requested minimum wallet receipt and caps input spend.
The wallet keeps any extra output and receives unused funding.
Each provider can start simulation as soon as its quote arrives. The server returns the original
quoted output and the simulated output for successful simulations. If all simulations fail,
the response lists the failures and has no recommended route.

1. The browser loads the SPA from nginx.
2. Config, preferences, or URL parameters select token addresses. Comparison waits for actual token decimals.
3. The SPA requests `/api/quote`. Vite or Traefik strips `/api` before forwarding it.
4. The API builds one Spandex provider set, including Curve when enabled. All providers use the same request parameters and simulation rules.
5. The API filters failed quotes and simulations, formats the common `Quote` schema, and computes the recommendation using exact integer arithmetic and the chain's native asset.
6. The SPA displays one recommended quote and an expandable list of provider results and failures. A request sequence prevents older responses from changing current state.
   The optional positive-slippage filter removes providers flagged for retaining surplus from the
   browser's results. It keeps the server's ranking order among the remaining quotes and still
   requires simulation for wallet recommendations. The browser saves the setting locally.
7. A preview has no execution data. Connecting a wallet obtains a quote for that account.
8. Approval and swap operations check the current quote, form, provider, account, chain, and allowance before sending through the wallet RPC. Context changes cancel confirmation. Swap refreshes routes that can use existing allowances and reviews the best eligible result. The main quote list shows the age of the comparison and offers a manual refresh.

## Deployment

Three containers behind Traefik, defined across two compose files:

| Service      | Image / Build                                                    | Port                              | Memory limit |
| ------------ | ---------------------------------------------------------------- | --------------------------------- | ------------ |
| **Traefik**  | `traefik:v3`                                                     | `:80` (HTTP), `:8080` (dashboard) | —            |
| **API**      | `packages/api/Dockerfile` (tsx runtime)                          | `:3100`                           | 512 MB       |
| **Frontend** | `packages/frontend/Dockerfile` (multi-stage: Vite build → nginx) | `:80`                             | 128 MB       |

- `traefik-proxy/docker-compose.yml` — runs Traefik with Docker provider, exposes port 80.
- `docker-compose.yml` — builds API and frontend from source (local development).
- `docker-compose.prod.yml` — pulls pre-built images from `ghcr.io/satoshiandkin/compare-dex-routers-{api,frontend}`.

Traefik routing:

- `/api` and `/api/…` match at priority 10. The middleware removes `/api`.
- The frontend serves other paths at priority 1.

Both app Compose files forward all seven `RPC_URL_<id>` overrides. The API listens on port 3100 inside the container. The services share the external `traefik-proxy` network.

## Data flow

`@spandex/core` owns all provider adapters, including the maintained Curve fork. Curve initializes its SDK per chain and RPC URL, shares pending initialization, and retries failed initialization. It converts basis points to the SDK's percentage unit before building calldata.

`quotes.ts` ranks every successful provider together with exact integer arithmetic and configuration-order ties. It starts trade quotes and native-token valuation concurrently after sharing token metadata. It uses canonical wrapped native tokens for conversion rates. Missing gas or rate data causes an explicit raw-amount comparison. The quote endpoint uses `quote-response.ts`; OpenAPI and the generated frontend client share that contract.

Connecting a wallet refreshes the balance and quotes for the selected trade.
Disconnected users see previews without a sender. A connected wallet on the
wrong network must switch networks to see prices. Balance
reads are scoped to account, provider, chain, and token. The browser caches them
for 30 seconds. Manual comparisons bypass that cache.

For Exact Input with insufficient or unknown balance, the browser sends
`sender` and `approvalOnly=true`. The API checks the wallet's allowance for each
known spender and estimates the gas for any required token approval. This check
works with zero sell tokens. The response has no swap simulation, execution
data, total gas cost or recommendation. Missing approval data stays unknown.

Exact Output starts with the same approval check. If the balance covers at least
one route's maximum input, the browser makes one wallet simulation request.
Both passes share one comparison lifecycle. The browser hides previews when a
wallet connects. It shows the simulated amount for each successful route and
keeps the last simulated prices during a refresh of the same trade. If the
balance check prevents simulation, the browser shows the approval-only amounts
as quotes. A failed simulation removes the provider's price.

CDR simulates each Flashprofits Exact Output candidate and ranks executable
candidates by verified debit plus gas. A failed simulation removes that candidate.

CDR requests Ethereum Velora BUY quotes directly through Spandex with
`targetOut`. The API checks the Augustus v6.2 transaction, input cap, token
pair, beneficiary and spender. It simulates the approval and swap and ranks
the actual wallet debit after refunds. The wallet approves only the cap.
If the measured receipt is one raw unit short, CDR can request one more unit
with half the slippage tolerance. The replacement must stay within the first
cap and pass a new simulation for the original minimum. If the simulation
fails, CDR reports the failure without a price or wallet transaction.

The API requests providers concurrently. Flashprofits routes and Velora BUY
use CDR's wallet balance and allowance checks. Other Spandex routes use SDK
simulation with synthetic native funding. The wallet checks gas affordability
before submission. CDR does not discover token storage or override ERC-20
balances.

Preview prices have `simulation_status: "not_run"`, null sender and execution,
and no wallet approval or swap gas estimate. Failed wallet simulations appear
in `failures` with `stage: "simulation"` and a redacted reason. The API omits
their amounts and execution payloads. An Exact Output shortfall counts as a
simulation failure.

Recommendations compare successfully simulated wallet routes using exact integer
arithmetic, required approval costs, and configuration-order ties. Incomplete
comparable costs, including rollup fee gaps, use raw amounts among verified routes.
Unverified prices are listed separately. If no route verifies, the best raw price
is labeled "Best quoted price — unverified." USD conversions remain display-only.

Refreshes retain the previous cards and expanded provider list, mark them stale,
and replace results together. Account and trade changes invalidate both balance
and quote work, including requests without a sender. Balance eligibility changes
can refresh prices without releasing the chosen approval/swap provider.

Approval retains the selected provider. Approval can use a matching wallet
request that is already loading and refreshes the selected route after its receipt.
When wallet quotes arrive, the browser checks the allowance for each spender.
Clicking Swap refreshes all verified routes with sufficient allowances and all
verified routes that need no approval. The browser rechecks allowances against
each refreshed quote and ranks the eligible quotes after gas when it has
comparable estimates.
The dialog compares this quote with the amount shown when the user clicked Swap.
It enables confirmation only after a route passes verification. After confirmation,
the wallet store rechecks actual balances, allowances, account, network, and fresh
fees and estimates gas for the exact transaction. It sets a limit 20% above the
larger of that estimate and simulated gas usage, then rechecks context before
submission. Simulation success alone never authorizes a transaction.

Saved token-list identities and enabled states enter memory before network requests start. Responses update lists by URL. Metadata requests are shared by chain and address, and late results cannot replace a newer selection. Balance caches store raw values and format them with the current decimals.

## Runtime lifecycle and browser assets

`shutdown.ts` owns HTTP connection draining and the reporting deadline. `server.ts`
installs one handler for SIGTERM/SIGINT. The Compose drain hook withdraws old
containers from Traefik before stopping them.

`tokenlists.ts` caches parsed default files by file identity and retains last valid
content on read/validation failure. The browser token-list store schedules daily
refreshes only while visible, supports manual refresh, and cancels removed or
unmounted requests. Configured default files appear as one built-in list in Settings.

Wallet discovery silently reads `eth_accounts` and restores an already authorized
account without requesting permission. The browser remembers the selected wallet
by its stable reverse-domain identifier, rather than its per-page discovery UUID.
Explicit Disconnect persists across reloads. Locked or revoked wallets remain
disconnected, and late restoration results cannot override a newer connection or
disconnect. A remembered WalletConnect session restores without opening its QR
modal.

WalletConnect uses a pinned, lazy-loaded Vite dependency. Swagger's CDN versions
and hashes live in `docs-assets.ts`; its OpenAPI server URL is relative so direct
and `/api`-prefixed deployments work.
The space theme uses local SVG/CSS assets and the existing light/dark preference.

Native assets come from `/config` independently of token lists. Native balances use `eth_getBalance` and need no approvals. The 25%, 50%, and 75% sell shortcuts use the raw balance and round down to the smallest unit of the token. Clicking the sell balance fills the maximum in Exact Input mode. For watched addresses, the app reads the balance and fees from the network without connecting a wallet. For native assets, the maximum first obtains a route estimate, reserves gas with the 20% margin and fresh network fees, and fails closed when fees are unavailable. Balance response sequences discard outdated reads.

Each swap panel puts the full-width amount below its label and token picker. The token info control
opens the full address and Copy button. Copy failures keep the address selectable
and permit a retry. The switch moves each displayed amount with its token and
keeps the selected quote mode. The amount that moves to the exact side drives the
next quote. The form labels the other amount as previous until the quote replaces it.
The form keeps 44-pixel touch targets. The row below the amounts groups the
direction switch and slippage controls.

### DEX and Coinbase price comparison

`VenueComparison.svelte` displays DEX routers and Coinbase Advanced as equal
boxed sections. It compares matching, non-failed DEX routes with the Coinbase
depth estimate. DEX previews with no wallet use the quoted amounts. When gas
estimates are available, exact-input trades rank by output value less gas.
Target-output trades rank by input cost plus gas. DEX gas estimates cover the
swap and required approvals. The API supplies the native conversion rate that
it uses for its recommendation. Watch mode asks the quote API to simulate using
the watched address and displays estimates without enabling wallet actions. If no
route simulates, the browser retains quoted prices and shows the gas estimate as
unavailable. The cards can compare quotes without complete gas
estimates at their quoted amounts and identify a potential winner. A DEX lead
names the next-best route, which can be another DEX or Coinbase. A margin
versus a runner-up with missing gas is provisional. Both venues get a star
when their prices tie.
The DEX age uses the displayed quote's pricing block timestamp. When the provider
omits its pricing block, the API uses the chain head observed when the comparison
started. If a block lookup fails, the age uses the time the browser requested
that quote. The confirmation dialog uses the same rule for the route under
review. If the refresh selects another route, the timer follows that route.
The display age is informational.
The DEX card shows trade actions for the selected route. A manual selection or
active wallet workflow sets the displayed router, price, rates, gas and quote age.
The star stays with the best price. The card compares a lower-ranked choice
with the best available quote.
The info button shows the selected route, simulation status, gas costs and
approval details. It links available token, pool and contract addresses to
the explorer for the quote chain. The server
recommends the best quoted DEX price for a preview. With a wallet, it selects
the best route that passed simulation. The provider list keeps setup actions
available without displaying unverified prices. A manual selection or active
approval can override the default.
Each venue card uses one quote to calculate both rate directions.

The Coinbase estimate assumes the funds are on the exchange and excludes
transfer costs. The browser sends the default Coinbase taker fee unless the user
saves a different rate. An explicitly empty rate omits the fee. The Coinbase card
states whether the estimate includes a fee.
The star marks the best price among the displayed quotes for the current trade.
The cards continue to compare displayed prices until the user refreshes them.
Input changes and failed simulations exclude a quote from the wallet workflow.
The connected chain still enforces the transaction deadlines.

The API rejects disabled and view-only Coinbase markets, including public
`is_disabled` and `view_only` flags. The Coinbase info popover explains that
mobile trading is unverified and links to Coinbase's app guidance.
The quote links to its Coinbase Advanced market and lets users copy the exact
market pair for search if Coinbase opens without selecting it.

### Access-list gas comparison

The API compares swap gas with and without an access list for Ethereum
wallet quotes. The browser shows both costs under **Provider results and
failures**. The DEX info button shows the selected route's gas difference and
the transaction choice. Swap gas includes the access-list charge.
Approval and setup gas appear separately.

The API replays the same swap and its approval and setup sequence against
the same parent block. It checks status, balance probes, and transfer logs.
It trims sender, destination and fee recipient entries with up to 12 keys.
When the reference block hash matches the simulation parent, it also trims
the parent fee recipient and uses the parent base fee as a floor for list
discovery only. Each replay keeps the original swap gas price.
It tests the generated list, a trimmed list, and an addresses-only list
when the other lists fail to save gas. A cheaper list must also pass
simulation at its wallet gas limit. The API ranks each route with its
lowest verified gas cost. The browser sends the selected access list and
tested gas limit for the refreshed quote.

The Ethereum RPC must support `eth_simulateV1`, Geth-style
`debug_traceCall` state diffs, and `eth_createAccessList` with state overrides.
If the RPC or settlement check fails, or the list saves no gas, the quote
uses the original swap transaction and its gas estimate.
