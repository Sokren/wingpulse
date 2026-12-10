# Vecteurs de test — protocole v1 (brouillon 5)

*Généré par `tools/vecteurs/generer.mjs` : ne pas modifier à la main. Les octets sont dans `vecteurs-v1.json`.
Chaque vecteur est vérifié par un client membre, un client chef et un relais de référence écrits d'après la spec. Si
un seul résultat diffère, le script échoue et n'écrit rien. Il vérifie aussi qu'après l'exclusion d'Iskra, plus
aucune donnée ne lui est transmise.*

Clés de test **publiques et sans valeur** : graines Ed25519 `01…` (Vortex, chef), `02…` (Talia), `03…` (Iskra), `04…`
(Orin), `05…` (inconnu), `06…` (Iskra avec de nouvelles clés) ; graines X25519 `11…` à `16…` ; secret `000102…0f` ;
`k_grp` `a1…` (époque 1) et `a2…` (époque 2) ; `t0 = 1796000000`. Nonces fixes pour la reproductibilité.

## Dérivations

| Valeur | Hexa |
|---|---|
| `room_id` | `2ceb46d0c1b13300800768c3f5ebff1f` |
| `relay_auth` | `6ec7478fd6ecd745b93f3f7f088328c2e5f7887ed5dce020ff7162aeb3dec511` |
| Vortex : ed_pub · member_id | `8a88e3dd7409f195fd52db2d3cba5d72ca6709bf1d94121bf3748801b40f6f5c` · `34750f98bd59fcfc` (3475) |
| Talia : ed_pub · member_id | `8139770ea87d175f56a35466c34c7ecccb8d8a91b4ee37a25df60f5b8fc9b394` · `6a3803d5f059902a` (6A38) |
| Iskra : ed_pub · member_id | `ed4928c628d1c2c6eae90338905995612959273a5c63f93636c14614ac8737d1` · `b62e867fa2f33afe` (B62E) |
| Orin : ed_pub · member_id | `ca93ac1705187071d67b83c7ff0efe8108e8ec4530575d7726879333dbdabe7c` · `c5b940ed3f65c391` (C5B9) |
| Intrus : ed_pub · member_id | `6e7a1cdd29b0b78fd13af4c5598feff4ef2a97166e3ca6f2e4fbfccd80505bf1` · `7599776c3085e3f9` (7599) |
| Iskra2 : ed_pub · member_id | `8a875fff1eb38451577acd5afee405456568dd7c89e090863a0557bc7af49f17` · `72456720412037a6` (7245) |

Lien (expire à `1796007200`, 135 caractères après `#`) :
`wingpulse://relay.example/#aaaqeayeaudaocajbifqydiob6firy65oqe7dfp5klns2pf2lvzmuzyjx4ozieq36n2iqanub5xvy62oscn34776itcgliraan6wbdxdlcl5ghxzolyh65ejfsypopytnmgokia`

## 1. Client membre (Talia reçoit, dans l'ordre)

| Id | Cas | Résultat attendu |
|---|---|---|
| K01 | Chef → Talia : première clé de groupe (époque 1) | clé installée (époque 1) |
| V01 | Chef : état normal | accepte |
| V02 | Orin : 2/5, renfort n° 1, accepte l'overlay | accepte |
| V03 | Iskra : « J'arrive » sur le renfort n° 1 d'Orin | accepte |
| V04 | Orin : 1/5, à pied, médecin n° 1 + renfort | accepte |
| V05 | Iskra : « J'y vais » sur le médecin n° 1 d'Orin | accepte |
| V06 | Orin : pause (vitaux non partagés) | accepte |
| V07 | Orin : mort pendant la pause, médecin n° 2 | accepte |
| V09 | Orin : au sol (ACTOR_DOWNED), santé 0, médecin n° 3 | accepte |
| V11 | Orin : au sol pendant la pause (reste visible) | accepte |
| V10 | Chef : durée de vie du renfort réglée à 30 min | accepte |
| V12 | Iskra : « Soigné » sur le médecin n° 3 d'Orin (clôture, brouillon 4) | accepte |
| V13 | Iskra : « Je suis là » sur le renfort n° 1 d'Orin | accepte |
| V14 | Chef : nom de l'orga « Slipper-Star » (brouillon 5) | accepte |
| V15 | Chef : escouade 2 = « Raid Phoenix-2 » | accepte |
| V16 | Chef : escouade 3 = escadron sans nom | accepte |
| V17 | Chef : escouade 3 supprimée | accepte |
| V18 | Chef : range Orin dans l'escouade 2 | accepte |
| V19 | Orin : dans l'escouade 2 (octet 1) | accepte |
| V08 | Orin : 4 trames perdues → acceptée, « liaison instable » ; santé non partagée | accepte · liaison instable |
| I01 | Taille 199 | ignoré · étape 1 (taille) |
| I02 | Taille 204 : « altitude » (u32) ajoutée en fin | ignoré · étape 1 (taille) |
| I03 | Version 2 (signée) | ignoré · étape 2 (version ou type inconnu) |
| I04 | Type 5 (inconnu, signé) | ignoré · étape 2 (version ou type inconnu) |
| I05 | Horodatage 16 s dans le futur | ignoré · étape 3 (horodatage hors ±15 s) |
| I06 | Horodatage 16 s dans le passé | ignoré · étape 3 (horodatage hors ±15 s) |
| I07 | Signature modifiée (1 bit) | ignoré · étape 4 (signature) |
| I08 | sender_pub d'Iskra, signée par Orin (usurpation) | ignoré · étape 4 (signature) |
| I09 | Rejeu exact de V06 | ignoré · étape 5 (rejeu (seq)) |
| I10 | seq 3 (inférieur au dernier vu), signée | ignoré · étape 5 (rejeu (seq)) |
| I11 | Époque 3 (inconnue) | ignoré · étape 6 (époque différente de la courante) |
| I12 | Tag GCM modifié puis re-signé | non conforme · étape 7 (déchiffrement) |
| I13 | Chiffrée avec k_grp au lieu de k_s | non conforme · étape 7 (déchiffrement) |
| I14 | health = 6 | non conforme · étape 8 (health hors énumération) |
| I15 | health = 0xFE | non conforme · étape 8 (health hors énumération) |
| I16 | locomotion = 4 | non conforme · étape 8 (locomotion hors énumération) |
| I17 | Octet 3 non nul (« coque » réintroduite) | non conforme · étape 8 (octet réservé 3 non nul (ancienne coque)) |
| I18 | role = 12 | non conforme · étape 8 (role hors énumération) |
| I19 | presence = 2 | non conforme · étape 8 (presence hors énumération) |
| I20 | Pause avec la santé partagée (3/5) | non conforme · étape 8 (pause avec des vitaux partagés) |
| I21 | flags bit 5 (« misl » dans un bit libre) | non conforme · étape 8 (flags : bit réservé à 1) |
| I38 | bit3 (« Soigné ») sans réponse au médecin | non conforme · étape 8 (bit3 (soigné) sans réponse au médecin) |
| I39 | bit4 (« Je suis là ») sans réponse au renfort | non conforme · étape 8 (bit4 (je suis là) sans réponse au renfort) |
| I40 | Annonce (nom d'orga) dans la trame d'un membre | non conforme · étape 8 (annonce hors des trames du chef) |
| I41 | Chef : ann_type = 4 | non conforme · étape 8 (ann_type hors énumération) |
| I42 | Chef : nom d'orga « <b>x</b> » | non conforme · étape 8 (nom hors alphabet) |
| I43 | Chef : nom d'orga de 13 caractères | non conforme · étape 8 (longueur de nom hors bornes) |
| I44 | Chef : nom d'orga vide | non conforme · étape 8 (longueur de nom hors bornes) |
| I45 | Chef : octet 63 non nul après le nom d'orga | non conforme · étape 8 (octets après le nom non nuls) |
| I46 | Chef : escouade n° 7 | non conforme · étape 8 (numéro d'escouade hors bornes) |
| I47 | Chef : escouade de type 4 | non conforme · étape 8 (type d'escouade hors énumération) |
| I48 | Chef : escouade supprimée avec un nom | non conforme · étape 8 (escouade supprimée avec un nom) |
| I49 | Chef : rangement dans l'escouade 7 | non conforme · étape 8 (rangement : escouade hors bornes) |
| I50 | Chef : rangement sans membre | non conforme · étape 8 (rangement sans membre) |
| I51 | Orin : escouade 7 (octet 1) | non conforme · étape 8 (squad hors bornes) |
| I22 | rf_ttl = 10 envoyé par un membre (réservé au chef) | non conforme · étape 8 (rf_ttl non nul hors du chef) |
| I36 | Au sol avec la santé à 1/5 (au sol = santé 0) | non conforme · étape 8 (au sol avec une santé non nulle) |
| I37 | Pause avec la posture « à pied » | non conforme · étape 8 (pause avec des vitaux partagés) |
| I33 | Octet 1 = 0x20 (« température » à la place de l'escouade) | non conforme · étape 8 (squad hors bornes) |
| I34 | Chef : rf_ttl = 0 | non conforme · étape 8 (rf_ttl du chef hors 1..60) |
| I35 | Chef : rf_ttl = 61 | non conforme · étape 8 (rf_ttl du chef hors 1..60) |
| I23 | bit0 avec med_req_id = 0 | non conforme · étape 8 (bit0 et med_req_id incohérents) |
| I24 | med_req_id = 5 sans bit0 | non conforme · étape 8 (bit0 et med_req_id incohérents) |
| I25 | ack_med : cible sans numéro | non conforme · étape 8 (réponse incohérente (cible et numéro)) |
| I26 | Pseudo « <img> » | non conforme · étape 8 (pseudo hors alphabet) |
| I27 | nick_len = 0 | non conforme · étape 8 (nick_len hors bornes) |
| I28 | nick_len = 17 | non conforme · étape 8 (nick_len hors bornes) |
| I29 | Octets après le pseudo (« uec_balance » caché) | non conforme · étape 8 (octets après le pseudo non nuls) |
| I30 | Bourrage : octet 63 = 0x01 (« altitude ») | non conforme · étape 8 (annonce hors des trames du chef) |
| I31 | Ordre au relais (type 2) reçu par un membre | ignoré · étape 2 (type non destiné à un membre) |
| I32 | Présentation (type 4) reçue par un membre | ignoré · étape 2 (type non destiné à un membre) |
| K02 | Remise de clé destinée à Iskra | ignoré · étape K (remise destinée à un autre) |
| K03 | Remise de clé signée par Orin (non-chef) | ignoré · étape 4 (remise de clé non signée par le chef) |
| K04 | Remise de clé pour l'époque 1 (déjà passée) | ignoré · étape K (époque déjà passée) |
| K05 | Remise de clé au tag modifié, re-signée | ignoré · étape K (déchiffrement (chef non conforme)) |
| K06 | Chef → Talia : nouvelle clé (époque 2), après l'exclusion d'Iskra | clé installée (époque 2) |
| X01 | Chef : état, époque 2 | accepte |
| X02 | Iskra (exclue) : état avec l'ancienne clé (époque 1) | ignoré · étape 6 (époque différente de la courante) |
| X03 | Iskra (exclue) : annonce l'époque 2 sans en avoir la clé | non conforme · étape 7 (déchiffrement) |
| X04 | Orin : pas encore basculé (époque 1) | ignoré · étape 6 (époque différente de la courante) |
| X05 | Orin : basculé (époque 2) | accepte |

## 2. Client chef : présentations reçues

| Id | Cas | Résultat attendu |
|---|---|---|
| H01 | Talia : présentation valide | accepte : Talia, rôle 1, 6A38 |
| H02 | Inconnu avec le lien : présentation valide (le chef décide) | accepte : Kael, rôle 6, 7599 |
| H03 | Pseudo « <img> » | non conforme · étape H (pseudo hors alphabet) |
| H04 | role = 12 | non conforme · étape H (role hors énumération) |
| H05 | nick_len = 0 | non conforme · étape H (nick_len hors bornes) |
| H06 | Bourrage non nul | non conforme · étape H (bourrage non nul) |
| H07 | Chiffrée pour une autre clé que celle du chef | non conforme · étape H (déchiffrement) |

## 3. Relais (scénario complet : admission, salle d'attente, exclusion, retour)

| Id | t (ms) | Cas | Résultat attendu |
|---|---|---|---|
| R01 | 0 | Le chef crée le salon et se joint | accepter · admis |
| R02 | 1000 | Talia se joint avec le lien | accepter · attente |
| R03 | 1500 | Talia se présente | transmettre · → Vortex |
| R04 | 4000 | Talia se présente encore (< 10 s) | jeter · présentation trop rapprochée |
| R05 | 5000 | Le chef admet Talia | exécuter · admission de Talia |
| R06 | 5100 | Le chef remet la clé (époque 1) à Talia | transmettre · → Talia |
| R07 | 6000 | Talia émet son état | diffuser · → Vortex |
| R08 | 7000 | Iskra se joint | accepter · attente |
| R09 | 7100 | Le chef admet Iskra | exécuter · admission de Iskra |
| R10 | 7200 | Le chef remet la clé à Iskra | transmettre · → Iskra |
| R11 | 8000 | Iskra émet son état | diffuser · → Vortex, Talia |
| R12 | 8000 | Talia, 2 s après sa dernière trame diffusée → faute 1 | jeter · cadence, faute 1 |
| R13 | 8500 | Talia, 2,5 s après sa dernière trame diffusée | diffuser · → Vortex, Iskra |
| R14 | 9000 | Un inconnu qui a le lien se joint | accepter · attente |
| R15 | 9100 | L'inconnu émet un état depuis la salle d'attente | fermer · 1008 · état envoyé depuis la salle d'attente |
| R16 | 9200 | Orin se joint | accepter · attente |
| R17 | 9300 | Orin envoie un ordre « admettre Orin », signé par lui | fermer · 1008 · ordre d'un non-chef |
| R18 | 10000 | Le chef exclut Iskra | exécuter · Iskra : socket coupé, clé bannie |
| R19 | 10100 | Rejeu de l'ordre R18 | jeter · ordre : rejeu (seq) |
| R20 | 10200 | Le chef remet la clé (époque 2) à Iskra exclue | jeter · destinataire absent ou non admis |
| R21 | 10300 | Le chef remet la clé (époque 2) à Talia | transmettre · → Talia |
| R22 | 11000 | Iskra revient avec la même clé | refuser · clé bannie |
| R23 | 11100 | Iskra revient avec de nouvelles clés | accepter · attente |
| R24 | 11200 | Talia émet (époque 2) : Iskra ne reçoit rien | diffuser · → Vortex |
| R25 | 11300 | Jonction avec une preuve fausse | refuser · preuve invalide |
| R29 | 11350 | Intrus avec la clé du chef, signée avec sa propre clé | refuser · signature de jonction invalide |
| R26 | 11400 | Jonction avec t décalé de 61 s | refuser · horodatage hors ±60 s |
| R27 | 11500 | Nouvelle clé après l'expiration du lien | refuser · invitation expirée |
| R28 | 12000 | Talia envoie 199 octets | fermer · 1009 · taille |
