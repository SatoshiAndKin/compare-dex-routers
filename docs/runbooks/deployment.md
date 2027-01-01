# Production deployment

GitHub builds and publishes both images before sending an authenticated
`/hooks/deploy` request with `repository`, `commit`, and `targets`. Each image has
a `sha-<full-commit>` tag and an OCI revision label. The Kubernetes delivery
controller checks the merged commit, resolves both Linux amd64 image digests,
and rejects a mismatch before changing the private K3s Helm release.

GitHub has no Kubernetes administration credentials. The private Dockerfiles
repository owns Helm configuration, routing, secrets, namespace-scoped
deployment access, and infrastructure promotion.

## Verify a deployment

Open the GitHub Actions CD run for the expected commit. In the `deploy` job,
copy the `id` from the JSON response with `status: queued`. Use a production
K3s context with permission to read pods and access the controller. The active
queue is mounted in `deployment/controller` in the `platform-delivery`
namespace. Tank's local queue is an archive.

Read the terminal receipt. Check that `request.commit` matches the expected
commit, `status` is `succeeded`, and `exit_code` is `0`.

```sh
receipt_id=REPLACE_WITH_RECEIPT_ID
kubectl -n platform-delivery exec deployment/controller -c controller -- \
  cat "/opt/deploy-webhooks/queue/results/${receipt_id}.json"
```

If the result is missing, check `queue/pending` in the same mount and the
controller logs. If the receipt reports failure, use its `log_path` to locate
the job log in the controller.

```sh
kubectl -n platform-delivery logs deployment/controller -c controller --since=1h
```

Read the current release record and check that both containers are Ready and
their running image digests match `images.api` and `images.frontend` in the
record. Check `revision` against the expected commit. If a newer release is
active, record its revision and digests separately from the receipt for the
requested deployment.

```sh
kubectl -n platform-delivery exec deployment/controller -c controller -- \
  cat /opt/deploy-webhooks/worker/compare-dex-routers.json
kubectl -n compare-dex-routers get pods -o \
  'custom-columns=POD:.metadata.name,CONTAINERS:.status.containerStatuses[*].name,READY:.status.containerStatuses[*].ready,RESTARTS:.status.containerStatuses[*].restartCount,IMAGE:.status.containerStatuses[*].imageID'
```

On `https://swap.satoshiandkin.com`, check the homepage and `/api/chains`
to verify the frontend and API. Check `/healthz` for the public gateway's
JSON health response. Use the release record above to verify backend health
and the running revision. Check the application behavior affected by the release.

## Request a new deployment

To build and request deployment again, dispatch CD on main:

```sh
gh workflow run cd.yml --repo SatoshiAndKin/compare-dex-routers --ref main
```

Automatic merges explicitly dispatch CD because `GITHUB_TOKEN` suppresses merge
events. Human merges trigger CD through the pull-request event. Existing checks
and this trigger behavior remain unchanged.

## Runtime behavior

The API and frontend each run one replica. The API keeps its 2 CPU / 512 MiB cap;
the frontend keeps its 0.5 CPU / 128 MiB cap.
Rolling replacement allows one additional pod and waits for readiness before
removing an old pod. CPU and memory requests also reserve scheduler capacity.

The API pre-stop hook waits five seconds for Kubernetes endpoint removal before
SIGTERM. It creates no marker in the pod-scoped `/tmp` volume, which survives
container restarts. The existing shutdown handler drains requests, closes connections,
and flushes telemetry within the 45-second pod termination period. nginx uses SIGQUIT.
Kubernetes readiness replaces Docker health checks for production routing.

Set `LIFI_API_KEY`, `VELORA_API_KEY`, and `ZEROX_API_KEY` in the API's
immutable environment Secret. LI.FI and Velora use public access when their
keys are absent. Use a 0x key with Swap API access. Verify it from the API pod
with a mainnet USDC-to-WETH indicative price before selecting the new Secret.
Keep these credentials out of frontend configuration and logs.

Set `FLASHPROFITS_BASE_URL` on the API to enable Ethereum router quotes
from Flashprofits. The Flashprofits quote response supplies the router names,
including Flashprofits HiGHS and Flashprofits Direct. Production uses the private ClusterIP hostname. Verify
Flashprofits `/ready`, a quote from the CDR API pod, and both provider results
through CDR `/api/quote` before rollout acceptance. Release the Flashprofits
quote API with `execution.requiredContracts` before the CDR update. Unset the
URL to disable both providers.

On Ethereum a connected wallet can start with empty Flashprofits contract
addresses. Select Flashprofits HiGHS and use **Deploy and set up Flashprofits** in the
trade action area. CDR offers one transaction at a time for the interpreter,
the shared factory, the wallet executor, and any missing contracts the route
requires. The wallet that confirms a transaction pays its gas. CDR checks
deployed code and refreshes the quote after each step. A successful wallet
simulation is required before approval or swap.

Release the Flashprofits quote API with wallet execution classification before
updating CDR. Verify Exact Input and Exact Output at `/api/v3/swap-quote`.
CDR sends qualified single-call routes to the venue and requests a guarded
AmountFlow plan for composite Exact Output. All wallet plans use the same interpreter. CDR verifies the existing FlashAccount
delegation or the factory and the owner’s proxy. A new interpreter requires a new
factory and proxy. Confirm the approval spender after each quote refresh.

In a disposable fork, verify a direct quote and an AmountFlow trade. Check the
recipient balance, input cap, unused funding, and setup gas. Confirm that a
failed simulation disables execution. After an approval, check that the best
fresh route with sufficient allowance appears first. Check that a better
route which needs another approval requires a separate choice.

Deploy the Flashprofits blocked-list endpoint before enabling the CDR mirror.
CDR reads `/api/v1/blocked-tokenlist.json` from `FLASHPROFITS_BASE_URL`.
Set `FLASHPROFITS_TOKENLIST_URL` to override the source or to enable list
filtering without the Flashprofits quote providers. Verify CDR
`/api/blocked-tokenlist.json` publishes the same version and provenance.
CDR reads `/api/v1/tokenlist.json` from `FLASHPROFITS_BASE_URL` by default.
Set `FLASHPROFITS_ALLOWED_TOKENLIST_URL` to use the internal token-list service
during graph warmup. Set `FLASHPROFITS_ALLOWED_TOKENLIST_CACHE` to a file in
an existing writable directory on a persistent volume. Rolling Pods must share
that volume. Check that `/api/allowed-tokenlist.json` returns Ethereum crvUSD
and that the API creates the cache file. The browser outage regression stops a
Flashprofits fixture, restarts CDR with the same cache, and checks the picker
in a fresh browser session.

Deploy Flashprofits with `GET /api/v3/wallet-contracts` before deploying CDR.
The CDR API caches the validated data for one hour per Flashprofits origin.
The next connected quote refreshes an expired entry. Use **Refresh Flashprofits
contracts** in Settings to update the shared cache immediately and clear old
quotes in that browser. A failed refresh preserves the original expiration.
Check the endpoint and a wallet quote after a Flashprofits release.
The first `flashAccounts` entry is the upgrade target. CDR selects the wallet's
verified delegation by address and uses its execution format. To add a version
with an existing format, publish the new entry first and retain the older ones.
The Settings upgrade flow checks the target code and asks the user to change
the delegation in their wallet. A fresh check confirms the change.

Each interpreter address is a factory constructor argument. If the address
or factory bytecode changes, mine a new salt with Salty and update the
Flashprofits deployment manifest. During development, cap each Salty
search at 120 seconds and use the best verified score. Flashprofits checks
the prediction and zero-byte count against the manifest. CDR checks the
prediction and uses the runtime hash to verify deployed code.
Rehearse wallet setup on a fork and verify the factory runtime before publishing.

Use the [private Tailscale origin](../../TAILSCALE.md) for deployment health
checks. The public entry point is `https://swap.satoshiandkin.com/`.
Traefik binds only host loopback on NUC3 and Lambo. Application pods use
the pod network and ClusterIP Services; no public Kubernetes listener is installed.

A failed update restores the previous Helm revision, checks recovery, and reports
the attempted deployment as failed. The infrastructure controller provides manual
status and rollback operations. Original Docker containers and Compose files stay
available for a platform rollback; Docker rollout is no longer an active
production deployment command. Compose-based tests still check local container
shutdown behavior and do not prove Kubernetes deployment acceptance.
