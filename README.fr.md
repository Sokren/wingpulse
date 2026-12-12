# WingPulse

*English: [README.md](README.md)*

WingPulse est un plugin de l'appli SC Telemetry Deck pour Star Citizen. Chaque joueur partage **ses propres**
vitaux (santé en paliers, posture dont « au sol ») avec les alliés de son groupe, à travers un relais **chiffré de
bout en bout**. Le médecin de l'org voit qui a besoin de lui.

- Les demandes de médecin et de renfort sont toujours manuelles.
- Jamais de position, de cible, de vaisseau ni d'action à distance.
- Le plugin lit seulement tes données, en lecture seule, à travers l'appli.

> This is an unofficial Star Citizen fan site, not affiliated with the Cloud Imperium group of companies. All content
> on this site not authored by its host or users are property of their respective owners.
>
> Ceci est un site de fan non officiel de Star Citizen, non affilié au groupe Cloud Imperium. Tout contenu de ce site
> qui n'est pas écrit par son auteur ou ses utilisateurs appartient à ses propriétaires respectifs.
>
> Site officiel de Star Citizen : [robertsspaceindustries.com](https://robertsspaceindustries.com)

## Sommaire

- [Fourni tel quel](#fourni-tel-quel)
- [Ce que WingPulse ne protège pas](#ce-que-wingpulse-ne-protège-pas)
- [Pour les joueurs](#pour-les-joueurs)
  - [Prérequis](#prérequis)
  - [Installer le plugin](#installer-le-plugin)
  - [Touches Stream Deck](#touches-stream-deck)
- [Pour les chefs de groupe](#pour-les-chefs-de-groupe)
- [Pour les orgs : héberger un relais](#pour-les-orgs--héberger-un-relais)
- [Pour les développeurs](#pour-les-développeurs)
- [Licence](#licence)

## Fourni tel quel

WingPulse est fourni tel quel, sans garantie ([MPL 2.0](LICENSE)). L'auteur n'héberge aucun relais pour les orgs et
ne garantit aucun support. Chaque org héberge son relais comme elle le veut et en répond.

Si besoin, tu peux quand même signaler un bug ou proposer une idée dans les
[issues](https://github.com/Sokren/wingpulse/issues), ou poser une question dans les
[discussions](https://github.com/Sokren/wingpulse/discussions).

## Ce que WingPulse ne protège pas

- **Les métadonnées** : l'hébergeur du relais voit ton adresse IP, tes heures de connexion et la taille du groupe.
  Il en répond selon la loi de son pays (en Europe, il est **responsable de ce traitement** au sens du RGPD).
  L'auteur de WingPulse ne reçoit aucune donnée.
- **Le passé** : un joueur exclu peut relire ce qu'il avait déjà reçu.
- **Les mensonges** : un membre peut annoncer de fausses valeurs sur lui-même. Chaque trame est signée : on sait qui a
  menti, sans pouvoir l'en empêcher.
- **Les versions modifiées** : le format fixe bloque les modifications maladroites, pas un tricheur déterminé. **Ce
  n'est pas un anti-triche.**

## Pour les joueurs

### Prérequis

- L'appli SC Telemetry Deck **0.4.0 ou plus**.
- Sa version portable (elle contient Node), ou Node 24 ou plus installé sur ton PC.

### Installer le plugin

1. Télécharge `WingPulse-<version>.zip` depuis la page **Releases** du dépôt.
1. Vérifie son empreinte avec celle des notes de version. Dans PowerShell, dans le dossier du zip :

   ```powershell
   Get-FileHash WingPulse-<version>.zip -Algorithm SHA256
   ```

1. Ferme l'appli.
1. À côté du lanceur de l'appli, crée un dossier `plugins` s'il n'existe pas.
1. Copie le dossier `WingPulse` du zip dans `plugins`. Tu obtiens `plugins\WingPulse\plugin.json`.
1. Lance l'appli, onglet **Plugins** : WingPulse apparaît. Lis ce qu'il demande, puis active-le.
1. Ouvre son onglet : crée un groupe (chef) ou colle le lien d'invitation reçu.

Le plugin vérifie chaque jour s'il existe une nouvelle version, sur le relais de ton groupe. Il ne télécharge rien.
Il n'affiche que les annonces signées par l'auteur.

### Touches Stream Deck

L'extension Stream Deck, facultative, ajoute des touches médecin, renfort et présence, et une molette pour les
demandes sur un Stream Deck +.

1. Double-clique `WingPulse-StreamDeck-<version>.streamDeckPlugin` pour l'installer dans Stream Deck.
1. Dans SC Telemetry Deck, crée un jeton externe et coche **Interroger WingPulse**.
1. Glisse une touche WingPulse sur ton Stream Deck, puis colle le jeton dans ses réglages. Toutes les touches le
   partagent.

Appuie sur une touche pour demander un médecin ou du renfort. Tiens-la 1 seconde pour annuler ta demande : une barre
se remplit en bas de la touche.

> **Remarque :** Stream Deck efface les réglages d'une extension quand tu la réinstalles. Après avoir installé une
> nouvelle version de l'extension, colle de nouveau le jeton.

## Pour les chefs de groupe

Pour créer un groupe, il te faut l'adresse d'un relais, par exemple `relais.mon-org.fr`. Ton org te la donne.
Les joueurs n'ont rien à saisir : l'adresse est dans le lien d'invitation.

## Pour les orgs : héberger un relais

Le relais transmet les trames chiffrées du groupe sans pouvoir les lire. Il ne stocke rien et n'écrit aucun journal.

- **Cloudflare** (conseillé) : [guide pas à pas](docs/guides/relais-cloudflare.fr.md), avec une installation guidée
  (`npm run install:relay`).
- **VPS** (Docker et Caddy) ou PC du chef : [relay/node/DEPLOIEMENT.md](relay/node/DEPLOIEMENT.md).

## Pour les développeurs

| Dossier | Rôle |
|---|---|
| `core/` | Protocole v1 en TypeScript pur (WebCrypto et `Uint8Array`, aucune API Node ni Cloudflare) |
| `relay/node/` | Relais pour un VPS ou le PC du chef (`ws`, TLS) |
| `relay/cloudflare/` | Relais Cloudflare (Worker et Durable Object en Hibernation, aucun journal) |
| `plugin/` | Plugin de l'appli : flux de l'appli, moteur du groupe, page locale |
| `streamdeck/` | Extension Stream Deck : touches médecin, renfort et présence |
| `docs/spec/` | Spec du protocole, architecture, vecteurs de test |
| `docs/guides/` | Guides pas à pas FR / EN |
| `tools/` | Vecteurs, empaquetage, installation, déploiement et essai du relais |

Commandes (Node 24 ou plus) :

```sh
npm install
npm test            # core, relais, plugin, extension, outils
npm run typecheck   # tsc strict
npm run vectors    # régénère les vecteurs de test, puis relance npm test
npm run relay       # relais local (127.0.0.1:8787)
npm run plugin:zip  # paquet du plugin
```

## Licence

[MPL 2.0](LICENSE). La licence ne couvre pas le nom « WingPulse » : une version modifiée doit porter un autre nom.

**Logo et icônes :** © Sokren, tous droits réservés. Ils ne sont pas couverts par la licence du projet : on ne peut pas les réutiliser, y compris dans un fork (mets ta propre icône). Cela concerne `assets/icone/` (`wingpulse-formation.svg`, `wingpulse-petit.svg`), `plugin/ui/logo.svg`, `plugin/ui/favicon.svg` et les icônes de l'extension Stream Deck tirées du logo (`imgs/plugin*.png`, `imgs/category*.png`, `ui/logo.svg` du paquet, fabriquées par `tools/package-streamdeck.mjs`).
