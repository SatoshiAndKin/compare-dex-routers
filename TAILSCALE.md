# Private Tailscale access

Connect to Tailscale and use the Swap service URL listed in the private
infrastructure runbook. Check the live API without a wallet or transaction.

```sh
curl --fail "${CDR_PRIVATE_ORIGIN%/}/api/health"
```

The private Dockerfiles repository owns production K3s routing and RPC
configuration. See `docs/runbooks/deployment.md` for deployment verification.
The repo-local `traefik-proxy` directory documents the retained Compose setup,
not the current production access URL. Do not enable Tailscale Funnel.
