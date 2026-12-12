# Architecture — v1 (brouillon 1, 28/11/2026)

*S'appuie sur la spec (`protocole-v1.md`, brouillon 2), le modèle de menace et le système de plugins de l'appli SC
Telemetry Deck tel qu'il est dans le worktree `feat/plugins-securite` le 28/11 (lu sans rien modifier ; références
`fichier:ligne` relatives à ce worktree, susceptibles de bouger). Aucune ligne de code réseau n'est écrite à ce stade.*

## 1. Vue d'ensemble

```
 PC de chaque joueur                                                   Hébergé par l'org
┌──────────────────────────────────────────────────────────────┐      ┌──────────────────────┐
│ Star Citizen ──gRPC 127.0.0.1:2942──▶ Appli SC Telemetry Deck│      │ Relais (aveugle)     │
│                                        │ SSE /api/v1/events  │      │  Cloudflare Worker+DO│
│                                        │ jeton plugin minimal│      │  ou Node `ws` (VPS)  │
│                                        ▼                     │ wss  │                      │
│   Plugin WingPulse (processus Node lancé par l'appli) ──────────────▶│ salle d'attente,     │
│    • core : paliers, présence, trames, crypto (pur, testé)   │◀──────│ routage, exclusion   │
│    • client relais (WebSocket sortant)                       │      └──────────────────────┘
│    • serveur UI local   127.0.0.1:<p1>  ◀── navigateur       │
│    • serveur overlay    127.0.0.1:<p2>  ◀── source OBS       │
└──────────────────────────────────────────────────────────────┘
```

Trois livrables, trois dossiers d'un même dépôt privé :

| Livrable | Rôle | Dépendances |
|---|---|---|
| `core/` | Code **pur**, sans entrée-sortie : format des 4 messages, HKDF, Ed25519, X25519, AES-GCM, règles de réception, paliers, présence. Le récepteur et le relais de référence de `tools/vecteurs/` y migrent. | `node:crypto` seulement |
| `plugin/` | Le plugin de l'appli : lit l'état du jeu, émet, reçoit, sert l'interface et l'overlay. | aucune (Node ≥ 24 : `fetch`, `WebSocket` client, `node:http`) |
| `relay/` | `relay-core` (pur, routage et règles du §8 de la spec) + deux adaptateurs : `cloudflare/` (Worker + Durable Object) et `node/` (VPS). | Cloudflare : aucune. Node : `ws`, version figée |

## 2. Le plugin dans l'appli

**Installation** : un dossier `plugins/<id>/` posé à la main à côté de l'appli (ou via `SCTD_PLUGINS_DIR`), puis
« Activer » dans ⚙ Options → Plugins (`src/web/server.ts:24-25`, `examples/plugins/README.md:3-4`). Il n'est **jamais
livré** avec l'appli. Toute modification d'un fichier change son empreinte : l'appli l'arrête et il faut le réactiver
(`src/web/plugins/manager.ts:161-188`). C'est voulu : une mise à jour se voit.

**Manifeste** (`plugin.json`, champs d'après `src/web/plugins/manifest.ts:17-29`) :

```json
{
  "name": "WingPulse",
  "version": "0.1.0",
  "access": "read",
  "rights": ["read.character", "read.events"],
  "run": { "exec": "node", "args": ["main.mjs"] }
}
```

- `access: "read"` + `rights` explicites : le jeton ne reçoit **que** ces deux droits, et **aucune** route
  d'action ne passe (`src/web/rights.ts:27-32`, `manager.ts:253-255`, `http.ts:144-151`).
- Pas de `read.telemetry` (sections brutes), pas de `views`.
- **Plus de `read.ship`** depuis le retrait de la coque (28/11) : le module ne voit plus du tout les voyants du
  vaisseau (missile, impact, proximité). Le besoin d'un droit plus étroit que `read.ship` disparaît pour ce module.
- Contrat minimum de l'appli : **1.16.0** (champ `condition` depuis 1.15.0, voir §3 ; port de la page choisi par l'appli, `"page": {}` et `SC_TELEMETRY_PAGE_PORT`, depuis 1.16.0).

**Lancement par l'appli** (`manager.ts:385-408`) : `node --permission --allow-fs-read=<dossier>
--allow-fs-write=<dossier>\data main.mjs`, sans shell, sans enfant, avec seulement `SC_TELEMETRY_URL`,
`SC_TELEMETRY_TOKEN`, `SC_TELEMETRY_PLUGIN_DIR`, `SC_TELEMETRY_DATA_DIR` et `SC_TELEMETRY_LANG`. Le jeton change à
chaque lancement et n'est valable que depuis le PC. Le réseau sortant est libre, donc le WebSocket vers le relais
fonctionne. Code de sortie 0 = arrêt voulu ; sinon, relance après 2 s, abandon après 3 plantages en 60 s.

## 3. Entrées : du jeu aux paliers

Une seule source : le flux **SSE** `GET /api/v1/events`, avec le jeton dans l'en-tête `Authorization` (`app.ts:258-272`,
`src/web/events.ts`). L'appli n'envoie que les changements, au plus toutes les 250 ms, avec un `ping` toutes les 15 s.
Le plugin garde le dernier état et en tire, **toutes les 3 s**, les champs de la trame :

| Champ | Source dans l'appli | Calcul dans `core/` |
|---|---|---|
| `health` | `state.vitals[id=health].percent` | paliers et hystérésis (spec §5.1) |
| `locomotion` | `state.character.locomotion` (`seated` / `on_foot` / `eva` / `unknown`) | `unknown` → `0xFF` |
| `locomotion` = 3 (au sol) et `health` = 0 (au sol ou mort) | `state.character.condition` (`alive` / `downed` / `dead` / `unknown`), contrat 1.15.0 | `downed`, ou santé à 0 sans `dead` → posture 3 et santé 0 ; `dead` → santé 0, posture du moment |
| `presence` | variations de `locomotion`, `seat` et des vitaux | 30 min sans variation → pause ; reprise par un geste ou un changement de posture (sauf vers « au sol ») ; jamais avec une demande ouverte |

- « Au sol » et mort : l'appli expose depuis le contrat 1.15.0 (`feat/plugins-securite` 1207ee6, pas encore poussé)
  `condition` et `conditionLabel` dans `GET /api/v1/character` et `state.character` du SSE, droit `read.character`.
  Calcul côté appli : `downed` / `dead` viennent de `ACTOR_DOWNED` / `ACTOR_DEAD`, `alive` de `ACTOR_SPAWN` /
  `ACTOR_RESPAWN` ; en secours, santé à 0 → `dead`, santé qui remonte d'au moins 5 points → `alive`. Le module ne
  lit que `condition` (jamais `conditionLabel`, texte libre). Il ne fait pas son propre calcul.
- Rien d'autre n'est lu, même si l'appli le fournit. Une **liste blanche dans `core/`** construit la trame champ par
  champ ; aucun objet de l'appli n'est recopié tel quel.

## 4. Interface : un serveur local propre au plugin

Les vues 🧩 de l'appli ne peuvent afficher que ses propres données et ne renvoient pas les clics au plugin
(`src/web/view.ts:10-27`). Le plugin sert donc **sa propre page**, comme le plugin de test `plugins/boutons`
(`main.mjs:12`, `118`) :

- **Serveur UI** sur `127.0.0.1:<p1>` : vue groupe, « Ce que je partage », créer / rejoindre, salle d'attente du
  chef. Mêmes défenses que l'appli, plus deux autres, parce que c'est le premier endroit où arrive du texte venu
  d'autres machines :
  - `Host` strict (`localhost` ou IP littérale), aucun en-tête CORS, écoute en boucle locale seulement ;
  - **CSP stricte** : `default-src 'self'; script-src 'self'; object-src 'none'; frame-ancestors 'none'` ; tout
    s'affiche avec `textContent`, et le lint interdit `innerHTML` avec une variable ;
  - toute requête qui modifie l'état (accepter, exclure, demande de médecin…) exige un **en-tête personnalisé**.
    Une page tierce ne peut pas l'envoyer sans pré-vérification CORS, que le serveur refuse. Le flux vers la page
    (SSE ou WebSocket local) vérifie `Origin`.
- **Serveur overlay** sur un **autre port** `127.0.0.1:<p2>` : une seule page en lecture, qui ne détient **aucun**
  jeton ni clé. Il sert seulement des données déjà publiques : le streamer, plus les alliés qui ont accepté, avec
  60 s de retard. L'URL OBS ne contient donc aucun secret.
- L'appli n'intègre pas cette page. Le plugin écrit son adresse dans son journal, visible dans l'appli. **[ouvert]**
  Comment le joueur l'ouvre (lien affiché par l'appli ? raccourci ?).
- **Touches Stream Deck** (« Je suis là », appeler un médecin) : le plugin Stream Deck ne doit dépendre en rien de ce
  module. **[ouvert]** Une touche générique « requête HTTP locale » côté Stream Deck, ou rien en v1.

## 5. Le cœur : états et flux

**Clés en mémoire seulement**, dans le processus du plugin : `s`, `k_grp`, les clés Ed25519 et X25519. Rien n'est
écrit dans `data/`, sauf des préférences sans secret (rôle choisi, langue). L'overlay est décoché par défaut et remis
à zéro à chaque groupe, même s'il est enregistré.

**Machine d'état du membre** :

```
 hors groupe ──lien collé──▶ jonction ──preuve OK──▶ en attente ──remise de clé──▶ membre (émet toutes les 3 s)
      ▲                         │ refus                   │ refusé / exclu              │ exclu / quitter
      └─────────────────────────┴─────────────────────────┴─────────────────────────────┘
```

**Le chef**, en plus : création du salon, file de la salle d'attente, ordres au relais (`kind` 2), remises de clé
(`kind` 3, étalées à 4 par seconde) et passage à l'époque suivante à chaque exclusion.

**Reconnexion** : en cas de coupure, le client se reconnecte avec la même `sender_pub` (délai croissant, plafonné à
30 s). Comme il était déjà admis, le relais le remet tel quel ; il garde sa clé de groupe s'il n'a rien manqué.
S'il revient avec une époque dépassée, le chef voit ses trames périmées et lui renvoie la clé (tranché le 28/11,
spec §7 « Retour après coupure ») : pas de message de demande.

## 6. Le relais

- `relay-core` : la machine d'état du salon (spec §3 et §8), **pure**, alimentée par des événements (jonction,
  message, horloge). Elle est testée avec les mêmes vecteurs que le relais de référence (R01 à R28). **Faite le
  28/11 dans `core/src/relay.ts`**, avec `snapshot()` / restauration pour l'Hibernation.
- `cloudflare/` : **fait le 28/11** (`relay/cloudflare`). Le Worker contrôle chemin et poignée de main (sans
  secret : la preuve ne peut être vérifiée que par le salon, qui seul connaît `relay_auth`), puis un DO par salon
  (`idFromName(room_id)`), API WebSocket Hibernation, aucun `ctx.storage`, aucun `console.log`. L'état du salon est
  copié dans la pièce jointe de chaque socket ouvert (16 Ko au plus, vérifié dans la doc Cloudflare) : un seul socket
  suffit pour le reconstruire au réveil. Salon oublié au départ du dernier socket ; bannis plafonnés à 100. Testé
  sous Node avec un faux runtime ; essayé dans workerd (`wrangler dev`, 28/11) avec trois vrais moteurs du plugin : tout passe. Une vraie hibernation n'a
  pas été provoquée. Voir
  `relay/cloudflare/DEPLOIEMENT.md`.
- **Page du plugin dans l'appli (28/11, option A)** : la page locale n'accepte d'être affichée dans un cadre que par
  l'origine de l'appli tirée de `SC_TELEMETRY_URL` (adresse de la machine seulement) ; ailleurs, `frame-ancestors
  'none'`. Le manifeste déclare `page: { port }`. L'onglet 🧩 qui l'affiche est à faire côté appli (demande envoyée à
  la session qui gère les plugins) ; PC seulement.
- `node/` : un serveur `ws` derrière Caddy (TLS), une `Map` de salons en mémoire, journaux d'accès coupés. **Fait le
  28/11** (`relay/node`) : écoute sur 127.0.0.1 par défaut, `maxPayload` 200, pas de compression, 200 salons au
  plus, salon vide oublié après 15 min, une seule ligne écrite au démarrage. Testé de bout en bout en local.
  **Transport** : TLS 1.3 intégré (`RELAY_TLS_CERT` / `RELAY_TLS_KEY`) ou Caddy devant ; clair refusé hors boucle
  locale ; clients en `wss://` seulement (`relayUrl` dans `core/`). Voir `relay/node/DEPLOIEMENT.md`.
- Un seul jeu de vecteurs, deux adaptateurs : la CI échoue si l'un des deux s'écarte.

## 7. Tests et CI (avant la première op)

1. `core/` et `relay-core` : vecteurs de `docs/spec/vecteurs-v1.json`. Tout écart d'un octet casse le build.
2. Un test de **liste blanche** : une trame construite à partir d'un état de l'appli qui contient `misl`,
   `uec_balance` et `altitude` doit sortir identique à celle construite sans eux.
3. Le serveur UI : refus d'un `Host` étranger, absence d'en-tête CORS, refus d'un POST sans l'en-tête personnalisé,
   CSP présente.
4. Un test d'intégration local : appli simulée (SSE) → 3 plugins → relais Node, avec admission, exclusion et retour
   de l'exclu.

## 8. Constats sur l'appli à traiter dans son dépôt (étape 6, sans nommer ce projet)

- **Aucune CSP** n'est envoyée par l'appli (`src/web/http.ts`, aucune trace).
- ~~Droit de lecture trop large (`read.ship`)~~ : sans objet depuis le retrait de la coque (28/11), le module ne
  demande plus `read.ship`. Signalé à la session des droits.
- **Droits des jetons (réponse de la session des droits, 28/11, `feat/plugins-securite` d181908)** :
  - le flux SSE ne transmet déjà que ce que le jeton peut lire (tests `rights-events` / `rights-routes`) ;
  - `actions.dangerous` au niveau `pilot` est un **choix assumé** (24/11), pas un écart : seules les actions
    protégées (éjection, autodestruction, déverrouillage) demandent `pilot_full`. Ce module est au niveau `read` ;
  - `GET /api/v1/access/me` existe (`kind`, `level`, `custom`, `rev`, `can`) : le module l'appelle au démarrage et
    **refuse de tourner** s'il a plus que `read` et ses droits demandés.
- **Quel Node lance le plugin** : celui de l'appli en mode portable, sinon `node` du PATH quand l'appli est un `.exe`
  unique (`src/web/plugins/find.ts:30-35`). Le module exige Node ≥ 24, comme l'appli (client `WebSocket`, X25519) : il doit
  vérifier sa version au démarrage et s'arrêter proprement (code 0) avec un message clair sinon.

## 9. Points ouverts

1. Ouverture de la page du plugin par le joueur (§4).
2. Touches Stream Deck sans dépendance (§4).
3. L'appli transmet-elle `ACTOR_DOWNED` et `ACTOR_DEAD` à un plugin (§3) ? (Température et coque retirées le 28/11.)
4. Reprise après une coupure qui a fait manquer un changement de clé (§5).
5. ~~État du salon Cloudflare face à l'hibernation~~ : pièces jointes de tous les sockets, salon oublié au départ du dernier (28/11, §6).
6. Version de Node disponible chez les joueurs (§8).
