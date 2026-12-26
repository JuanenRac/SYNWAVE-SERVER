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
  <b>Deutsch</b> |
  <a href="README_fra.md">Français</a> |
  <a href="README_ita.md">Italiano</a> |
  <a href="README_jpn.md">日本語</a> |
  <a href="README_zho.md">简体中文</a> |
  <a href="README_por.md">Português</a>
</p>

**Der Server von SYNWAVE: der einzige Ansprechpunkt der Clients für API, Zustand und Orchestrierung.**

<p align="center">
  <img src="https://img.shields.io/badge/License-GPL%203.0--or--later-D90429.svg" alt="GPL-3.0-or-later">
  <img src="https://img.shields.io/badge/Language-TypeScript-5E656E.svg" alt="Language: TypeScript">
  <img src="https://img.shields.io/badge/Version-0.1.7-D90429.svg" alt="Version: 0.1.7">
  <img src="https://img.shields.io/badge/Maturity-functional-0B0B0D.svg" alt="Maturity: functional">
</p>

---

**Ehrlicher Stand:** Dieses Repository ist in einer frühen Phase. Am Prüftisch läuft es auf einem Raspberry Pi Compute Module 5. Der Funkteil ist simuliert: Es gibt weder FPGA noch HF-Stufe noch Sender, und nichts wird gesendet.

---

## 📋 Auf einen Blick

| | |
|---|---|
| Version | `0.1.7` |
| Reifegrad | Funktionsfähig |
| Technik | Node.js 22.13+, TypeScript |
| Ziel | Linux auf dem Rechenmodul |
| Lizenz | GPL-3.0-or-later |
| Tests | 487 (`node --test`) |

## 📡 Worum es geht

Der Server von SYNWAVE: der einzige Ansprechpunkt der Clients für API, Zustand und Orchestrierung.

SYNWAVE ist ein Projekt für einen digitalen FM- (87-108 MHz) und DAB-Sender und -Steuersender (174-230 MHz) mit HF-Kleinsignalausgang für externe Verstärker. Es sind Entwurfsziele, keine Messwerte.

## 🧩 Architektur

<p align="center">
  <img src="images/architecture.svg" alt="Architektur" width="100%">
</p>

Er bietet HTTP, WebSocket und MQTT, übernimmt seine Verträge aus SYNWAVE-CORE und greift nie direkt auf Hardware zu. Studio, Apps und SDK hängen von ihm ab, nicht umgekehrt.

### Downloads prüfen

Die Pakete einer Version sind mit Ed25519 signiert. Der öffentliche Schlüssel ist [`synwave-update-key.pem`](https://github.com/JuanenRac/SYNWAVE-SERVER/blob/main/docs/synwave-update-key.pem), die Schritte zum Prüfen eines Downloads stehen in [VERIFYING_DOWNLOADS.md](https://github.com/JuanenRac/SYNWAVE-SERVER/blob/main/docs/VERIFYING_DOWNLOADS.md) (auf Englisch).

## 🔧 Was heute vorhanden ist

Ein erster TypeScript-Server über einem simulierten Teilsystem: Zustand, Telemetrie mit Qualität und Aktualität, Alarme, Ereignisse, Konfigurationstransaktionen und sechs Benutzerrollen, mit Tests. Er sagt jedem Aufrufer, wer er ist und was seine Rolle erlaubt, und Tests schlagen fehl, wenn eine Route, eine Berechtigung, ein Fehlercode oder eine Nachricht von den OpenAPI- und AsyncAPI-Verträgen von SYNWAVE-CORE abweicht. Ohne Benutzerdatei kann sich niemand anmelden, er lauscht nur auf dem eigenen Rechner, und keine Anfrage kann ihn zum Senden bringen. Der API-Entwurf steht in docs/API.md. Eine Anforderung zur HF-Stummschaltung gilt erst als erledigt, wenn drei simulierte Messwerte übereinstimmen; bis dahin ist sie angefordert und nach Ablauf einer Frist unbestätigt, mit kritischem Alarm. Ein Administrator kann die Programme aus dem neuesten GitHub-Release oder aus einem hochgeladenen Paket aktualisieren, angenommen wird nur Signiertes; beide Wege sind standardmäßig abgeschaltet, und nichts davon wurde auf einer echten Maschine erprobt. Mit eingestelltem Datenordner überstehen Konfiguration, Alarme, Audit und die letzte Stummschaltanforderung einen Neustart; ein Administrator verwaltet Benutzer mit Passwort und optionalen Einmalcodes (aus, bis ein Benutzer sie einschaltet) und erstellt verschlüsselte Sicherungen. Die Senderansicht zeigt die Zeitreferenz mit der ohne sie verbleibenden Zeit und eine Sperre „nur lokal“. Ein Programm-Update verlangt zudem eine zweite Bestätigung, bestätigte Stummschaltung und einen entschärften Sender und kann zeitlich geplant werden. Ein Administrator kann Informationen, Protokoll und einen Diagnosebericht des Servers lesen und ihn neu starten, und zu den Einmalcodes gibt es Wiederherstellungscodes. Er verwaltet außerdem die RDS-Einstellungen und die Verkehrsdurchsage und schreibt den Einstellungstext von SYNWAVE-MUX; kein Encoder empfängt sie. Das Audit ist mit Hashes verkettet und von einer Auditor-Rolle lesbar, und er führt ein Verzeichnis simulierter Knoten. Außerdem liefert er simulierte FM- und DAB-Messwerte mit Verlauf und Export, lässt Einstellungen ändern und zurücksetzen, bietet die Werte von SYNWAVE-RF-ANALYZER nur lesend an (aus, bis dessen Adresse gesetzt ist) und kann Alarme per signiertem Webhook, Syslog, E-Mail und Telegram melden, mit Eskalation; jeder Kanal ist aus, bis er konfiguriert wird, und wurde nur gegen Attrappen erprobt.

Die RDS-Einstellungen enthalten außerdem Darstellungsarten des Sendernamens, abwechselnde Texte, Datenquellen, einen Wochenplan und gespeicherte Voreinstellungen; was SYNWAVE-MUX noch nicht senden kann, wird so benannt. Dazu kommt ein Zeitplan des Ausgangspegels unter einer lizenzierten Grenze (ab Werk aus; er senkt den Pegel nur, an einem simulierten Ausgang; ein Pegel über der Grenze wird abgelehnt), und der Server bedient den Multiplex-Editor für Internetradio-Streams, mit einem Schalter für jede Funktion: Software mit echtem Audio, ohne HF. Darüber lassen sich auch die Netzwerkein- und -ausgänge eines Multiplex einstellen (ZeroMQ-Encoder, Änderungen im Betrieb, weitere EDI-Ziele); alles aus, bis es gewählt wird. Die Grenzwerte des HF-Analysators lösen eigene Warnungen aus, jede mit ihrem Schalter. Er verwaltet bis zu 8 UKW- und 4 DAB-Ausgänge gleichzeitig (`GET /api/v1/outputs`), alle simuliert.

Eine App kann den Server im lokalen Netz finden (UDP 18546): Die Suche ist ab Werk eingeschaltet, das Koppeln per QR ausgeschaltet, ein Administrator schaltet beides um, und eine Anmeldung bleibt nötig. Dazu kommen Pegelanzeigen, der Zustand des Multiplex auf einen Blick, die EDI-Empfangsseite von SYNWAVE-TOOLS (aus, bis ihre Adresse eingetragen ist) und die Kalibrierung des HF-Analysators.

Von einem Client aus ändert ein Administrator die Servereinstellungen (Updates, Anmeldung, Adressen), den allgemeinen Lautheitsregler und die ETI- und EDI-Dateien der Sender und schaltet den Dienst des HF-Analysators, wo die Installation es erlaubt; die gespeicherten Einstellungen gehören zu den Sicherungen. Ein einziger Programmplan (ab Werk aus) kann Programm, RDS, Durchsagen und Ausgangspegel in einem Wochenkalender mit Feiertagen und datierten Ereignissen zusammenführen; die bisherigen Zeitpläne bleiben erhalten; Simulation.

Jedes Gerät kann ein Geräteprofil haben (UKW, DAB oder beides, und sein Leistungsmodell), das nur das Werk festlegt; die Werksfunktion ist ab Werk aus, und was das Profil ausschließt, lässt sich nicht einschalten. Den Bildschirm des Geräts kann das Programm `hmi-bridge` über sein USB-Kabel bedienen (ab Werk aus; siehe docs/HMI_USB.md). Ebenfalls ab Werk aus: Rollen, die ein Administrator von einem Client aus bearbeitet, Angebote zur Wiederaufnahme nach einem Netzausfall oder zur Übernahme als Reserve (scharfschalten und senden muss weiterhin ein Mensch), ein Mitschnitt der Ausstrahlung und eine Blackbox des Supervisors. RDS-Texte können auch aus einer TCP-Quelle kommen; der Plan der RDS2-Träger wird nur in der Simulation gesetzt und angezeigt.

## 📸 Bildschirmfotos

Echte Ausgabe der gezeigten Befehle, als Bild gezeichnet von `tools/screenshots.py` (Workflow `Screenshots`). Alle Werte sind simuliert, keine Messungen an Hardware.

<p align="center">
  <img src="docs/screenshots/health-and-system.png" alt="Zustand und Systemstatus" width="90%">
  <br>
  <sub>Zustand und Systemstatus</sub>
</p>

<p align="center">
  <img src="docs/screenshots/telemetry.png" alt="Telemetriewerte" width="90%">
  <br>
  <sub>Telemetriewerte</sub>
</p>

<p align="center">
  <img src="docs/screenshots/fault-and-alarms.png" alt="Ein simulierter Fehler und der ausgelöste Alarm" width="90%">
  <br>
  <sub>Ein simulierter Fehler und der ausgelöste Alarm</sub>
</p>

## 📊 Projektstatus

| Punkt | Stand |
|---|---|
| Struktur, Tests und CI | 🟡 |
| Funktionen | 🟡 |
| Prüfung auf echter Hardware | 🟡 |

🟡 begonnen, 💡 geplant, 🔴 nicht erfolgt.

## 📂 Aufbau des Repositorys

```text
SYNWAVE-SERVER/
├── .github/
│       # Workflows und Vorlagen
├── docs/
│       # Dokumentation und Grafikquellen
├── images/
│       # Banner, Symbol und Grafiken
├── schemas/
│       # JSON-Schemas
├── src/
│       # Quellcode
├── tests/
│       # Tests
├── tools/
│       # Werkzeuge und Prüfskript
├── README.md, README_deu.md, README_fra.md, README_ita.md
│   README_jpn.md, README_por.md, README_spa.md, README_zho.md
│       # Dieses Dokument in acht Sprachen
├── CODE_OF_CONDUCT.md, CONTRIBUTING.md, SECURITY.md
│   SUPPORT.md
│       # Mitarbeit, Verhalten, Sicherheit und Support
├── .gitattributes, .gitignore
│       # Git-Einstellungen
├── .env.example, package-lock.json, package.json
│   tsconfig.json
│       # Build-Konfiguration
├── build-test.bat, build-test.sh, build.bat, build.sh
│   run.bat, run.sh, test.bat, test.sh
│       # Startskripte für Bauen, Testen und Ausführen
├── CHANGELOG.md
│       # Änderungsverlauf
├── LICENSE
│       # Lizenztext
└── synwave.project.json
        # Projektmanifest
```

<p align="center">
  <img src="images/repository-structure.svg" alt="Aufbau des Repositorys" width="100%">
</p>

## 🚀 Erste Schritte

Prüfen Sie das Repository, dann bauen und testen Sie es. Builds laufen auch in GitHub Actions.

```bash
python tools/synwave_ci_validate.py
npm ci
npm run typecheck
npm run build
npm test
```

## 🛡️ Sicherheit

Standardmäßig wird nichts gesendet. Scharfschalten ist vom Konfigurieren getrennt, die unabhängige Hardware-HF-Sperre hat das letzte Wort, und ein veralteter oder fehlender Wert ist unbekannt, nie gültig. Senden erfordert in den meisten Ländern eine Lizenz.

## 🔗 Verwandte Repositorys

**SYNWAVE** besteht aus unabhängigen Repositorys. Jedes hat seine eigene Version, eigene Tests und ein eigenes README; das ist die ganze Familie:

* **[SYNWAVE-CORE](https://github.com/JuanenRac/SYNWAVE-CORE)** - Das gemeinsame Modell von SYNWAVE: die Verträge und Definitionen, auf denen die anderen Repositorys aufbauen.
* **[SYNWAVE-DOCS](https://github.com/JuanenRac/SYNWAVE-DOCS)** - Die öffentliche Dokumentation von SYNWAVE und die Werkzeuge, die die Marke zeichnen und die README-Dateien aller Repositorys schreiben.
* **SYNWAVE-SERVER** (dieses Repository) - Der Server von SYNWAVE: der einzige Ansprechpunkt der Clients für API, Zustand und Orchestrierung.
* **[SYNWAVE-STUDIO](https://github.com/JuanenRac/SYNWAVE-STUDIO)** - Die Webanwendung, um SYNWAVE von einem Computer aus zu konfigurieren und zu bedienen.
* **[SYNWAVE-HMI](https://github.com/JuanenRac/SYNWAVE-HMI)** - Die lokale Bedienkonsole des Geräts auf einem ESP32-P4-Touchdisplay.
* **[SYNWAVE-HMI-NETWORK](https://github.com/JuanenRac/SYNWAVE-HMI-NETWORK)** - Ein eigenständiges Bedienpult für Werkbank oder Wand: ein 10,1-Zoll-Touchbildschirm mit ESP32-P4, der für sich allein arbeitet und den Server über Ethernet oder WLAN erreicht.
* **[SYNWAVE-ANDROID](https://github.com/JuanenRac/SYNWAVE-ANDROID)** - Die Android-App, um SYNWAVE vom Telefon oder Tablet aus zu überwachen und zu steuern.
* **[SYNWAVE-IOS](https://github.com/JuanenRac/SYNWAVE-IOS)** - Die iPhone-App, um SYNWAVE zu überwachen und zu steuern, eine Portierung der Android-App.
* **[SYNWAVE-WATCH-ANDROID](https://github.com/JuanenRac/SYNWAVE-WATCH-ANDROID)** - Die Wear-OS-App für Warnungen und eine kurze Statusübersicht am Handgelenk.
* **[SYNWAVE-MEDIA](https://github.com/JuanenRac/SYNWAVE-MEDIA)** - Medieneingang: Quellen, Puffer, Resampling und Metadaten vor der Codierung.
* **[SYNWAVE-ENCODER](https://github.com/JuanenRac/SYNWAVE-ENCODER)** - Die projekteigenen Codierungs-Engines von SYNWAVE.
* **[SYNWAVE-MUX](https://github.com/JuanenRac/SYNWAVE-MUX)** - Multiplexing je nach Rundfunkstandard, für FM und DAB.
* **[SYNWAVE-BROADCAST](https://github.com/JuanenRac/SYNWAVE-BROADCAST)** - Planung und Koordination der ausgestrahlten Dienste: Profile, Kontinuität und Ausfallumschaltung.
* **[SYNWAVE-CONTROL](https://github.com/JuanenRac/SYNWAVE-CONTROL)** - Die Grenze zwischen Diensten und Hardware: Abstraktion, Treiber und Überwachung.
* **[SYNWAVE-FPGA](https://github.com/JuanenRac/SYNWAVE-FPGA)** - Das FPGA-Design: der Echtzeitteil des Signalwegs und seine Schutzlogik.
* **[SYNWAVE-RF](https://github.com/JuanenRac/SYNWAVE-RF)** - HF-Steuerung: Profile, Sendefreigabe, Kalibrierdaten und Telemetrie.
* **[SYNWAVE-RF-ANALYZER](https://github.com/JuanenRac/SYNWAVE-RF-ANALYZER)** - Erfassung und Messung an einer ausgekoppelten Probe des Ausgangssignals.
* **[SYNWAVE-HARDWARE](https://github.com/JuanenRac/SYNWAVE-HARDWARE)** - Die Entwurfsdateien der Trägerplatine: Wandler, Takte, HF-Kleinsignal und Verriegelung.
* **[SYNWAVE-PA](https://github.com/JuanenRac/SYNWAVE-PA)** - Der Entwurf getrennter FM- und DAB-Endstufen mit Filtern und Kühlung.
* **[SYNWAVE-POWER](https://github.com/JuanenRac/SYNWAVE-POWER)** - Der Entwurf von Stromversorgung, Gleichstromverteilung, Schutz und Einschaltreihenfolge.
* **[SYNWAVE-FIRMWARE](https://github.com/JuanenRac/SYNWAVE-FIRMWARE)** - Die Firmware der Controller in den Modulen: Endstufenpaletten, Netzteile und Hilfsüberwachung.
* **[SYNWAVE-OS](https://github.com/JuanenRac/SYNWAVE-OS)** - Das Linux-Abbild des Rechenmoduls mit Diensten, Aktualisierung und Wiederherstellung.
* **[SYNWAVE-INFRA](https://github.com/JuanenRac/SYNWAVE-INFRA)** - Auslieferung: Paketierung, Signierung, Komponentenlisten, Bereitstellung und Rücknahme.
* **[SYNWAVE-TOOLS](https://github.com/JuanenRac/SYNWAVE-TOOLS)** - Entwicklerwerkzeuge: Prüfer, Diagnose, Protokollanalyse und Laborhilfen.
* **[SYNWAVE-TEST](https://github.com/JuanenRac/SYNWAVE-TEST)** - Simulatoren, Konformitätsvektoren und Prüfstände für das gesamte Ökosystem.
* **[SYNWAVE-SDK](https://github.com/JuanenRac/SYNWAVE-SDK)** - Client-Bibliotheken für Programme, die die öffentliche API von SYNWAVE nutzen.
* **[SYNWAVE-UPDATER](https://github.com/JuanenRac/SYNWAVE-UPDATER)** - Findet, installiert und aktualisiert die SYNWAVE-Repositorys auf einem Rechner, Projekt für Projekt, per Kommandozeile oder in einem Fenster in acht Sprachen.

## 👤 Autor

**JuanenRac (Electro Hobby 3D)** · electrohobby3d@gmail.com

## 📄 Lizenz

Siehe [LICENSE](LICENSE) (GPL-3.0-or-later).
