# Héberger le relais WingPulse sur Cloudflare : guide pas à pas

*English version: [relais-cloudflare.en.md](relais-cloudflare.en.md)*

Ce guide s'adresse à **la personne de l'org** qui héberge le relais de son groupe. Compte une demi-heure la première
fois. Tu n'as pas besoin de savoir programmer, mais tu vas taper quelques commandes.

Le relais transmet les trames du groupe sans pouvoir les lire : elles sont chiffrées de bout en bout. Il ne stocke
rien et n'écrit aucun journal. C'est **ton** relais, sur **ton** compte et **ton** domaine : l'auteur de WingPulse
n'y a aucun accès. WingPulse est fourni tel quel, sans hébergement ni support : ton org gère son relais et en répond.

## Le plus rapide : l'installation guidée

Une fois le compte créé et le domaine actif chez Cloudflare (étapes 1 et 2), et les outils installés (étapes 3 et 4),
une seule commande fait le reste en posant les questions une à une. Lance-la **dans le dossier `wingpulse`** :

```sh
npm run install:relay
```

Elle demande d'abord la langue : `1` pour l'anglais (par défaut), `2` pour le français.

Elle vérifie le PC et le domaine, relie ton compte (le navigateur s'ouvre), déploie le relais, crée la règle de
limitation de débit (elle te demande un jeton Cloudflare et t'explique comment le créer ; il n'est écrit nulle
part), attend le certificat, fait jouer un groupe de test et te donne l'adresse à transmettre au chef.

- Vérifier sans rien déployer : `npm run install:relay -- relais.mon-org.fr --check`
- Relais déjà déployé, seulement la limitation de débit : `npm run install:relay -- relais.mon-org.fr --rate-limit-only`
- Sans la question de langue : ajoute `--fr` ou `--en`.

Le détail de chaque étape suit, pour comprendre ou pour tout faire à la main.

## Ce qu'il te faut

| Quoi | Pourquoi | Coût |
|---|---|---|
| Un compte Cloudflare | Héberge le relais | Gratuit (offre payante conseillée plus tard, étape 7) |
| Un nom de domaine à l'org (par ex. `mon-org.fr`) | Le relais aura une adresse à toi, jamais une adresse publique Cloudflare | Quelques euros par an chez un registraire |
| Un PC sous Windows, macOS ou Linux | Pour lancer le déploiement | — |
| Le code de WingPulse | Il est public sur GitHub : l'étape 4 le récupère | Gratuit |

## Étape 1 : créer le compte Cloudflare

1. Va sur [dash.cloudflare.com/sign-up](https://dash.cloudflare.com/sign-up) et crée un compte.
2. Confirme ton adresse e-mail.
3. Active la double authentification : *My Profile* → *Authentication* → *Two-Factor Authentication*. Ce compte
   contrôle le relais de ton groupe : protège-le.

## Étape 2 : mettre le domaine de l'org sur Cloudflare

Le relais doit avoir une adresse sur ton domaine, par exemple `relais.mon-org.fr`. Pour ça, Cloudflare doit gérer
le domaine.

1. Dans le tableau de bord : *Add a domain* (ou *Ajouter un domaine*), saisis `mon-org.fr`, choisis l'offre
   **Free**.
2. Cloudflare reprend les enregistrements DNS existants. Vérifie-les, puis continue.
3. Cloudflare te donne **deux serveurs de noms** (par ex. `ada.ns.cloudflare.com` et `bob.ns.cloudflare.com`).
   Chez ton registraire (là où tu as acheté le domaine), remplace les serveurs de noms actuels par ces deux-là.
4. Attends que Cloudflare affiche le domaine comme **Active** (de quelques minutes à 24 h). Un e-mail te prévient.

Choisis maintenant le nom du relais : un sous-domaine qui n'existe pas encore, par exemple `relais.mon-org.fr`.
**Ne le crée pas** dans le DNS : le déploiement le fait tout seul (étape 5).

## Étape 3 : installer les outils sur ton PC

1. **Node.js 24 ou plus** : télécharge la version LTS sur [nodejs.org](https://nodejs.org) et installe-la avec les
   options par défaut.
2. **Git** (facultatif, seulement si tu préfères cloner le dépôt) : [git-scm.com/downloads](https://git-scm.com/downloads),
   options par défaut.
3. Ouvre un terminal (Windows : *PowerShell* ; macOS : *Terminal*) et vérifie :

```sh
node --version
```

Elle doit afficher `v24` ou plus.

## Étape 4 : récupérer le code

Prends une version publiée : elle est testée, et ses notes de version la décrivent.

1. Sur la page **Releases** du dépôt, télécharge **Source code (zip)** de la dernière version.
1. Dézippe-le là où tu veux garder le code (par exemple tes Documents), et renomme le dossier `wingpulse`.
1. Dans le terminal, place-toi dans ce dossier, puis :

   ```sh
   npm install
   ```

Avec Git, tu peux aussi cloner le dépôt et passer sur la dernière version (remplace `v0.2.1` par celle-ci) :

```sh
git clone https://github.com/Sokren/wingpulse.git
cd wingpulse
git checkout v0.2.1
npm install
```

`npm install` télécharge les outils nécessaires, dont `wrangler`, l'outil de Cloudflare. Ça prend une minute.

**Toutes les commandes de la suite se lancent dans ce dossier `wingpulse`.** Si tu rouvres un terminal plus tard,
reviens-y d'abord, par exemple `cd $HOME\Documents\wingpulse` (PowerShell). Hors de ce dossier, `npm` répond
« Could not read package.json ».

## Étape 5 : déployer le relais

1. Relie l'outil à ton compte Cloudflare (une seule fois) :

```sh
npx wrangler login
```

   Ton navigateur s'ouvre : connecte-toi à Cloudflare et clique **Allow**.

2. Vérifie d'abord sans rien déployer (remplace par ton nom de relais) :

```sh
npm run deploy:cf -- relais.mon-org.fr --check
```

   Le message se termine par « Essai réussi ».

3. Déploie pour de vrai :

```sh
npm run deploy:cf -- relais.mon-org.fr
```

   À la fin : « Relais déployé : wss://relais.mon-org.fr/v1/… ». Cloudflare a créé le sous-domaine et son
   certificat. Le premier accès peut prendre quelques minutes, le temps que le certificat soit prêt.

Ce que le script garantit : jamais d'adresse `*.workers.dev`, aucun journal (*Logs*, *Traces*, *Logpush* coupés).
Ton domaine n'est écrit dans aucun fichier du dépôt.

## Étape 6 : limiter le débit (5 minutes, à ne pas sauter)

Sans limite, n'importe qui connaît l'adresse du relais peut le saturer.

1. Tableau de bord → ton domaine → *Security* → *Security rules* → *Create rule* → *Rate limiting rules*
   (sur un ancien tableau de bord : *Security* → *WAF* → *Rate limiting rules*).
2. Nom : `Relais WingPulse`.
3. *If incoming requests match* : *Hostname* **equals** `relais.mon-org.fr`.
4. *With the same characteristics* : **IP**.
5. *When rate exceeds* : **10** requests per **10 seconds**.
6. *Then take action* : **Block**, pendant **10 seconds**.
7. *Deploy*.

L'offre gratuite n'autorise qu'une règle de ce type : c'est celle-ci. Rejoindre le groupe coûte une requête ; les
trames passent ensuite par la connexion déjà ouverte, sans compter.

## Étape 7 : choisir l'offre

- **Gratuite** : 100 000 requêtes par jour, largement assez pour un groupe (10 joueurs pendant 3 h ≈ 1 800 requêtes).
  Au-delà, le relais **s'arrête net** jusqu'au lendemain. Quelqu'un de malveillant qui connaît l'adresse peut épuiser
  ce quota exprès.
- **Workers Paid** (5 $/mois) : à prendre dès que l'adresse du relais circule hors d'un petit cercle de confiance.
  *Workers & Pages* → *Plans*.

## Étape 8 : vérifier avec un vrai groupe de test

Depuis le dossier `wingpulse` :

```sh
npm run relay:test -- relais.mon-org.fr
```

Le script fait jouer trois joueurs simulés contre ton relais (création du groupe, salle d'attente, admission,
demandes, exclusion). Tout doit passer.

## Étape 9 : l'utiliser dans le plugin

Dans la page WingPulse de l'appli, le chef crée le groupe avec l'adresse du relais :
`relais.mon-org.fr` (sans `https://` ni `wss://`). Les joueurs n'ont rien à saisir : l'adresse est dans le lien
d'invitation.

## Plus tard

**Mettre à jour le relais** (nouvelle version de WingPulse) : télécharge **Source code (zip)** de la nouvelle
version (étape 4) et dézippe-le dans un nouveau dossier. Dans ce dossier :

```sh
npm install
npm run deploy:cf -- relais.mon-org.fr
```

Avec Git : `git fetch --tags`, `git checkout v<version>`, `npm install`, puis la même commande `deploy:cf`.

**Connaître la version de ton relais** : ouvre `https://relais.mon-org.fr/v1/relay` dans un navigateur. Il répond
par exemple `{"relay":"0.3.0","protocol":1}`. `npm run relay:test` l'affiche aussi en premier, avec la version du
plugin que ton relais annonce. Une page « 404 » : ton relais date d'avant la 0.2.0, mets-le à jour.

**Version du plugin annoncée** : tes joueurs voient « ⬆ x.y.z » dans leur page quand une nouvelle version existe. Rien
n'est téléchargé automatiquement. Chaque version du code contient l'annonce signée par l'auteur
(`docs/releases/latest.json`) : chaque déploiement l'annonce tout seul, et le plugin refuse toute annonce que l'auteur
n'a pas signée. Donne à tes joueurs le zip de cette version.

Pour annoncer une version sans mettre à jour le code, copie les trois valeurs `LATEST_VERSION`, `LATEST_SHA256` et
`LATEST_SIG` de ses notes de version, puis redéploie avec elles. Dans PowerShell :

```powershell
$env:LATEST_VERSION = "<version>"; $env:LATEST_SHA256 = "<empreinte>"; $env:LATEST_SIG = "<signature>"
npm run deploy:cf -- relais.mon-org.fr --announce
```

Sous macOS ou Linux : `LATEST_VERSION=<version> LATEST_SHA256=<empreinte> LATEST_SIG=<signature> npm run deploy:cf -- relais.mon-org.fr --announce`.

**Arrêter le relais** pour de bon :

```sh
cd relay/cloudflare
npx wrangler delete --name wingpulse-relay
```

Supprime ensuite le sous-domaine dans *DNS → Records* s'il reste.

## En cas de problème

| Symptôme | Cause probable | Que faire |
|---|---|---|
| « Domaine du relais attendu » | Adresse mal écrite | Seulement le nom : `relais.mon-org.fr`, sans `https://` ni `/` |
| « Jamais d'adresse workers.dev » | Tu as donné une adresse `*.workers.dev` | Utilise un sous-domaine de **ton** domaine |
| `wrangler` demande de se connecter | Pas encore relié au compte | `npx wrangler login` |
| Erreur sur la zone ou le domaine au déploiement | Le domaine n'est pas encore *Active* sur Cloudflare, ou il est sur un autre compte | Attends l'activation (étape 2) ; vérifie que tu es connecté au bon compte |
| Le plugin n'arrive pas à se connecter juste après | Certificat en cours de création | Attends quelques minutes |
| Le relais refuse tout d'un coup en fin de journée | Quota gratuit épuisé | Passe en *Workers Paid* (étape 7) ; vérifie la limitation de débit (étape 6) |
| `npm` ou `node` introuvable | Outils pas installés, ou terminal ouvert avant l'installation | Refais l'étape 3, puis ouvre un nouveau terminal |
| `npm error ... Could not read package.json` | Le terminal n'est pas dans le dossier `wingpulse` | `cd` vers le dossier `wingpulse` (étape 4), puis relance |

Pour aller plus loin (fonctionnement interne, hibernation, juridiction) : `relay/cloudflare/DEPLOIEMENT.md`. Pour
un VPS plutôt que Cloudflare : [relay/node/DEPLOIEMENT.md](../../relay/node/DEPLOIEMENT.md).
