# Charte — WingPulse (02/12/2026)

[English](#english) · [Français](#français)

## English

WingPulse is an **unofficial community tool** for Star Citizen. It is not affiliated with or endorsed by Cloud Imperium
Games. It lets each player share **their own** vitals, in coarse tiers, with the allies in their group, so the medic
can see who needs help.

**Contents**

- [1. What WingPulse will never do](#1-what-wingpulse-will-never-do)
- [2. What WingPulse does](#2-what-wingpulse-does)
- [Under consideration (not decided, not in v1)](#under-consideration-not-decided-not-in-v1)
- [3. What WingPulse does not protect](#3-what-wingpulse-does-not-protect)
- [4. The name, modified versions](#4-the-name-modified-versions)

### 1. What WingPulse will never do

- **No combat signal**: no damage taken, no missile or proximity warning, no weapons, no countermeasures, no shield
  faces. Not as an option, not off by default, not "for PvE".
- **No location, for now**: no position, zone, system, planet, altitude, speed or heading, nor anything that would let
  someone guess it. If the game's API ever provides a location, WingPulse may show it, after prior notice in this charter.
- **No in-game action**: nothing is triggered remotely, not even lights or emotes. The tool reads; it never acts.
- **No keyboard or mouse reading**, no system hook, no reading of the game's memory or files. The only source is the
  game's local API, read through the SC Telemetry Deck app with a read-only token.
- **No automatic alert**: a medic or backup request is sent only when the player presses the button.
- **No history**: nothing is recorded, neither on your PC nor on the relay.
- **No service run by the author**: no server, no account, no usage statistics. The relay is hosted by someone in
  the group.
- **No public group**, no directory. One group per op, 24 players at most.
- **No automatic port opening** (UPnP).

### 2. What WingPulse does

Every 3 seconds, your client sends one fixed-size, end-to-end encrypted frame that the relay cannot read. It contains
only:

| Data | Precision | Verified in game |
|---|---|---|
| Health | 6 values: 0/5 (downed or dead), then 1/5 to 5/5 in 20 % steps | yes (12/02) |
| Stance | seated, on foot, EVA, downed (when the game reports it, which it does not always do) | yes (downed and death on 11/28; seated, on foot, EVA on 12/07) |
| Presence | active or paused | — |
| Role | the one you choose (12 roles), or none | — |
| Nickname | up to 16 characters (letters, digits, `-`, `_`) | — |
| Medic / backup request | only when you press; no location is sent; a backup request expires after the time set by the group leader (10 min by default) | yes (12/02) |
| "On my way" / "I'm coming", "Healed" / "I'm here" | your answer to an ally's request; "Healed" and "I'm here" close it for the whole group | yes (12/02) |
| Org and squads | leader's frames only: the org name (12 characters) and up to 6 squads, chosen by the leader; the squad they put you in | — |

- **Pause**: after 10 minutes without any change, sharing pauses. It resumes only through an action of yours. One
  exception: death stays visible.
- **Updates**: once a day (can be turned off), WingPulse asks your org's relay for the latest version. Nothing is
  downloaded or installed automatically.
- **The group leader** approves each newcomer and can remove a player. Removing someone changes the group key: the
  removed player cannot read anything new.
- **Stream overlay**: it shows an ally only if that ally has opted in. It shows only health and status (downed,
  dead, medic request), with the delay chosen by the streamer, from zero to fifteen minutes (60 seconds by default).
  Never any location, role, squad or backup request.
- **Overlay above the game**: in borderless mode, an overlay can show allies on top of the game. It follows the same
  rules as the stream overlay.
- **Stream Deck plugin**: keys for the medic, backup and presence, and dials for status. It reads no more data than
  the app does.

### Under consideration (not decided, not in v1)

- **Mode icon**: on foot or in FPS, health; in a vessel, hull and shield.
- **Display by role**: the medic sees more health detail; the engineer sees vessel details.
- **Player location**: see "No location, for now" (§1). Nothing will be added without prior notice.

### 3. What WingPulse does not protect

- **Metadata**: whoever hosts the relay sees your IP address, when you connect, and the group size. They are
  answerable under their own country's law (in Europe, the **data controller** under the GDPR). The author of
  WingPulse receives no data.
- **The past**: a removed player can still re-read what they had already received.
- **Lies**: a member can report false values about themselves. Every frame is signed: we know who lied, but cannot
  prevent it.
- **Modified versions**: the fixed format stops clumsy modifications, not a determined cheater. **This is not an
  anti-cheat.**

### 4. The name, modified versions

- The code is licensed under **MPL 2.0**. You may modify it, but a modified version **must use another name**: the
  WingPulse name is reserved for official builds, whose SHA-256 fingerprint is published with each release.
- If the game ever offers an equivalent feature, we will ask you to uninstall WingPulse.

---

## Français

WingPulse est un **outil communautaire non officiel** pour Star Citizen. Il n'est ni affilié à Cloud Imperium Games ni
approuvé par eux. Il permet à chaque joueur de partager **ses propres** vitaux, en paliers, avec les alliés de son
groupe, pour que le médecin voie qui a besoin de lui.

**Sommaire**

- [1. Ce que WingPulse ne fera jamais](#1-ce-que-wingpulse-ne-fera-jamais)
- [2. Ce que WingPulse fait](#2-ce-que-wingpulse-fait)
- [En réflexion (non décidé, hors de la v1)](#en-réflexion-non-décidé-hors-de-la-v1)
- [3. Ce que WingPulse ne protège pas](#3-ce-que-wingpulse-ne-protège-pas)
- [4. Le nom, les versions modifiées](#4-le-nom-les-versions-modifiées)

### 1. Ce que WingPulse ne fera jamais

- **Aucun signal de combat** : ni dégâts reçus, ni alerte de missile ou de proximité, ni armes, ni contre-mesures,
  ni faces de bouclier. Pas même en option, pas même désactivé par défaut, pas même « pour le PvE ».
- **Aucun lieu, pour l'instant** : ni position, ni zone, ni système, ni planète, ni altitude, ni vitesse, ni cap, ni rien qui
  permette de le deviner. Si l'API du jeu fournit un jour une localisation, WingPulse pourra la montrer, après un
  avis préalable dans cette charte.
- **Aucune action dans le jeu** : rien ne se déclenche à distance, pas même un phare ou une emote. L'outil lit, il
  n'agit pas.
- **Aucune lecture du clavier ou de la souris**, aucun hook système, aucune lecture de la mémoire du jeu ni de ses
  fichiers. La seule source est l'API locale du jeu, lue à travers l'appli SC Telemetry Deck, avec un jeton en lecture
  seule.
- **Aucune alerte automatique** : une demande de médecin ou de renfort ne part que si le joueur appuie.
- **Aucun historique** : rien n'est enregistré, ni chez vous, ni sur le relais.
- **Aucun service de l'auteur** : pas de serveur, pas de compte, pas de statistiques d'usage. Le relais est hébergé
  par quelqu'un du groupe.
- **Aucun groupe public**, aucun annuaire. Un groupe = une op, 24 joueurs au plus.
- **Aucune ouverture automatique de port** (UPnP).

### 2. Ce que WingPulse fait

Toutes les 3 secondes, votre client envoie une trame de taille fixe, chiffrée de bout en bout, que le relais ne peut
pas lire. Elle contient seulement :

| Donnée | Précision | Vérifié en jeu |
|---|---|---|
| Santé | 6 valeurs : 0/5 (au sol ou mort), puis 1/5 à 5/5 par tranches de 20 % | oui (02/12) |
| Posture | assis, à pied, EVA, au sol (quand le jeu le signale, ce qu'il ne fait pas toujours) | oui (« au sol » et mort le 28/11 ; assis, à pied, EVA le 07/12) |
| Présence | actif ou pause | — |
| Rôle | celui que vous choisissez (12 rôles), ou aucun | — |
| Pseudo | 16 caractères au plus (lettres, chiffres, `-`, `_`) | — |
| Demande de médecin / de renfort | seulement quand vous appuyez ; aucun lieu n'est envoyé ; le renfort s'efface après la durée choisie par le chef (10 min par défaut) | oui (02/12) |
| « J'y vais » / « J'arrive », « Soigné » / « Je suis là » | votre réponse à la demande d'un allié ; « Soigné » et « Je suis là » la closent pour tout le groupe | oui (02/12) |
| Orga et escouades | trames du chef seulement : le nom de l'orga (12 caractères) et 6 escouades au plus, choisis par le chef ; l'escouade où il vous a rangé | — |

- **Pause** : après 10 minutes sans variation, le partage se met en pause. Il ne reprend que par un geste de votre
  part. Une seule exception : la mort reste affichée.
- **Mises à jour** : une fois par jour (désactivable), WingPulse demande au relais de votre org quelle est la dernière
  version. Rien n'est téléchargé ni installé tout seul.
- **Le chef du groupe** accepte chaque arrivée et peut exclure un joueur. Une exclusion change la clé du groupe :
  l'exclu ne peut plus rien lire de nouveau.
- **Overlay de stream** : il n'affiche un allié que si cet allié l'a lui-même accepté. Il ne montre que la santé et
  l'état (au sol, mort, demande de médecin), avec le retard choisi par le streamer, de zéro à quinze minutes (60
  secondes par défaut). Jamais de lieu, de rôle, d'escouade ni de demande de renfort.
- **Overlay au-dessus du jeu** : en mode sans bordure (borderless), un overlay peut afficher les alliés par-dessus
  le jeu. Il suit les mêmes règles que l'overlay de stream.
- **Plugin Stream Deck** : des touches pour le médecin, le renfort et la présence, et des molettes pour l'état.
  Il ne lit aucune donnée de plus que l'appli.

### En réflexion (non décidé, hors de la v1)

- **Icône de mode** : en FPS ou à pied, la santé ; en vaisseau, la coque et le bouclier.
- **Affichage selon le rôle** : le médecin voit davantage d'informations de santé ; l'ingénieur voit le détail des
  vaisseaux.
- **Localisation des joueurs** : voir « Aucun lieu, pour l'instant » (§1). Rien ne sera ajouté sans avis préalable.

### 3. Ce que WingPulse ne protège pas

- **Les métadonnées** : l'hébergeur du relais voit votre adresse IP, vos heures de connexion et la taille du groupe.
  Il en répond selon la loi de son pays (en Europe, il est **responsable de ce traitement** au sens du RGPD).
  L'auteur de WingPulse ne reçoit aucune donnée.
- **Le passé** : un joueur exclu peut relire ce qu'il avait déjà reçu.
- **Les mensonges** : un membre peut annoncer de fausses valeurs sur lui-même. Chaque trame est signée : on sait qui a
  menti, sans pouvoir l'en empêcher.
- **Les versions modifiées** : le format fixe bloque les modifications maladroites, pas un tricheur déterminé. **Ce
  n'est pas un anti-triche.**

### 4. Le nom, les versions modifiées

- Le code est sous licence **MPL 2.0**. Vous pouvez le modifier, mais une version modifiée **doit porter un autre
  nom** : le nom WingPulse est réservé aux versions officielles, dont l'empreinte SHA-256 est publiée avec chaque
  version.
- Si le jeu propose un jour une fonction équivalente, nous vous inviterons à désinstaller WingPulse.
