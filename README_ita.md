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
  <a href="README_fra.md">Français</a> |
  <b>Italiano</b> |
  <a href="README_jpn.md">日本語</a> |
  <a href="README_zho.md">简体中文</a> |
  <a href="README_por.md">Português</a>
</p>

**Il server di SYNWAVE: il punto unico con cui parlano i client per API, stato e orchestrazione.**

<p align="center">
  <img src="https://img.shields.io/badge/License-GPL%203.0--or--later-D90429.svg" alt="GPL-3.0-or-later">
  <img src="https://img.shields.io/badge/Language-TypeScript-5E656E.svg" alt="Language: TypeScript">
  <img src="https://img.shields.io/badge/Version-0.1.7-D90429.svg" alt="Version: 0.1.7">
  <img src="https://img.shields.io/badge/Maturity-functional-0B0B0D.svg" alt="Maturity: functional">
</p>

---

**Stato reale:** Questo repository è in una fase iniziale. Al banco, funziona su un Raspberry Pi Compute Module 5. La parte radio è simulata: non ci sono FPGA, stadio RF né trasmettitore, e nulla viene trasmesso.

---

## 📋 In breve

| | |
|---|---|
| Versione | `0.1.7` |
| Maturità | Funzionante |
| Tecnologie | Node.js 22.13+, TypeScript |
| Destinazione | Linux sul modulo di calcolo |
| Licenza | GPL-3.0-or-later |
| Test | 487 (`node --test`) |

## 📡 Che cos'è

Il server di SYNWAVE: il punto unico con cui parlano i client per API, stato e orchestrazione.

SYNWAVE è un progetto di trasmettitore ed eccitatore digitale FM (87-108 MHz) e DAB (174-230 MHz) con uscita RF a basso livello per amplificatori esterni. Sono obiettivi di progetto, non valori misurati.

## 🧩 Architettura

<p align="center">
  <img src="images/architecture.svg" alt="Architettura" width="100%">
</p>

Offre HTTP, WebSocket e MQTT, prende i contratti da SYNWAVE-CORE e non accede mai direttamente all'hardware. Studio, le app e l'SDK dipendono da lui, non il contrario.

### Verificare i download

I pacchetti di una versione sono firmati con Ed25519. La chiave pubblica è [`synwave-update-key.pem`](https://github.com/JuanenRac/SYNWAVE-SERVER/blob/main/docs/synwave-update-key.pem) e i passi per verificare un download sono in [VERIFYING_DOWNLOADS.md](https://github.com/JuanenRac/SYNWAVE-SERVER/blob/main/docs/VERIFYING_DOWNLOADS.md) (in inglese).

## 🔧 Cosa c'è oggi

Un primo server TypeScript su un sottosistema simulato: stato, telemetria con qualità e attualità, allarmi, eventi, transazioni di configurazione e sei ruoli utente, con test. Dice a ogni chiamante chi è e cosa permette il suo ruolo, e i test falliscono quando un percorso, un permesso, un codice di errore o un messaggio differisce dai contratti OpenAPI e AsyncAPI di SYNWAVE-CORE. Nessuno può accedere finché non gli si dà un file degli utenti, ascolta solo sul computer locale e nessuna richiesta può farlo trasmettere. L'API, in bozza, è in docs/API.md. Una richiesta di silenziamento RF è data per eseguita solo quando tre letture simulate concordano; fino ad allora risulta richiesta e, scaduto un termine, non confermata, con un allarme critico. Un amministratore può aggiornare i programmi dall'ultima release di GitHub o da un pacchetto caricato, e viene accettato solo ciò che è firmato; entrambe le vie sono disattivate per impostazione predefinita e nulla è stato provato su una macchina reale. Con una cartella dei dati configurata, la configurazione, gli allarmi, l'audit e l'ultima richiesta di silenziamento sopravvivono a un riavvio; un amministratore gestisce utenti con password e codici monouso facoltativi (disattivati finché l'utente non li attiva) e crea backup cifrati. La vista del trasmettitore mostra il riferimento di tempo con il tempo rimasto senza di esso e un blocco «solo locale». Un aggiornamento dei programmi richiede anche una seconda conferma, il silenziamento confermato e il trasmettitore disarmato, e si può pianificare. Un amministratore può leggere informazioni, registro e un rapporto diagnostico del server e riavviarlo, e i codici monouso hanno codici di recupero. Gestisce inoltre le impostazioni RDS e l'annuncio sul traffico e scrive il testo di impostazioni di SYNWAVE-MUX; nessun codificatore li riceve. Il registro di audit è concatenato con hash e leggibile da un ruolo di revisore, e tiene un registro di nodi simulati. Fornisce inoltre letture FM e DAB simulate con storico ed esportazione, permette di modificare e annullare le impostazioni, offre i valori di SYNWAVE-RF-ANALYZER in sola lettura (spento finché non se ne imposta l'indirizzo) e può segnalare gli allarmi con webhook firmato, syslog, e-mail e Telegram, con escalation; ogni canale è spento finché non viene configurato ed è stato provato solo con sostituti.

Le impostazioni RDS contengono anche modi di mostrare il nome dell'emittente, testi a turni, sorgenti di dati, un palinsesto settimanale e preimpostazioni; ciò che SYNWAVE-MUX non può ancora inviare è indicato come tale. Ha inoltre un orario del livello di uscita entro un limite di licenza (spento di fabbrica; abbassa soltanto il livello, su un'uscita simulata; un livello scritto oltre il limite è rifiutato) e serve l'editor del multiplex delle radio via internet, con un interruttore per ogni funzione: software con audio reale, senza RF. Attraverso di esso si impostano anche gli ingressi e le uscite di rete di un multiplex (codificatori ZeroMQ, modifiche in diretta, altre destinazioni EDI); tutto spento finché non lo si sceglie. I limiti dell'analizzatore RF generano avvisi propri, ciascuno con il suo interruttore. Gestisce fino a 8 uscite FM e 4 DAB insieme (`GET /api/v1/outputs`), tutte simulate.

Un'app può trovare il server nella rete locale (UDP 18546): la ricerca è attiva di fabbrica e l'abbinamento con QR è spento, un amministratore cambia l'una o l'altro, e serve comunque accedere. Ha anche indicatori di livello, lo stato del multiplex a colpo d'occhio, la pagina di ricezione EDI di SYNWAVE-TOOLS (spenta finché non se ne indica l'indirizzo) e la calibrazione dell'analizzatore RF.

Da un client un amministratore modifica le impostazioni del server (aggiornamenti, accesso, indirizzi), il livellatore generale e i file ETI ed EDI delle stazioni, e accende o spegne il servizio dell'analizzatore RF dove l'installazione lo consente; le impostazioni salvate fanno parte delle copie di sicurezza. Un palinsesto unico (spento di fabbrica) può riunire programma, RDS, avvisi e livello di uscita in un calendario settimanale con festività ed eventi datati, mantenendo le programmazioni precedenti; simulazione.

Ogni apparato può avere un profilo (FM, DAB o entrambi, e il suo modello di potenza) che solo la fabbrica fissa, con l'operazione di fabbrica disattivata di serie; ciò che il profilo esclude non si può attivare. Lo schermo dell'apparato può essere servito dal cavo USB con il programma `hmi-bridge` (disattivato di serie; vedere docs/HMI_USB.md). Anche disattivati di serie: ruoli che un amministratore modifica da un client, proposte di ripresa dopo un'interruzione di rete elettrica o di subentro come riserva (l'armamento e l'attivazione restano a una persona), un registratore di ciò che va in onda e una scatola nera del supervisore. I testi RDS possono arrivare anche da una sorgente TCP, e il piano delle portanti RDS2 si imposta e si mostra solo in simulazione.

## 📸 Schermate

Output reale dei comandi mostrati, disegnato come immagine da `tools/screenshots.py` (workflow `Screenshots`). Tutti i valori sono simulati, non misure su hardware.

<p align="center">
  <img src="docs/screenshots/health-and-system.png" alt="Salute e stato del sistema" width="90%">
  <br>
  <sub>Salute e stato del sistema</sub>
</p>

<p align="center">
  <img src="docs/screenshots/telemetry.png" alt="Letture di telemetria" width="90%">
  <br>
  <sub>Letture di telemetria</sub>
</p>

<p align="center">
  <img src="docs/screenshots/fault-and-alarms.png" alt="Un guasto simulato e l&#x27;allarme che genera" width="90%">
  <br>
  <sub>Un guasto simulato e l'allarme che genera</sub>
</p>

## 📊 Stato del progetto

| Voce | Stato |
|---|---|
| Struttura, test e CI | 🟡 |
| Funzioni | 🟡 |
| Validazione su hardware reale | 🟡 |

🟡 avviato, 💡 previsto, 🔴 non fatto.

## 📂 Struttura del repository

```text
SYNWAVE-SERVER/
├── .github/
│       # Flussi di lavoro e modelli
├── docs/
│       # Documentazione e sorgenti delle figure
├── images/
│       # Banner, icona e figure
├── schemas/
│       # Schemi JSON
├── src/
│       # Codice sorgente
├── tests/
│       # Test
├── tools/
│       # Strumenti e validatore
├── README.md, README_deu.md, README_fra.md, README_ita.md
│   README_jpn.md, README_por.md, README_spa.md, README_zho.md
│       # Questo documento in otto lingue
├── CODE_OF_CONDUCT.md, CONTRIBUTING.md, SECURITY.md
│   SUPPORT.md
│       # Contributi, condotta, sicurezza e supporto
├── .gitattributes, .gitignore
│       # Impostazioni Git
├── .env.example, package-lock.json, package.json
│   tsconfig.json
│       # Configurazione di build
├── build-test.bat, build-test.sh, build.bat, build.sh
│   run.bat, run.sh, test.bat, test.sh
│       # Avviatori per compilare, provare ed eseguire
├── CHANGELOG.md
│       # Cronologia delle modifiche
├── LICENSE
│       # Testo della licenza
└── synwave.project.json
        # Manifesto del progetto
```

<p align="center">
  <img src="images/repository-structure.svg" alt="Struttura del repository" width="100%">
</p>

## 🚀 Primi passi

Controllate il repository, poi compilate e provate. Le compilazioni vengono eseguite anche su GitHub Actions.

```bash
python tools/synwave_ci_validate.py
npm ci
npm run typecheck
npm run build
npm test
```

## 🛡️ Sicurezza

Nulla trasmette per impostazione predefinita. Armare è distinto dal configurare, l'inibizione RF hardware indipendente ha l'ultima parola e un dato scaduto o mancante è sconosciuto, mai valido. Trasmettere richiede una licenza nella maggior parte dei paesi.

## 🔗 Repository collegati

**SYNWAVE** è formato da repository indipendenti. Ognuno ha la sua versione, i suoi test e il suo README; questa è l'intera famiglia:

* **[SYNWAVE-CORE](https://github.com/JuanenRac/SYNWAVE-CORE)** - Il modello comune di SYNWAVE: i contratti e le definizioni su cui si basano gli altri repository.
* **[SYNWAVE-DOCS](https://github.com/JuanenRac/SYNWAVE-DOCS)** - La documentazione pubblica di SYNWAVE e gli strumenti che disegnano il marchio e scrivono i README di tutti i repository.
* **SYNWAVE-SERVER** (questo repository) - Il server di SYNWAVE: il punto unico con cui parlano i client per API, stato e orchestrazione.
* **[SYNWAVE-STUDIO](https://github.com/JuanenRac/SYNWAVE-STUDIO)** - L'applicazione web per configurare e usare SYNWAVE da un computer.
* **[SYNWAVE-HMI](https://github.com/JuanenRac/SYNWAVE-HMI)** - La console locale dell'apparato, su un display touch ESP32-P4.
* **[SYNWAVE-HMI-NETWORK](https://github.com/JuanenRac/SYNWAVE-HMI-NETWORK)** - Un pannello autonomo per il banco o la parete: uno schermo touch ESP32-P4 da 10,1 pollici che funziona da solo e raggiunge il server via Ethernet o Wi-Fi.
* **[SYNWAVE-ANDROID](https://github.com/JuanenRac/SYNWAVE-ANDROID)** - L'app Android per supervisionare e controllare SYNWAVE da telefono o tablet.
* **[SYNWAVE-IOS](https://github.com/JuanenRac/SYNWAVE-IOS)** - L'app per iPhone per supervisionare e controllare SYNWAVE, adattamento di quella Android.
* **[SYNWAVE-WATCH-ANDROID](https://github.com/JuanenRac/SYNWAVE-WATCH-ANDROID)** - L'app Wear OS per avvisi e un breve riepilogo dello stato al polso.
* **[SYNWAVE-MEDIA](https://github.com/JuanenRac/SYNWAVE-MEDIA)** - Acquisizione dei contenuti: sorgenti, buffer, ricampionamento e metadati prima della codifica.
* **[SYNWAVE-ENCODER](https://github.com/JuanenRac/SYNWAVE-ENCODER)** - I motori di codifica di SYNWAVE, sviluppati dal progetto.
* **[SYNWAVE-MUX](https://github.com/JuanenRac/SYNWAVE-MUX)** - Multiplazione secondo lo standard di diffusione, per FM e DAB.
* **[SYNWAVE-BROADCAST](https://github.com/JuanenRac/SYNWAVE-BROADCAST)** - Pianificazione e coordinamento dei servizi in onda: profili, continuità e failover.
* **[SYNWAVE-CONTROL](https://github.com/JuanenRac/SYNWAVE-CONTROL)** - Il confine tra i servizi e l'hardware: astrazione, driver e supervisione.
* **[SYNWAVE-FPGA](https://github.com/JuanenRac/SYNWAVE-FPGA)** - Il progetto FPGA: la parte in tempo reale del percorso del segnale e le sue protezioni hardware.
* **[SYNWAVE-RF](https://github.com/JuanenRac/SYNWAVE-RF)** - Controllo RF: profili, permesso di trasmissione, dati di calibrazione e telemetria.
* **[SYNWAVE-RF-ANALYZER](https://github.com/JuanenRac/SYNWAVE-RF-ANALYZER)** - Acquisizione e misura su un campione accoppiato del segnale in uscita.
* **[SYNWAVE-HARDWARE](https://github.com/JuanenRac/SYNWAVE-HARDWARE)** - I file di progetto della scheda carrier: convertitori, clock, RF a basso livello e interblocco.
* **[SYNWAVE-PA](https://github.com/JuanenRac/SYNWAVE-PA)** - Il progetto di stadi di potenza FM e DAB separati, con filtri e raffreddamento.
* **[SYNWAVE-POWER](https://github.com/JuanenRac/SYNWAVE-POWER)** - Il progetto di alimentatori, distribuzione in continua, protezioni e sequenza di accensione.
* **[SYNWAVE-FIRMWARE](https://github.com/JuanenRac/SYNWAVE-FIRMWARE)** - Il firmware dei controllori nei moduli: stadi di potenza, alimentatori e supervisore ausiliario.
* **[SYNWAVE-OS](https://github.com/JuanenRac/SYNWAVE-OS)** - L'immagine Linux del modulo di calcolo, con servizi, aggiornamenti e ripristino.
* **[SYNWAVE-INFRA](https://github.com/JuanenRac/SYNWAVE-INFRA)** - Distribuzione: pacchetti, firma, elenchi dei componenti, installazione e ripristino.
* **[SYNWAVE-TOOLS](https://github.com/JuanenRac/SYNWAVE-TOOLS)** - Strumenti di sviluppo: validatori, diagnostica, analisi dei log e ausili da laboratorio.
* **[SYNWAVE-TEST](https://github.com/JuanenRac/SYNWAVE-TEST)** - Simulatori, vettori di conformità e banchi di prova per tutto l'ecosistema.
* **[SYNWAVE-SDK](https://github.com/JuanenRac/SYNWAVE-SDK)** - Librerie client per i programmi che usano l'API pubblica di SYNWAVE.
* **[SYNWAVE-UPDATER](https://github.com/JuanenRac/SYNWAVE-UPDATER)** - Trova, installa e aggiorna i repository SYNWAVE su un computer, un progetto alla volta, da riga di comando o da una finestra in otto lingue.

## 👤 Autore

**JuanenRac (Electro Hobby 3D)** · electrohobby3d@gmail.com

## 📄 Licenza

Vedi [LICENSE](LICENSE) (GPL-3.0-or-later).
