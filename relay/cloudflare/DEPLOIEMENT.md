# Déployer le relais Cloudflare (par l'org)

> Pas à pas pour une org, sans connaissances techniques : [docs/guides/relais-cloudflare.fr.md](../../docs/guides/relais-cloudflare.fr.md)
> ([English](../../docs/guides/relais-cloudflare.en.md)). Ce fichier-ci explique le fonctionnement et les choix.

Le relais est déployé **par l'org**, sur **son** compte Cloudflare et **son** domaine. Jamais par l'auteur, même pour
un test. Il ne lit rien (chiffrement de bout en bout). Il ne stocke rien et n'écrit aucun journal.

## Ce qu'il fait

- **Le Worker** (`src/worker.ts`) :
  - il n'accepte que `GET /v1/<32 hexa>` avec `Upgrade: websocket` et un `Sec-WebSocket-Protocol` bien formé ;
  - il répond 404 ou 400 sans détail à tout le reste ;
  - il ne réveille un Durable Object qu'après ces contrôles.
- **Le Durable Object `RelayRoom`** : il y en a un par salon (`idFromName(room_id)`).
  - Il applique les règles de `core/src/relay.ts`, les mêmes que le relais Node, vérifiées par les mêmes vecteurs.
  - Il tient les sockets en **Hibernation** : un salon calme ne coûte pas de temps de calcul.
- **TLS** : il est fait par Cloudflare sur le domaine personnalisé. Les clients n'utilisent que `wss://`, et le
  Worker refuse le clair (`http://`, 403), sauf en local pour `wrangler dev`.

## L'état du salon et l'hibernation

La spec interdit d'écrire sur disque, donc aucun `ctx.storage`. L'état du salon est gardé dans les **pièces jointes
des sockets ouverts** (`serializeAttachment`, 16 Ko au plus par socket).

Chaque socket porte deux choses :
- **sa propre part** : sa clé, son état (salle d'attente ou admis), sa cadence ;
- **une copie de la part du salon** : sa configuration, les clés bannies, les clés admises et le `seq` du chef.

Tant qu'**un seul** socket reste ouvert, le salon se reconstruit entièrement au réveil.

**Différence avec le relais Node** : quand le **dernier** socket se ferme, le salon est oublié tout de suite. Le relais
Node, lui, le garde 15 min.

- **Le chef** se reconnecte en recréant le salon (`create`). Le plugin le fait seul : il alterne avec et sans
  `create` après un échec.
- **Une fois le salon recréé**, les listes des clés bannies et admises repartent de zéro. La clé de groupe, elle, ne
  change pas.
  - **Un exclu** n'a toujours pas la clé du groupe, puisqu'elle a changé à son exclusion. S'il a encore le lien, il
    peut seulement revenir en salle d'attente : le chef voit son empreinte et le refuse.
  - **Un membre**, une fois l'invitation expirée, ne peut plus revenir dans un salon recréé. Il faut recréer le groupe
    pour avoir un nouveau lien.

Le nombre de clés bannies est plafonné à 100 par salon, pour que la pièce jointe tienne dans 16 Ko. Au-delà, plus
aucune nouvelle clé n'entre : le relais répond 503.

## Étapes (par l'org)

1. Avoir un domaine géré par Cloudflare, et choisir un nom pour le relais (par exemple `relais.mon-org.example`).
   Ce nom n'est **jamais écrit dans un fichier suivi par git** : il est donné au déploiement.
2. **Déployer**, au choix :
   - **depuis le PC** (après `npm install`) : `npx wrangler login` une fois, puis
     `npm run deploy:cf -- relais.mon-org.example`. Le script part de `wrangler.jsonc`, met le domaine dans une copie
     temporaire (`wrangler.deploy.jsonc`, ignorée par git, effacée ensuite) et lance `wrangler deploy` ;
   - **depuis GitHub** : onglet *Actions* → *Déployer le relais Cloudflare* → *Run workflow*
     (`.github/workflows/relais-cloudflare.yml`). Il lance le typecheck et les tests, puis le même script. Secrets du
     dépôt à créer une fois : `CLOUDFLARE_API_TOKEN` (jeton « Edit Cloudflare Workers », limité au compte et à la zone),
     `CLOUDFLARE_ACCOUNT_ID` et `RELAY_DOMAIN`.
   - Vérifier sans compte ni déploiement : `npm run deploy:cf -- relais.mon-org.example --check`.
   - Le script refuse un domaine `*.workers.dev`, et une configuration où `workers_dev`, `preview_urls`, `logpush`
     ou `observability.enabled` ne valent plus `false` (aucune adresse publique Cloudflare, aucun journal).
3. **Limitation de débit** (tableau de bord du domaine, *Security → Security rules → Create rule → Rate limiting rules*). L'offre gratuite
   n'autorise qu'une règle, sur une période de 10 s : par exemple 10 requêtes par 10 s et par IP sur le nom du relais
   et le chemin `/v1/`, blocage 10 s. Une jonction est une requête, et les trames passent ensuite
   par le socket déjà ouvert.
4. **Offre** :
   - **Free** : 100 000 requêtes par jour, avec une **coupure nette** au-delà. N'importe qui connaissant l'adresse
     peut épuiser ce quota.
   - **Paid** (5 $/mois) : à prendre dès que l'adresse circule hors d'un petit cercle.

5. **Mises à jour du plugin** (facultatif) : le relais répond à `GET /v1/version` si trois variables sont réglées :
   `LATEST_VERSION` (`x.y.z`), `LATEST_SHA256` (empreinte du zip) et `LATEST_SIG` (signature de l'auteur). Les trois
   viennent de l'auteur (`npm run announce`, sa clé privée jamais dans le dépôt), qui écrit aussi
   `docs/releases/latest.json` : `deploy:cf` (donc l'installeur) le reprend à chaque déploiement, sans rien saisir.
   Pour une autre version : `LATEST_VERSION=… LATEST_SHA256=… LATEST_SIG=… npm run deploy:cf -- <domaine> --announce`,
   ou les trois champs « Annonce » de l'action GitHub. Les plugins vérifient la signature avec la clé publique de l'auteur : un relais ne
   peut pas annoncer une fausse version. Ils ne téléchargent rien. Sans ces variables, la route répond 404.
   Relais Node : `RELAY_LATEST_VERSION`, `RELAY_LATEST_SHA256` et `RELAY_LATEST_SIG`.
   Avec `GET /v1/relay` (ci-dessous), seules routes HTTP hors salons : elles permettent de savoir qu'une adresse est
   un relais WingPulse, ce qu'un essai de jonction montre déjà.

6. **Version du relais** : `GET https://<domaine>/v1/relay` répond toujours `{"relay":"x.y.z","protocol":1}` (version
   du code de `relay/`, `RELAY_VERSION` dans `core/src/relay.ts`, sans réglage). `npm run relay:test -- <domaine>`
   l'affiche en premier. Pas de réponse (404) : relais d'avant la 0.2.0, à redéployer.

Les messages WebSocket entrants comptent 1 requête pour 20. Un groupe de 10 joueurs pendant 3 h fait donc environ
1 800 requêtes.

## Juridiction

`jurisdiction("eu")` ne s'applique qu'à l'exécution et au stockage du Durable Object : ni à l'edge, ni aux journaux
de Cloudflare. Son nom n'est pas utilisé ici : la disponibilité en offre gratuite n'est pas documentée. C'est à
décider par l'org.

## Tests

`npm test` lance `test/salon.test.ts` sous Node, avec un faux runtime Hibernation. Ce test couvre :
- la création, l'admission, la diffusion et l'exclusion ;
- l'état reconstruit après déchargement ;
- le remplacement d'un socket ;
- l'oubli du salon après le dernier socket.

**Essai dans le vrai runtime** (workerd, en local, sans compte ni réseau ; fait le 28/11 avec wrangler 4.169.0) :

```powershell
npm run relay:cf
```

puis, dans un autre terminal :

```powershell
npm run relay:test -- 127.0.0.1:8788
```

Le script fait jouer trois vrais moteurs du plugin. Résultat du 28/11 : tout passe.
- Création du salon, salle d'attente, présentation, admission.
- Au sol (santé 0), renfort et « J'arrive ».
- Exclusion (code 4001) et nouvelle clé.
- Poignée de main incomplète refusée.

Refus du Worker vérifiés à la main :
- 404 hors de `/v1/<32 hexa>` ou avec une requête ;
- 400 sans WebSocket ou sans sous-protocole ;
- 403 pour un salon inconnu sans `create`.

**Essai en ligne** (relais déployé, toujours en `wss://`) : `npm run relay:test -- relais.mon-org.example`.

**Pas couvert** : un vrai déchargement d'hibernation dans workerd. On ne sait pas le provoquer en local ; le test
sous Node le simule.
