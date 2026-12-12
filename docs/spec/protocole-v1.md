# Spec du protocole — v1 (brouillon 5, 29/11/2026)

*Sources : analyse de sécurité (§3 et §5). Toute valeur marquée **[ouvert]** reste à fixer. Octets en gros-boutiste (big-endian).
**Brouillon 2** : exclusion réelle dès la v1. La clé de groupe ne se déduit plus du lien : le chef
la tire au hasard et la remet à chaque membre admis. Le relais isole les membres en attente et chasse les exclus.
**Brouillon 3** : température et coque retirées (santé seule), « au sol » actif, durée du renfort réglée par le chef
(`rf_ttl`), pas de changement de clé sur départ volontaire.
**Brouillon 4** (29/11) : « Je suis là » / « Soigné » (bits 3 et 4 de `flags`) close une demande pour
tout le groupe ; nom du groupe (type + nom court) dans les trames du chef (octets 49 à 63, ex-bourrage) ; le relais
ferme le socket d'un exclu ou d'un refusé avec le code 4001 (1008 reste pour les fautes).
**Brouillon 5** (29/11) : le nom du groupe devient le **nom de l'orga**, choisi à la création
(modifiable ensuite), et le chef range les joueurs en **escouades** (6 au plus, chacune un type + un nom court). Les
octets 49 à 63 des trames du chef portent une **annonce** à tour de rôle (orga, une escouade, ou un rangement) ;
l'octet 1 (ex-température) porte l'escouade de l'émetteur, dans toutes les trames. Simple rangement à l'écran : les
demandes restent vues par tout le groupe.
Vecteurs de test : `vecteurs-v1.md` / `.json`, générés et vérifiés par `tools/vecteurs/generer.mjs` (client membre,
client chef et relais de référence). Toute modification de cette spec doit être reportée dans ce script.*

## 1. Principes

- **Une seule taille** : tout message fait 200 octets. **Une seule cadence** pour l'état : une trame toutes les 3 s
  par membre, pause comprise. Les signaux (demandes, réponses) partent dans la trame suivante.
- **Avoir le lien ne suffit pas pour lire.** Il ouvre seulement la salle d'attente. Lire le groupe demande la clé de
  groupe, que seul le chef remet, membre par membre.
- **Exclure, c'est couper et changer la clé.** Le relais coupe l'exclu, et le chef remet une nouvelle clé aux
  autres. L'exclu ne peut plus rien lire, même s'il se reconnecte, même avec la complicité de l'hôte du relais.
- **Liste blanche fermée** : tout octet hors énumération, ou un bourrage non nul, fait rejeter le message.
- **Aucun texte libre** sauf le pseudo, en ASCII restreint et validé à la réception, affiché avec `textContent`.
- **Aucun lieu**, aucun signal de combat, aucune action, aucun historique.

## 2. Clés

Toutes les clés sont **éphémères** (une op), tirées par un CSPRNG et gardées **en mémoire seulement**.

| Clé | Qui la tire | Rôle |
|---|---|---|
| `s` (16 octets) | le chef | Lien d'invitation. Donne seulement `room_id` et `relay_auth` |
| `chef_ed` (Ed25519) | le chef | Signe tous les messages du chef, dont les ordres au relais |
| `chef_x` (X25519) | le chef | Remise des clés de groupe et réception des présentations |
| `sender_pub` / `sender_priv` (Ed25519) | chaque membre | Signe chacun de ses messages |
| `member_x` (X25519) | chaque membre | Reçoit la clé de groupe |
| `k_grp[e]` (32 octets) | le chef, **au hasard** | Clé de groupe de l'époque `e`. Jamais déduite de `s` |

Dérivations (HKDF-SHA256, sel vide) :

| Valeur | Dérivation | Taille |
|---|---|---|
| `room_id` | `HKDF(s, "wingpulse v1 room")` | 16 |
| `relay_auth` | `HKDF(s, "wingpulse v1 relay")` | 32 |
| `k_s` | `HKDF(k_grp[e], "wingpulse v1 sender" ‖ sender_pub)` | 32 |
| `k_wrap` | `HKDF(X25519(chef_x, member_x), "wingpulse v1 wrap" ‖ target_pub ‖ u16 e)` | 32 |
| `k_hello` | `HKDF(X25519(member_x, chef_x), "wingpulse v1 hello" ‖ sender_pub)` | 32 |
| `code` | `HKDF(k_grp[e], "wingpulse v1 code" ‖ u16 e)`, lu en entier non signé gros-boutiste, modulo 10¹⁶ | 8 |

**Code du groupe** (29/11) : les 16 chiffres de `code`, en 4 blocs (« 4827 1593 7730 2214 »), affichés par la page
de chaque membre. Le groupe les compare de vive voix : même code = même `k_grp[e]`, donc personne entre les membres
(lien modifié en route, relais qui aurait substitué une clé). Il change à chaque époque. Il ne révèle rien de la clé
(sortie HKDF tronquée) et ne passe jamais par le relais.

`member_id = SHA-256(sender_pub)[0..8]`. L'empreinte affichée, ce sont ses 4 premiers caractères hexa
(« Kael · 7F3A »). Les époques commencent à 1 ; 0 est invalide.

*Étiquettes figées avec le nom définitif, WingPulse (28/11, point 6 du §10).*

## 3. Invitation, salle d'attente, admission

**Lien.** `wingpulse://<hôte-relais>/#<base32( s[16] ‖ chef_ed[32] ‖ chef_x[32] ‖ expires u32 )>`, en lien et en QR.
Le base32 suit la RFC 4648, en minuscules et sans `=` (135 caractères). Le fragment `#…` n'est jamais envoyé au
relais. Le lien est masqué par défaut à l'écran (bouton « copier »).

**Création du salon.** Le chef ouvre `wss://<hôte>/v1/<room_id>` et envoie `relay_auth`, `chef_ed`, `expires`
(2 h par défaut) et `max_members` (≤ 24). Si le salon existe déjà, le relais refuse. Le relais connaît désormais
`chef_ed` : il n'obéit qu'aux ordres signés par cette clé.

**Format de la poignée de main** (fixé le 28/11 avec `relay/node`) : `room_id` en hexa minuscule dans le chemin
(`/v1/<32 hexa>`). `Sec-WebSocket-Protocol` porte, séparés par des virgules : `wingpulse.v1` (obligatoire, renvoyé par
le relais), `pub.<64 hexa>`, `t.<secondes>`, `proof.<64 hexa>`, `sig.<128 hexa>`, et pour la création seulement
`create.<relay_auth en 64 hexa>.<expires>.<max_members>`. Toute autre forme est refusée. Un refus est une réponse
HTTP sans détail (400, 403, 404 ou 503), jamais une raison. Le chef ne peut pas s'exclure lui-même (ordre jeté).

**Jonction.** Le client ouvre `wss://<hôte>/v1/<room_id>` et envoie dans `Sec-WebSocket-Protocol` (jamais dans
l'URL) : `sender_pub`, `t`, `proof = HMAC-SHA256(relay_auth, "wingpulse v1 join" ‖ room_id ‖ sender_pub ‖ u32 t)` et
`sig = Ed25519(sender_priv, "wingpulse v1 joinsig" ‖ room_id ‖ sender_pub ‖ u32 t)`. La preuve prouve l'appartenance
au groupe (tout porteur du lien connaît `relay_auth`) ; seule la signature prouve la clé : sans elle, un membre pourrait
prendre la place d'un autre, chef compris. Le relais refuse si la signature ne vérifie pas.
Le relais refuse si :
- la preuve est invalide, ou `|t − maintenant| > 60 s` ;
- `sender_pub` a été exclue de ce salon (bannie jusqu'à la fin du salon) ;
- la date `expires` est passée, pour une `sender_pub` qu'il n'a jamais admise ;
- le salon a déjà `max_members` membres admis, ou 8 sockets en attente.

**Salle d'attente.** Un nouveau socket est **en attente**. Le relais ne lui transmet **rien** : aucune trame
d'état, et donc ni l'effectif ni les clés publiques du groupe. Le seul message qu'il accepte de lui est une
**présentation** (`kind` 4), qu'il transmet au chef seul, au plus une toutes les 10 s.

**Admission.** Le chef voit la présentation déchiffrée (pseudo, rôle, empreinte) avec « Accepter » et « Refuser ».
S'il accepte :
1. il envoie au relais un ordre **admettre** (`kind` 2) : le socket passe « admis » et commence à recevoir l'état ;
2. il envoie au nouveau membre une **remise de clé** (`kind` 3) avec `k_grp` de l'époque courante.

S'il refuse, il envoie un ordre **exclure**. Un client relancé a de nouvelles clés et repasse par la salle d'attente
(c'est le prix de clés jamais écrites sur disque).

## 4. Messages (200 octets, 4 types)

En-tête commun, en clair et signé :

```
  0   u8    version      = 0x01
  1   u8    kind         1 état · 2 ordre au relais · 3 remise de clé · 4 présentation
  2   u16   epoch        époque de k_grp (kind 1 et 3) ; 0 pour kind 2 et 4
  4   [32]  sender_pub   Ed25519 de l'émetteur (chef_ed pour kind 2 et 3)
  36  u32   seq          strictement croissant par émetteur, tous types confondus
  40  u32   t            secondes Unix
  44  [92]  corps        selon le type (ci-dessous)
  136 [64]  signature    Ed25519(sender_priv, octets 0..135)
```

| `kind` | Émetteur → destinataire | Corps (92 octets) |
|---|---|---|
| 1 état | membre admis → tous les admis | `nonce[12]` ‖ AES-256-GCM(`k_s`, nonce, AAD = octets 0..43) du contenu §5 (64 + tag 16) |
| 2 ordre | chef → relais (en clair) | `op` u8 (1 admettre · 2 exclure) ‖ `target_pub[32]` ‖ 59 octets à 0 |
| 3 remise de clé | chef → un membre (routé par le relais) | `target_pub[32]` ‖ `nonce[12]` ‖ AES-256-GCM(`k_wrap`, nonce, AAD = octets 0..75) de `k_grp[e]` (32 + tag 16) |
| 4 présentation | membre en attente → chef seul | `member_x[32]` ‖ `nonce[12]` ‖ AES-256-GCM(`k_hello`, nonce, AAD = octets 0..87) de `nick_len` u8 ‖ `nick[16]` ‖ `role` u8 ‖ 14 octets à 0 (32 + tag 16) |

Le pseudo n'est donc jamais lisible par le relais. Avant sa première trame d'état, l'émetteur tire une phase au
hasard entre 0 et 3 s, puis il émet toutes les 3 s.

## 5. Contenu de l'état (`kind` 1, 64 octets chiffrés)

| Off. | Type | Champ | Valeurs (toute autre valeur = message rejeté) |
|---|---|---|---|
| 0 | u8 | `health` | 0 = 0/5 (au sol si `locomotion` = 3, mort sinon) · 1 à 5 = paliers 1/5 à 5/5 (seuils §5.1) · `0xFF` non partagé |
| 1 | u8 | `squad` | escouade de l'émetteur (brouillon 5) : 0 aucune · 1 à 6 ; reprise du dernier rangement du chef qui le vise |
| 2 | u8 | `locomotion` | 0 assis · 1 à pied · 2 EVA · 3 au sol\* (avec `health` = 0 ou `0xFF`, jamais 1 à 5) · `0xFF` |
| 3 | u8 | réservé | 0 (ancienne coque, retirée le 28/11) |
| 4 | u8 | `presence` | 0 actif · 1 pause |
| 5 | u8 | `role` | 0 à 11 (les 12 rôles, dans l'ordre de la maquette) · `0xFF` non déclaré |
| 6 | u8 | `flags` | bit0 demande de médecin · bit1 demande de renfort · bit2 accepte l'overlay · bit3 « Soigné » (avec `ack_med`) · bit4 « Je suis là » (avec `ack_rf`) · bits 5–7 = 0 |
| 7 | u8 | `rf_ttl` | durée de vie d'une demande de renfort, en minutes : 1 à 60 dans les trames du chef, 0 dans celles des autres |
| 8 | u16 | `med_req_id` | ≠ 0 si bit0, 0 sinon ; nouveau numéro à chaque nouvelle demande |
| 10 | u16 | `rf_req_id` | même règle, avec bit1 |
| 12 | [8]+u16 | `ack_med` | « J'y vais » : `member_id` cible + `med_req_id` ; tout à 0 si aucun |
| 22 | [8]+u16 | `ack_rf` | « J'arrive » : `member_id` cible + `rf_req_id` ; tout à 0 si aucun |
| 32 | u8 | `nick_len` | 1 à 16 |
| 33 | [16] | `nick` | `[A-Za-z0-9_-]`, octets après `nick_len` = 0 |
| 49 | u8 | `ann_type` | trames du chef : 0 aucune · 1 orga · 2 escouade · 3 rangement ; trames des autres : 0 (et octets 50 à 63 à 0) |
| 50 | [14] | annonce | selon `ann_type`, tableau ci-dessous ; octets non utilisés = 0 |

| `ann_type` | Octets 50 à 63 |
|---|---|
| 0 aucune | tout à 0 |
| 1 orga | 50 : `len` 1 à 12 · 51 : nom `[A-Za-z0-9_-]` · reste à 0 |
| 2 escouade | 50 : bits 0–3 numéro 1 à 6, bits 4–7 type (0 supprimée · 1 groupe · 2 raid · 3 escadron) · 51 : `len` 0 à 12 (0 si supprimée) · 52 : nom · reste à 0 |
| 3 rangement | 50 : escouade 0 à 6 (0 = sortie) · 51 : `member_id` visé (8 octets, non nul) · 59 à 63 : 0 |

\* Au sol : la santé est forcément à 0 (28/11), donc `health` = 0 et `locomotion` = 3. Émis quand l'appli
donne `condition = downed` (contrat 1.15.0, tiré de `ACTOR_DOWNED`, vérifié en jeu le 28/11), **ou** quand la santé
est à 0 sans `condition = dead` : le jeu n'envoie pas toujours `ACTOR_DOWNED` (bug côté jeu), alors qu'une mort
arrive avec `ACTOR_DEAD`. `condition = dead` donne `health = 0` avec la posture du moment, jamais 3. Le récepteur lit
donc `health` = 0 + `locomotion` = 3 « au sol », et `health` = 0 + toute autre posture « mort ».

**Constat en LIVE 4.10.3 (28/11)** : le jeu n'a envoyé **aucun** événement (`ACTOR_DOWNED` ni `ACTOR_DEAD`), et la
santé est restée à 0 du moment où le joueur est tombé jusqu'à sa réapparition (environ 39 s). Sans événement, une mort
n'est donc pas distinguable : un joueur mort est vu « au sol » jusqu'à sa réapparition. L'appli applique la même
règle depuis sa correction de `condition` (santé 0 → `downed`, `dead` seulement par `ACTOR_DEAD`).

### 5.1 Paliers de santé (tranché le 28/11)

Source : `actor.vitals.health` (`current / max`, de 0 à 100 %). Au sol comme à la mort, la santé est à 0 : c'est
`condition` qui les sépare (§5, note \*). Une appli sans `condition` (avant 1.15.0) ne peut pas les séparer : santé
à 0 = mort.

| Palier | Santé | Affichage |
|---|---|---|
| 0 | exactement 0 | **0/5 · au sol** (posture 3) ou **0/5 · mort** |
| 1 | > 0 à 20 % | 1/5 |
| 2 | > 20 à 40 % | 2/5 |
| 3 | > 40 à 60 % | 3/5 |
| 4 | > 60 à 80 % | 4/5 |
| 5 | > 80 à 100 % | 5/5 |

**Hystérésis de 3 points**, calculée chez l'émetteur. Une baisse s'applique tout de suite. Une hausse ne s'applique
qu'une fois la valeur passée de 3 points au-dessus du seuil (de 2/5 à 3/5 : plus de 43 %). Le passage à 0 et la
sortie de 0 s'appliquent tout de suite. Seul le palier quitte la machine, jamais le pourcentage.

### 5.2 Règles d'émission

- **Pause** (30 min sans variation, calcul local) : `presence = 1`, et `health` et `locomotion` valent
  `0xFF`. *Exception d'« au sol » et de la mort* : `health = 0` est conservé, et `locomotion = 3` aussi (sinon un
  joueur au sol en pause se lirait « mort »). Toute autre posture en pause est rejetée. La reprise se fait par un geste
  explicite (bouton ou touche Stream Deck) ou par un changement de posture, sauf vers « au sol » (arbitrage 19, 11/12).
  Jamais de pause tant que le joueur a une demande ouverte (médecin ou renfort) ; en ouvrir une lève la pause.
- **Demande de médecin** : bit0 reste à 1 jusqu'à ce que le joueur l'annule, qu'un allié la close (« Soigné »), ou au
  plus 30 min (arbitrage 19) ; le joueur la relance d'un geste. Elle n'est jamais automatique.
- **Demande de renfort** : bit1 reste à 1 jusqu'à l'annulation, ou au plus `rf_ttl` minutes. Elle n'est jamais
  automatique et ne porte aucun lieu. La durée est **une option du chef** (5, 10, 15, 30 ou 60 min ; 10 par défaut),
  lue dans sa dernière trame valide ; tant qu'aucune trame du chef n'est reçue, 10 min. Chaque client efface aussi à
  l'écran une demande plus vieille que `rf_ttl`, même si l'émetteur ne l'a pas retirée.
- **Réponses** : une seule demande de chaque sorte à la fois, répétée dans chaque trame tant qu'elle tient.
- **Clôture** (brouillon 4) : celui qui a répondu met le bit3 (« Soigné », médecin) ou le bit4 (« Je suis là »,
  renfort) sur sa réponse, et la répète 15 s (5 trames) puis l'efface. Chaque client retire alors la demande
  (`member_id` cible + numéro) et ne la réaffiche plus tant que le demandeur répète ce numéro. Le client du demandeur,
  quand il reçoit une clôture de sa demande en cours, l'annule (bit0 ou bit1 à 0). Le demandeur garde aussi son
  bouton « Terminé » (annulation). Aucune fermeture automatique : toujours un geste.
- **Orga et escouades** (brouillon 5) : le chef choisit le nom de l'orga à la création (1 à 12 caractères, modifiable)
  et crée jusqu'à 6 escouades (type, et nom facultatif de 12 caractères au plus). Ses trames portent une annonce
  chacune : d'abord les changements, puis une trame sur deux un rangement pas encore repris par le membre visé (son
  octet 1 diffère), sinon, à tour de rôle, l'orga puis les escouades 1 à 6 (une supprimée est annoncée « type 0 ») :
  un nouveau venu connaît tout en ~21 s. Un membre ne change d'escouade que sur un rangement du chef qui vise son
  `member_id`, et la répète dans l'octet 1 de chaque trame : les autres la lisent là. Supprimer une escouade en sort
  ses membres (rangement 0). Les demandes de médecin et de renfort restent vues par tout le groupe.

## 6. Règles de réception (testées en CI, dans cet ordre)

Communes à tous les types :

1. La taille vaut 200, sinon le message est ignoré.
2. `version = 1` et `kind` est connu, sinon le message est ignoré. Un membre ignore aussi les types 2 et 4, que le
   relais ne doit jamais lui transmettre.
3. `|t − maintenant| ≤ 15 s`, sinon le message est ignoré.
4. La signature est valide, sinon le message est ignoré (il ne peut être attribué à personne). Pour `kind` 3, la
   signature doit venir de `chef_ed` (lu dans le lien).
5. `seq` est strictement plus grand que le dernier vu pour cette `sender_pub`, sinon c'est un rejeu et le message est
   ignoré. Un trou dans `seq` affiche « liaison instable ». À partir d'ici, le message est authentique : `seq` est
   mémorisé même si la suite échoue.

**État (`kind` 1)** :

6. `epoch` est l'époque courante, sinon le message est ignoré. Il n'y a pas de délai de grâce : un membre qui n'a
   pas encore reçu la nouvelle clé disparaît quelques secondes, mais un exclu ne profite d'aucune fenêtre.
7. Le déchiffrement réussit, sinon → **client non conforme**. Un exclu, qui n'a pas la nouvelle clé, tombe ici.
8. Le contenu est conforme, sinon → **client non conforme** :
   - toutes les valeurs sont dans les énumérations du §5 ; l'octet 3 et les bits 5 à 7 de
     `flags` valent 0 ; `rf_ttl` vaut 1 à 60 si l'émetteur est `chef_ed`, 0 sinon ;
   - bit3 à 1 ⇒ `ack_med` non nul, bit4 à 1 ⇒ `ack_rf` non nul ;
   - octet 1 (`squad`) ≤ 6 ;
   - octets 49 à 63 : si l'émetteur est `chef_ed`, `ann_type` ≤ 3 et l'annonce conforme au tableau du §5 (numéro
     d'escouade 1 à 6, type ≤ 3, aucun nom si type 0, rangement 0 à 6 avec un `member_id` non nul) ; sinon, tous à 0 ;
   - en pause : `locomotion` vaut `0xFF`, et `health` vaut 0 ou `0xFF` ;
   - bit0 à 1 ⇔ `med_req_id` ≠ 0, et bit1 à 1 ⇔ `rf_req_id` ≠ 0 ;
   - pour chaque réponse, la cible et le numéro sont tous deux nuls ou tous deux non nuls ;
   - `nick_len` va de 1 à 16, le pseudo respecte l'alphabet, et les octets qui suivent valent 0.
9. Le pseudo est déjà connu pour une autre `sender_pub` → alerte de collision au chef.

**Remise de clé (`kind` 3, étape K)** : elle doit être signée par `chef_ed` (sinon ignorée à l'étape 4), viser sa
propre `target_pub`, porter une `epoch` plus grande que l'époque courante, et se déchiffrer. Sinon, elle est ignorée.
Un échec de déchiffrement signale le chef comme « client non conforme ». En cas de succès, la nouvelle clé devient
courante et l'ancienne est effacée de la mémoire **tout de suite**.

**Présentation (`kind` 4, chez le chef seulement, étape H)** : déchiffrement réussi, pseudo valide, `role` dans
l'énumération et bourrage à 0. Sinon, elle est affichée « présentation non conforme », avec l'empreinte et un seul
bouton : « Refuser ».

« Client non conforme » : la carte n'affiche que cette mention et l'empreinte, sans aucun rendu partiel. Une carte
sans trame valide depuis 6 s se désature ; au-delà de 30 s, elle passe en « sans données ».

## 7. Exclusion

Quand le chef clique « Exclure » sur un membre :

1. **Ordre au relais** (`kind` 2, `op` = 2) : le relais ferme le socket de l'exclu avec le code **4001** (brouillon
   4 : distinct de 1008, réservé aux fautes, pour que l'exclu lise « le chef t'a exclu »), bannit sa `sender_pub`
   jusqu'à la fin du salon et cesse tout envoi vers lui. Même code pour un refus en salle d'attente. Le code n'est
   pas authentifié : un relais menteur peut le changer, mais il peut de toute façon couper n'importe qui.
2. **Nouvelle époque** : le chef tire `k_grp[e+1]` au hasard et envoie une remise de clé (`kind` 3) à **chaque
   membre restant**, et à personne d'autre. Au-delà de 23 membres, il les étale à raison de 4 par seconde.
3. **Bascule** : chaque membre émet avec `e+1` dès qu'il a reçu sa clé. Les trames de l'époque `e` sont ignorées
   aussitôt (pas de délai de grâce).

**Ce que l'exclu garde** : `s` (donc la salle d'attente, où il ne reçoit rien) et `k_grp[e]`, qui ne sert plus que
pour les trames passées. **Ce qu'il ne peut plus faire** :
- recevoir les trames, car le relais l'a coupé et banni ;
- revenir avec de nouvelles clés, car il reste en salle d'attente tant que le chef ne l'accepte pas ;
- lire les trames nouvelles, même si l'hôte du relais les lui fait passer, car il n'a pas `k_grp[e+1]` ;
- se faire passer pour un membre, car il ne peut pas signer à sa place.

**Départ volontaire** (« Quitter le groupe ») : le client envoie une dernière trame d'état avec `presence = 1`, puis
ferme son socket avec le code **1000** (fermeture normale). Le relais oublie alors le membre : il n'est plus admis et
doit repasser par la salle d'attente pour revenir (audit, point 3). **La clé ne change pas** (tranché le 28/11) :
celui qui part de lui-même n'est pas un danger. Il garde la clé courante, mais il n'est plus connecté au relais. Si le
chef veut lui couper la lecture, il l'exclut. Une coupure (réseau, appli qui s'arrête : code 4000 ou autre) ne fait
pas partie du départ : le membre reste admis.

**Retour après coupure.** Un membre admis qui revient avec la même clé après une coupure est remis « admis » par le
relais, sans que sa cadence de trames soit remise à zéro (§8). S'il a manqué un changement de clé, ses trames portent
une époque dépassée : le chef, qui les voit, lui renvoie la clé courante (au plus une fois toutes les 10 s, jamais à un
exclu). Aucun message de demande n'est nécessaire.

**Limite** : sans le chef, aucune admission ni exclusion n'est possible. Si le chef part, le groupe continue avec la
clé courante. Pour changer de chef, il faut recréer le groupe.

## 8. Relais (aveugle)

- **À chaque message** : taille = 200, `version` = 1, `kind` connu, et `sender_pub` égale à celle authentifiée à la
  jonction. Le moindre écart ferme le socket (1009 pour la taille, 1008 sinon).
- **Ordres** (`kind` 2) : venant d'un autre socket que celui de `chef_ed`, fermeture (1008). Venant du chef, ils
  sont jetés si la signature, `seq` (rejeu), `t` (±15 s) ou le bourrage ne vont pas. Ils ne sont jamais retransmis.
  « Admettre » ne vaut que pour un socket en attente ; « exclure » coupe le socket s'il existe et bannit la clé dans
  tous les cas. Une remise de clé vers un socket absent ou non admis est jetée.
- **Routage** :

| `kind` | Accepté de | Transmis à |
|---|---|---|
| 1 état | un socket admis (depuis la salle d'attente : fermeture 1008) | tous les autres sockets admis |
| 2 ordre | le chef | personne (exécuté par le relais) |
| 3 remise de clé | le chef | le seul socket admis dont la clé vaut `target_pub` |
| 4 présentation | un socket en attente, une toutes les 10 s au plus (sinon jetée) | le chef seul |

- **Cadence de l'état** : au moins 2,5 s depuis la dernière trame **diffusée** de cette clé. Le compteur est par clé,
  pas par socket : une reconnexion ne remet ni l'horloge ni les fautes à zéro (audit, point 4). Une trame trop tôt est
  jetée et compte une faute ; elle ne remet pas l'horloge à zéro. À la 4ᵉ faute : fermeture (1008) et bannissement
  10 min, qui remet le compteur à zéro. Les types 2 et 3 du chef sont limités à 60 par minute.
- Il ne déchiffre rien, ne stocke rien (pas de `ctx.storage`) et ne journalise rien d'applicatif. Il garde en
  mémoire `chef_ed`, la liste des sockets admis et celle des clés bannies, jamais sur disque. Un salon vide depuis
  15 min est oublié (relais Node). Sur Cloudflare, cet état vit dans les pièces jointes des sockets ouverts et le
  salon est oublié dès que son dernier socket se ferme ; le chef le recrée (`create`). Les listes de bannis et
  d'admis repartent alors de zéro : un exclu n'a toujours pas la clé et ne peut que revenir en salle d'attente.
  **Création d'un salon vide (audit, point 2)** : le relais ne connaît pas le secret du lien, donc il ne peut pas
  vérifier que `create` vient du chef. Un détenteur du lien peut créer le salon avant le chef, qui le trouve alors
  occupé (le chef n'y est pas reconnu). Ce salon squatté ne donne ni lecture ni injection : les présentations sont
  chiffrées pour le chef, et les remises de clé exigent la clé du chef. Il bloque en revanche la recréation : le groupe
  repart avec un nouveau lien (comme au départ du chef, §10, point 9). Limite assumée en v1 ; le client du chef devrait
  signaler « salon déjà pris » (§10, point 10).
- Cloudflare : domaine personnalisé avec limitation de débit, pas de `workers.dev`, et l'offre Paid dès que l'URL
  circule. Sur VPS : Node `ws` derrière Caddy, avec les mêmes règles.
- **Transport toujours chiffré (28/11)** : les clients n'ouvrent que `wss://` (TLS, comme HTTPS), avec un
  certificat reconnu, jamais d'exception pour un certificat auto-signé. Le clair n'existe que vers la machine
  elle-même (tests, Caddy devant). Le relais Node refuse de démarrer en clair sur une autre adresse que la boucle
  locale ; seul TLS 1.3 est proposé quand il fait le TLS lui-même. Le TLS protège la jonction (`sender_pub`,
  preuve), l'IP et les horaires contre le réseau ; le contenu, lui, est déjà chiffré de bout en bout.

## 9. Ce que le protocole ne protège pas

- **Les métadonnées** : l'hôte du relais voit les IP, les horaires, l'effectif, les admissions, les exclusions et
  les changements de clé.
- **Les trames passées** : un exclu qui les avait enregistrées peut toujours les relire.
- **Un fork** qui cache de l'information dans des valeurs plausibles, ou un groupe où tout le monde utilise le fork.
- **Un chef compromis** : il admet qui il veut.

## 10. Points ouverts

1. ~~Paliers de santé~~ : tranché le 28/11 (§5.1). Au sol, la santé est à 0 (28/11) : « au sol » = santé 0
   + posture 3. Reste à vérifier en jeu que la santé est aussi à 0 à la mort.
2. ~~Seuils~~ : température et coque **retirées** de la v1 le 28/11 (octet 3 réservé ; l'octet 1 porte l'escouade depuis le brouillon 5). Seule la santé reste,
   avec la posture qui porte « au sol ».
3. ~~`ACTOR_DOWNED`~~ : vérifié en jeu le 28/11 (sauf bug du jeu) ; `ACTOR_DEAD` à la mort. L'appli les
   expose à un plugin depuis le contrat 1.15.0 (`character.condition`, droit `read.character`, 28/11). Avec une
   appli plus ancienne, la valeur 3 n'est jamais émise et la santé à 0 se lit « mort ».
4. ~~Durée de vie de la demande de renfort~~ : option du chef, 10 min par défaut (`rf_ttl`, 28/11). Reste ouvert :
   une limite à la demande de médecin ?
5. **Ed25519, X25519 et HKDF** dans l'environnement du plugin (Node 24 : disponibles dans `node:crypto`, à confirmer
   pour le runtime du plugin).
6. ~~Étiquettes HKDF et schéma~~ : figés sur `wingpulse v1 …` et `wingpulse://` avec le nom définitif (28/11).
7. ~~Départ volontaire~~ : pas de changement de clé (28/11, §7).
8. ~~Vecteurs de test~~ : régénérés le 28/11 après ces arbitrages (56 messages côté membre, 7 présentations,
   28 étapes de relais).
9. **Départ du chef** : la v1 n'a pas de transmission du rôle de chef. Si le chef part, le groupe
   ne peut plus admettre, exclure ni changer de clé. Pour la v1 : le successeur crée un nouveau groupe avec un nouveau
   lien, et les membres se reconnectent avec ce lien. **Prévu pour la v2** : délégation signée, où l'ancien chef signe
   un certificat désignant le successeur, que les membres acceptent comme `chef_ed`. À concevoir avec la recréation du
   salon (audit, point 2), qui touche le même mécanisme.
10. **Salon squatté** (audit, point 2) : à décider. Le client du chef détecte qu'il entre comme simple membre
    (« attente ») alors qu'il est le chef, et l'annonce avec le conseil de créer un nouveau groupe. Texte FR / EN et
    déclencheur à valider avant de coder.
