# Deploy the Node relay — always encrypted

*Version française : [DEPLOIEMENT.md](DEPLOIEMENT.md)*

The relay reads nothing (end-to-end encryption), but the **join** (public key, proof), the IP address and the times
go through it. They must never travel in clear text. Clients only use `wss://` (WebSocket inside TLS, like HTTPS);
the relay refuses to start in clear text on any address other than `127.0.0.1`.

WingPulse is provided as is, with no hosting and no support: your org runs its relay and answers for it. For a guided
path, use Cloudflare instead: [step-by-step guide](../../docs/guides/relais-cloudflare.en.md).

## VPS: Docker + Caddy (recommended)

Everything is in `relay/node/deploy/`: the Node relay in a container (internal Docker network only, never root,
read-only file system, no logs) and Caddy in front of it. Caddy gets and renews the certificate on its own
(Let's Encrypt, TLS 1.3) and only lets `/v1/<32 hex>` (rooms), `/v1/version` and `/v1/relay` through.

1. A VPS with Docker, and an org name (for example `relay.my-org.example`) whose DNS A / AAAA record points to it.
   Firewall: only **80** (to get the certificate) and **443** open.
2. Copy the repository to the VPS, then the settings: `cp relay/node/deploy/.env.example relay/node/deploy/.env` and
   fill in `RELAY_DOMAIN` (git ignores the `.env` file).
3. From the repository root:

```sh
docker compose -f relay/node/deploy/compose.yaml up -d --build
```

4. Check from a PC: `npm run relay:test -- relay.my-org.example` (a real group of three engines, over `wss://`).
5. Update the relay: `git pull`, then the same `docker compose … up -d --build` command. Online version:
   `https://relay.my-org.example/v1/relay` (`{"relay":"x.y.z","protocol":1}`), also shown by `essai:relais`.

- Announced plugin version (optional): `RELAY_LATEST_VERSION`, `RELAY_LATEST_SHA256` and `RELAY_LATEST_SIG` in
  `.env` (the three values from the release notes, signed by the author), then `docker compose … up -d`.
- Rate limiting: the `caddy:2-alpine` image does not include the `caddy-ratelimit` module. Use the VPS firewall (for
  example `ufw limit 443/tcp`, or a per-IP `nftables` rule), or a Caddy image built with that module.
- Without Docker: Caddy installed on the VPS with the same `Caddyfile` (replace `relay:8787` with `127.0.0.1:8787`),
  and the relay started in clear text on the loopback address:

```sh
RELAY_HOST=127.0.0.1 RELAY_PORT=8787 node relay/node/src/main.ts
```

## Group lead's PC: built-in TLS

Without Caddy, the relay does TLS itself (TLS 1.3 only):

```powershell
$env:RELAY_HOST = "0.0.0.0"; $env:RELAY_TLS_CERT = "C:\path\cert.pem"; $env:RELAY_TLS_KEY = "C:\path\key.pem"; node relay/node/src/main.ts
```

Clients must **trust** the certificate (a domain name, or the machine name on your VPN): a self-signed certificate is
refused, with no silent exception. For example the certificate of a mesh VPN (`*.ts.net` name) or an org domain.
Never UPnP.

## Cloudflare

Cloudflare does TLS on the org's custom domain; nothing to set up (see the
[Cloudflare guide](../../docs/guides/relais-cloudflare.en.md)).
