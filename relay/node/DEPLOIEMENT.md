# Déployer le relais Node — toujours chiffré

*English version: [DEPLOYMENT.en.md](DEPLOYMENT.en.md)*

Le relais ne lit rien (chiffrement de bout en bout), mais la **jonction** (clé publique, preuve), l'IP et les
horaires passent par lui. Ils ne doivent jamais circuler en clair. Les clients n'utilisent que `wss://` (WebSocket
dans TLS, comme HTTPS) ; le relais refuse de démarrer en clair sur une adresse autre que `127.0.0.1`.

WingPulse est fourni tel quel, sans hébergement ni support : ton org gère son relais et en répond. Pour un parcours
guidé, préfère Cloudflare : [guide pas à pas](../../docs/guides/relais-cloudflare.fr.md).

## VPS : Docker + Caddy (recommandé)

Tout est dans `relay/node/deploy/` : le relais Node dans un conteneur (réseau Docker interne seulement, jamais root,
système de fichiers en lecture seule, aucun journal) et Caddy devant, qui obtient et renouvelle le certificat tout
seul (Let's Encrypt, TLS 1.3) et ne laisse passer que `/v1/<32 hexa>` (salons), `/v1/version` et `/v1/relay`.

1. Un VPS avec Docker, et un nom de l'org (par exemple `relais.mon-org.example`) dont l'enregistrement DNS A / AAAA
   pointe vers lui. Pare-feu : seuls **80** (obtention du certificat) et **443** ouverts.
2. Copier le dépôt sur le VPS, puis les réglages : `cp relay/node/deploy/.env.example relay/node/deploy/.env` et
   remplir `RELAY_DOMAIN` (le fichier `.env` est ignoré par git).
3. Depuis la racine du dépôt :

```sh
docker compose -f relay/node/deploy/compose.yaml up -d --build
```

4. Vérifier depuis un PC : `npm run relay:test -- relais.mon-org.example` (vrai groupe de trois moteurs, en
   `wss://`).
5. Mise à jour du relais : `git pull`, puis la même commande `docker compose … up -d --build`. Version en ligne :
   `https://relais.mon-org.example/v1/relay` (`{"relay":"x.y.z","protocol":1}`), aussi affichée par `essai:relais`.

- Version du plugin annoncée (facultatif) : `RELAY_LATEST_VERSION`, `RELAY_LATEST_SHA256` et `RELAY_LATEST_SIG`
  dans `.env` (les trois valeurs des notes de version, signées par l'auteur), puis `docker compose … up -d`.
- Limitation de débit : l'image `caddy:2-alpine` n'a pas le module `caddy-ratelimit` ;
  utiliser le pare-feu du VPS (par exemple `ufw limit 443/tcp`, ou une règle `nftables` par IP), ou une image Caddy
  construite avec ce module.
- Sans Docker : Caddy installé sur le VPS avec le même `Caddyfile` (remplacer `relay:8787` par `127.0.0.1:8787`), et
  le relais lancé en clair sur la boucle locale :

```sh
RELAY_HOST=127.0.0.1 RELAY_PORT=8787 node relay/node/src/main.ts
```

## PC du chef : TLS intégré

Sans Caddy, le relais fait le TLS lui-même (TLS 1.3 seulement) :

```powershell
$env:RELAY_HOST = "0.0.0.0"; $env:RELAY_TLS_CERT = "C:\chemin\cert.pem"; $env:RELAY_TLS_KEY = "C:\chemin\key.pem"; node relay/node/src/main.ts
```

Le certificat doit être **reconnu par les clients** (nom de domaine ou nom de machine du VPN) : un certificat
auto-signé est refusé, il n'y a pas d'exception silencieuse. À préciser avec le plugin : par exemple le certificat
du VPN maillé (nom `*.ts.net`) ou un domaine de l'org. Jamais d'UPnP.

## Cloudflare

Le TLS est fait par Cloudflare sur le domaine personnalisé de l'org ; rien à configurer (voir
`relay/cloudflare/DEPLOIEMENT.md`).
