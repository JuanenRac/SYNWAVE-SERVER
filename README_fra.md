<!-- =============================================================================
SYNWAVE-SERVER
Copyright (C) JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
GPL-3.0-or-later - see LICENSE
============================================================================= -->

<p align="center">
  <img src="images/SYNWAVE_BANNER.svg" alt="SYNWAVE-SERVER banner" width="100%">
</p>

# SYNWAVE-SERVER

<p align="center">
  <a href="README.md">English</a> |
  <a href="README_spa.md">Español</a> |
  <a href="README_deu.md">Deutsch</a> |
  <b>Français</b> |
  <a href="README_ita.md">Italiano</a> |
  <a href="README_jpn.md">日本語</a> |
  <a href="README_zho.md">简体中文</a> |
  <a href="README_por.md">Português</a>
</p>

**Le serveur de SYNWAVE : le point unique auquel les clients s'adressent pour l'API, l'état et l'orchestration.**

<p align="center">
  <img src="https://img.shields.io/badge/License-GPL%203.0--or--later-D90429.svg" alt="GPL-3.0-or-later">
  <img src="https://img.shields.io/badge/Language-TypeScript-5E656E.svg" alt="Language: TypeScript">
  <img src="https://img.shields.io/badge/Version-0.1.7-D90429.svg" alt="Version: 0.1.7">
  <img src="https://img.shields.io/badge/Maturity-functional-0B0B0D.svg" alt="Maturity: functional">
</p>

---

**État réel:** Ce dépôt en est à ses débuts. Au banc, il fonctionne sur un Raspberry Pi Compute Module 5. La partie radio est simulée : il n'y a ni FPGA, ni étage RF, ni émetteur, et rien n'est émis.

---

## 📋 En un coup d'œil

| | |
|---|---|
| Version | `0.1.7` |
| Maturité | Fonctionnel |
| Technologies | Node.js 22.13+, TypeScript |
| Cible | Linux sur le module de calcul |
| Licence | GPL-3.0-or-later |
| Tests | 487 (`node --test`) |

## 📡 De quoi il s'agit

Le serveur de SYNWAVE : le point unique auquel les clients s'adressent pour l'API, l'état et l'orchestration.

SYNWAVE est un projet d'émetteur-excitateur numérique FM (87-108 MHz) et DAB (174-230 MHz) avec une sortie RF bas niveau pour amplificateurs externes. Ce sont des objectifs de conception, non des mesures.

## 🧩 Architecture

<p align="center">
  <img src="images/architecture.svg" alt="Architecture" width="100%">
</p>

Il propose HTTP, WebSocket et MQTT, prend ses contrats dans SYNWAVE-CORE et ne touche jamais directement le matériel. Studio, les applications et le SDK dépendent de lui, et non l'inverse.

### Vérifier les téléchargements

Les paquets d'une version sont signés avec Ed25519. La clé publique est [`synwave-update-key.pem`](https://github.com/JuanenRac/SYNWAVE-SERVER/blob/main/docs/synwave-update-key.pem) et les étapes pour vérifier un téléchargement sont dans [VERIFYING_DOWNLOADS.md](https://github.com/JuanenRac/SYNWAVE-SERVER/blob/main/docs/VERIFYING_DOWNLOADS.md) (en anglais).

## 🔧 Ce qui existe aujourd'hui

Un premier serveur TypeScript sur un sous-système simulé : état, télémétrie avec qualité et fraîcheur, alarmes, événements, transactions de configuration et six rôles d'utilisateur, avec des tests. Il indique à chaque appelant qui il est et ce que son rôle permet, et les tests échouent quand une route, une permission, un code d'erreur ou un message diffère des contrats OpenAPI et AsyncAPI de SYNWAVE-CORE. Personne ne peut se connecter sans fichier d'utilisateurs, il n'écoute que sur la machine locale et aucune requête ne peut le faire émettre. L'API, à l'état de brouillon, est décrite dans docs/API.md. Une demande de coupure RF n'est tenue pour faite que lorsque trois mesures simulées concordent ; jusque-là elle est demandée, puis, passé un délai, non confirmée, avec une alarme critique. Un administrateur peut mettre à jour les programmes depuis la dernière release GitHub ou depuis un paquet téléversé, seul ce qui est signé étant accepté ; les deux voies sont désactivées par défaut et rien n'a été essayé sur une machine réelle. Avec un dossier de données configuré, la configuration, les alarmes, l'audit et la dernière demande de coupure survivent à un redémarrage ; un administrateur gère des utilisateurs avec mot de passe et codes à usage unique facultatifs (désactivés tant que l'utilisateur ne les active pas) et fait des sauvegardes chiffrées. La vue de l'émetteur montre la référence de temps avec la durée restante sans elle et un verrou « local uniquement ». Une mise à jour des programmes exige aussi une seconde confirmation, la coupure confirmée et l'émetteur désarmé, et peut être planifiée. Un administrateur peut lire les informations, le journal et un diagnostic du serveur et le redémarrer, et les codes à usage unique ont des codes de récupération. Il gère aussi les réglages RDS et l'annonce trafic et écrit le texte de réglages de SYNWAVE-MUX ; aucun codeur ne les reçoit. Le journal d'audit est chaîné par empreintes et lisible par un rôle d'auditeur, et il tient un registre de nœuds simulés. Il fournit aussi des mesures FM et DAB simulées avec leur historique et leur export, permet de modifier et d'annuler des réglages, propose les valeurs de SYNWAVE-RF-ANALYZER en lecture seule (désactivé tant que son adresse n'est pas définie) et peut signaler les alarmes par webhook signé, syslog, courriel et Telegram, avec escalade ; chaque canal est désactivé tant qu'il n'est pas configuré et n'a été essayé qu'avec des substituts.

Les réglages RDS conservent aussi des façons d'afficher le nom de la station, des textes à tour de rôle, des sources de données, une grille hebdomadaire et des préréglages ; ce que SYNWAVE-MUX ne sait pas encore envoyer est signalé comme tel. Il a aussi une programmation du niveau de sortie sous une limite de licence (désactivée en usine ; elle ne fait que baisser le niveau, sur une sortie simulée ; un niveau saisi au-dessus de la limite est refusé) et il sert l'éditeur du multiplex des stations de radio par internet, avec un interrupteur par fonction : du logiciel avec un son réel, sans RF. Il permet aussi de régler les entrées et sorties réseau d'un multiplex (encodeurs ZeroMQ, changements en direct, autres destinations EDI) ; tout est désactivé tant qu'on ne le choisit pas. Les limites de l'analyseur RF déclenchent leurs propres avertissements, chacun avec son interrupteur. Il gère jusqu'à 8 sorties FM et 4 DAB à la fois (`GET /api/v1/outputs`), toutes simulées.

Une application peut trouver le serveur sur le réseau local (UDP 18546) : la découverte est activée d'origine et l'appairage par QR désactivé, un administrateur change l'un ou l'autre, et il faut toujours se connecter. Il a aussi des indicateurs de niveau, l'état du multiplex en un coup d'œil, la page de réception EDI de SYNWAVE-TOOLS (désactivée tant que son adresse n'est pas renseignée) et l'étalonnage de l'analyseur RF.

Depuis un client, un administrateur modifie les réglages du serveur (mises à jour, connexion, adresses), le niveleur général et les fichiers ETI et EDI des stations, et active ou désactive le service de l'analyseur RF là où l'installation le permet ; les réglages enregistrés font partie des sauvegardes. Une grille de programmation unique (désactivée d'usine) peut réunir programme, RDS, annonces et niveau de sortie dans un calendrier hebdomadaire avec jours fériés et événements datés, en gardant les grilles précédentes ; simulation.

Chaque équipement peut avoir un profil (FM, DAB ou les deux, et son modèle de puissance) que seule l'usine fixe, l'opération d'usine étant désactivée d'origine ; ce que le profil exclut ne peut pas être activé. L'écran de l'équipement peut être servi par son câble USB avec le programme `hmi-bridge` (désactivé d'origine ; voir docs/HMI_USB.md). Également désactivés d'origine : des rôles qu'un administrateur modifie depuis un client, des propositions de reprise après une coupure de secteur ou de relais en secours (une personne arme et active toujours), un enregistreur de ce qui passe à l'antenne et une boîte noire du superviseur. Les textes RDS peuvent aussi venir d'une source TCP, et le plan des porteuses RDS2 se règle et s'affiche en simulation seulement.

## 📸 Captures d'écran

Sortie réelle des commandes affichées, dessinée en image par `tools/screenshots.py` (workflow `Screenshots`). Toutes les valeurs sont simulées, ce ne sont pas des mesures sur du matériel.

<p align="center">
  <img src="docs/screenshots/health-and-system.png" alt="Santé et état du système" width="90%">
  <br>
  <sub>Santé et état du système</sub>
</p>

<p align="center">
  <img src="docs/screenshots/telemetry.png" alt="Mesures de télémétrie" width="90%">
  <br>
  <sub>Mesures de télémétrie</sub>
</p>

<p align="center">
  <img src="docs/screenshots/fault-and-alarms.png" alt="Un défaut simulé et l&#x27;alarme qu&#x27;il déclenche" width="90%">
  <br>
  <sub>Un défaut simulé et l'alarme qu'il déclenche</sub>
</p>

## 📊 État du projet

| Élément | État |
|---|---|
| Structure, tests et CI | 🟡 |
| Fonctions | 🟡 |
| Validation sur matériel réel | 🟡 |

🟡 commencé, 💡 prévu, 🔴 non fait.

## 📂 Structure du dépôt

```text
SYNWAVE-SERVER/
├── .github/
│       # Flux de travail et modèles
├── docs/
│       # Documentation et sources des figures
├── images/
│       # Bannière, icône et figures
├── schemas/
│       # Schémas JSON
├── src/
│       # Code source
├── tests/
│       # Tests
├── tools/
│       # Outils et validateur du dépôt
├── README.md, README_deu.md, README_fra.md, README_ita.md
│   README_jpn.md, README_por.md, README_spa.md, README_zho.md
│       # Ce document en huit langues
├── CODE_OF_CONDUCT.md, CONTRIBUTING.md, SECURITY.md
│   SUPPORT.md
│       # Contribution, conduite, sécurité et assistance
├── .gitattributes, .gitignore
│       # Réglages Git
├── .env.example, package-lock.json, package.json
│   tsconfig.json
│       # Configuration de compilation
├── build-test.bat, build-test.sh, build.bat, build.sh
│   run.bat, run.sh, test.bat, test.sh
│       # Lanceurs de compilation, test et exécution
├── CHANGELOG.md
│       # Historique des changements
├── LICENSE
│       # Texte de la licence
└── synwave.project.json
        # Manifeste du projet
```

<p align="center">
  <img src="images/repository-structure.svg" alt="Structure du dépôt" width="100%">
</p>

## 🚀 Prise en main

Vérifiez le dépôt, puis compilez et testez. Les compilations s'exécutent aussi sur GitHub Actions.

```bash
python tools/synwave_ci_validate.py
npm ci
npm run typecheck
npm run build
npm test
```

## 🛡️ Sécurité

Rien n'émet par défaut. L'armement est distinct de la configuration, l'inhibition RF matérielle indépendante a le dernier mot, et une valeur périmée ou absente est inconnue, jamais valide. Émettre exige une autorisation dans la plupart des pays.

## 🔗 Dépôts liés

**SYNWAVE** est composé de dépôts indépendants. Chacun a sa version, ses tests et son README ; voici toute la famille :

* **[SYNWAVE-CORE](https://github.com/JuanenRac/SYNWAVE-CORE)** - Le modèle commun de SYNWAVE : les contrats et définitions sur lesquels reposent les autres dépôts.
* **[SYNWAVE-DOCS](https://github.com/JuanenRac/SYNWAVE-DOCS)** - La documentation publique de SYNWAVE et les outils qui dessinent la marque et écrivent les README de tous les dépôts.
* **SYNWAVE-SERVER** (ce dépôt) - Le serveur de SYNWAVE : le point unique auquel les clients s'adressent pour l'API, l'état et l'orchestration.
* **[SYNWAVE-STUDIO](https://github.com/JuanenRac/SYNWAVE-STUDIO)** - L'application web pour configurer et exploiter SYNWAVE depuis un ordinateur.
* **[SYNWAVE-HMI](https://github.com/JuanenRac/SYNWAVE-HMI)** - La console locale de l'équipement, sur un écran tactile ESP32-P4.
* **[SYNWAVE-HMI-NETWORK](https://github.com/JuanenRac/SYNWAVE-HMI-NETWORK)** - Un panneau autonome pour l'établi ou le mur : un écran tactile ESP32-P4 de 10,1 pouces qui fonctionne seul et joint le serveur par Ethernet ou Wi-Fi.
* **[SYNWAVE-ANDROID](https://github.com/JuanenRac/SYNWAVE-ANDROID)** - L'application Android pour superviser et piloter SYNWAVE depuis un téléphone ou une tablette.
* **[SYNWAVE-IOS](https://github.com/JuanenRac/SYNWAVE-IOS)** - L'application iPhone pour superviser et piloter SYNWAVE, portage de l'application Android.
* **[SYNWAVE-WATCH-ANDROID](https://github.com/JuanenRac/SYNWAVE-WATCH-ANDROID)** - L'application Wear OS pour les alertes et un bref résumé de l'état au poignet.
* **[SYNWAVE-MEDIA](https://github.com/JuanenRac/SYNWAVE-MEDIA)** - Acquisition des médias : sources, tampons, rééchantillonnage et métadonnées avant l'encodage.
* **[SYNWAVE-ENCODER](https://github.com/JuanenRac/SYNWAVE-ENCODER)** - Les moteurs d'encodage de SYNWAVE, développés par le projet.
* **[SYNWAVE-MUX](https://github.com/JuanenRac/SYNWAVE-MUX)** - Multiplexage selon la norme de diffusion, pour la FM et le DAB.
* **[SYNWAVE-BROADCAST](https://github.com/JuanenRac/SYNWAVE-BROADCAST)** - Planification et coordination des services diffusés : profils, continuité et bascule.
* **[SYNWAVE-CONTROL](https://github.com/JuanenRac/SYNWAVE-CONTROL)** - La frontière entre les services et le matériel : abstraction, pilotes et supervision.
* **[SYNWAVE-FPGA](https://github.com/JuanenRac/SYNWAVE-FPGA)** - La conception FPGA : la partie temps réel du trajet du signal et ses protections matérielles.
* **[SYNWAVE-RF](https://github.com/JuanenRac/SYNWAVE-RF)** - Contrôle RF : profils, autorisation d'émettre, données d'étalonnage et télémétrie.
* **[SYNWAVE-RF-ANALYZER](https://github.com/JuanenRac/SYNWAVE-RF-ANALYZER)** - Acquisition et mesure sur un échantillon couplé du signal de sortie.
* **[SYNWAVE-HARDWARE](https://github.com/JuanenRac/SYNWAVE-HARDWARE)** - Les fichiers de conception de la carte porteuse : convertisseurs, horloges, RF bas niveau et verrouillage.
* **[SYNWAVE-PA](https://github.com/JuanenRac/SYNWAVE-PA)** - La conception d'étages de puissance FM et DAB séparés, avec filtres et refroidissement.
* **[SYNWAVE-POWER](https://github.com/JuanenRac/SYNWAVE-POWER)** - La conception des alimentations, de la distribution continue, des protections et de l'ordre de mise sous tension.
* **[SYNWAVE-FIRMWARE](https://github.com/JuanenRac/SYNWAVE-FIRMWARE)** - Le micrologiciel des contrôleurs des modules : étages de puissance, alimentations et superviseur auxiliaire.
* **[SYNWAVE-OS](https://github.com/JuanenRac/SYNWAVE-OS)** - L'image Linux du module de calcul, avec ses services, ses mises à jour et sa récupération.
* **[SYNWAVE-INFRA](https://github.com/JuanenRac/SYNWAVE-INFRA)** - Livraison : empaquetage, signature, listes de composants, déploiement et retour arrière.
* **[SYNWAVE-TOOLS](https://github.com/JuanenRac/SYNWAVE-TOOLS)** - Outils de développement : validateurs, diagnostic, analyse de journaux et aides de laboratoire.
* **[SYNWAVE-TEST](https://github.com/JuanenRac/SYNWAVE-TEST)** - Simulateurs, vecteurs de conformité et bancs d'essai pour tout l'écosystème.
* **[SYNWAVE-SDK](https://github.com/JuanenRac/SYNWAVE-SDK)** - Bibliothèques clientes pour les programmes qui utilisent l'API publique de SYNWAVE.
* **[SYNWAVE-UPDATER](https://github.com/JuanenRac/SYNWAVE-UPDATER)** - Trouve, installe et met à jour les dépôts SYNWAVE sur un ordinateur, un projet à la fois, en ligne de commande ou dans une fenêtre en huit langues.

## 👤 Auteur

**JuanenRac (Electro Hobby 3D)** · electrohobby3d@gmail.com

## 📄 Licence

Voir [LICENSE](LICENSE) (GPL-3.0-or-later).
