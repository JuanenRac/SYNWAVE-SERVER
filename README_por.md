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
  <a href="README_ita.md">Italiano</a> |
  <a href="README_jpn.md">日本語</a> |
  <a href="README_zho.md">简体中文</a> |
  <b>Português</b>
</p>

**O servidor do SYNWAVE: o ponto único com que os clientes falam para a API, o estado e a orquestração.**

<p align="center">
  <img src="https://img.shields.io/badge/License-GPL%203.0--or--later-D90429.svg" alt="GPL-3.0-or-later">
  <img src="https://img.shields.io/badge/Language-TypeScript-5E656E.svg" alt="Language: TypeScript">
  <img src="https://img.shields.io/badge/Version-0.1.7-D90429.svg" alt="Version: 0.1.7">
  <img src="https://img.shields.io/badge/Maturity-functional-0B0B0D.svg" alt="Maturity: functional">
</p>

---

**Estado real:** Este repositório está numa fase inicial. Em bancada, funciona num Raspberry Pi Compute Module 5. A parte de rádio é simulada: não há FPGA, andar de RF nem emissor, e nada é transmitido.

---

## 📋 Resumo

| | |
|---|---|
| Versão | `0.1.7` |
| Maturidade | Funcional |
| Tecnologia | Node.js 22.13+, TypeScript |
| Destino | Linux no módulo de computação |
| Licença | GPL-3.0-or-later |
| Testes | 487 (`node --test`) |

## 📡 O que é

O servidor do SYNWAVE: o ponto único com que os clientes falam para a API, o estado e a orquestração.

O SYNWAVE é um projeto de emissor e excitador digital FM (87-108 MHz) e DAB (174-230 MHz) com saída RF de baixo nível para amplificadores externos. São objetivos de desenho, não valores medidos.

## 🧩 Arquitetura

<p align="center">
  <img src="images/architecture.svg" alt="Arquitetura" width="100%">
</p>

Disponibiliza HTTP, WebSocket e MQTT, vai buscar os contratos ao SYNWAVE-CORE e nunca toca diretamente no hardware. O Studio, as aplicações e o SDK dependem dele, e não o contrário.

### Verificar as transferências

Os pacotes de cada versão publicada são assinados com Ed25519. A chave pública é [`synwave-update-key.pem`](https://github.com/JuanenRac/SYNWAVE-SERVER/blob/main/docs/synwave-update-key.pem) e os passos para verificar uma transferência estão em [VERIFYING_DOWNLOADS.md](https://github.com/JuanenRac/SYNWAVE-SERVER/blob/main/docs/VERIFYING_DOWNLOADS.md) (em inglês).

## 🔧 O que existe hoje

Um primeiro servidor TypeScript sobre um subsistema simulado: estado, telemetria com qualidade e frescura, alarmes, eventos, transações de configuração e seis funções de utilizador, com testes. Diz a cada chamador quem é e o que a sua função permite, e os testes falham quando uma rota, uma permissão, um código de erro ou uma mensagem difere dos contratos OpenAPI e AsyncAPI do SYNWAVE-CORE. Ninguém consegue entrar sem um ficheiro de utilizadores, só escuta no próprio computador e nenhum pedido o faz emitir. A API, em rascunho, está em docs/API.md. Um pedido de silêncio de RF só é dado como feito quando três leituras simuladas concordam; até lá fica como pedido e, passado um prazo, como não confirmado, com um alarme crítico. Um administrador pode atualizar os programas a partir da última release do GitHub ou de um pacote carregado, aceitando-se apenas o que está assinado; as duas vias vêm desligadas e nada foi experimentado numa máquina real. Com uma pasta de dados definida, a configuração, os alarmes, a auditoria e o último pedido de silêncio sobrevivem a um reinício; um administrador gere utilizadores com palavra-passe e códigos de uso único opcionais (desligados até cada utilizador os ativar) e faz cópias de segurança cifradas. A vista do emissor mostra a referência de tempo com o tempo que resta sem ela e um bloqueio «apenas local». Atualizar os programas exige ainda uma segunda confirmação, o silêncio confirmado e o emissor desarmado, e pode ser agendado. Um administrador pode ler a informação, o registo e um relatório de diagnóstico do servidor e reiniciá-lo, e os códigos de uso único têm códigos de recuperação. Guarda ainda as definições RDS e o aviso de trânsito e escreve o texto de definições do SYNWAVE-MUX; nenhum codificador os recebe. A auditoria é encadeada com hashes e pode ser lida por um perfil de auditor, e mantém um registo de nós simulados. Fornece ainda leituras FM e DAB simuladas com histórico e exportação, permite alterar e reverter definições, disponibiliza os valores do SYNWAVE-RF-ANALYZER só para leitura (desligado até se indicar o seu endereço) e pode avisar dos alarmes por webhook assinado, syslog, correio eletrónico e Telegram, com escalonamento; cada canal está desligado até ser configurado e só foi experimentado com substitutos.

As definições RDS guardam também formas de mostrar o nome da estação, textos à vez, fontes de dados, um horário semanal e predefinições; o que o SYNWAVE-MUX ainda não consegue enviar é indicado como tal. Tem ainda um horário do nível de saída dentro de um limite licenciado (desligado de fábrica; apenas baixa o nível, numa saída simulada; um nível escrito acima do limite é recusado) e serve o editor do múltiplex das rádios pela internet, com um interruptor por função: software com áudio real, sem RF. Através dele definem-se também as entradas e saídas de rede de um múltiplex (codificadores ZeroMQ, alterações em direto, mais destinos EDI); tudo desligado até ser escolhido. Os limites do analisador de RF dão os seus próprios avisos, cada um com o seu interruptor. Gere até 8 saídas FM e 4 DAB ao mesmo tempo (`GET /api/v1/outputs`), todas simuladas.

Uma aplicação pode encontrar o servidor na rede local (UDP 18546): a descoberta vem ligada de fábrica e o emparelhamento por QR desligado, um administrador muda qualquer um, e continua a ser preciso iniciar sessão. Tem ainda medidores de nível, o estado do multiplex num relance, a página de receção EDI do SYNWAVE-TOOLS (desligada até se indicar o seu endereço) e a calibração do analisador de RF.

A partir de um cliente, um administrador altera as definições do servidor (atualizações, acesso, endereços), o nivelador geral e os ficheiros ETI e EDI das estações, e liga ou desliga o serviço do analisador de RF onde a instalação o permite; as definições guardadas fazem parte das cópias de segurança. Uma grelha de programação única (desligada de fábrica) pode reunir programa, RDS, avisos e nível de saída num calendário semanal com feriados e eventos com data, mantendo as grelhas anteriores; simulação.

Cada equipamento pode ter um perfil (FM, DAB ou ambos, e o seu modelo de potência) que só a fábrica fixa, com a operação de fábrica desligada de origem; o que o perfil exclui não se pode ativar. O ecrã do equipamento pode ser servido pelo cabo USB com o programa `hmi-bridge` (desligado de origem; ver docs/HMI_USB.md). Também desligados de origem: funções que um administrador edita a partir de um cliente, propostas de retomar após um corte de energia ou de assumir como reserva (continua a ser uma pessoa a armar e a ativar), um gravador do que vai para o ar e uma caixa negra do supervisor. Os textos RDS podem também vir de uma fonte TCP, e o plano das portadoras RDS2 define-se e mostra-se apenas em simulação.

## 📸 Capturas de ecrã

Saída real dos comandos apresentados, desenhada como imagem por `tools/screenshots.py` (workflow `Screenshots`). Todos os valores são simulados, não são medições de hardware.

<p align="center">
  <img src="docs/screenshots/health-and-system.png" alt="Saúde e estado do sistema" width="90%">
  <br>
  <sub>Saúde e estado do sistema</sub>
</p>

<p align="center">
  <img src="docs/screenshots/telemetry.png" alt="Leituras de telemetria" width="90%">
  <br>
  <sub>Leituras de telemetria</sub>
</p>

<p align="center">
  <img src="docs/screenshots/fault-and-alarms.png" alt="Uma falha simulada e o alarme que desencadeia" width="90%">
  <br>
  <sub>Uma falha simulada e o alarme que desencadeia</sub>
</p>

## 📊 Estado do projeto

| Item | Estado |
|---|---|
| Estrutura, testes e CI | 🟡 |
| Funcionalidades | 🟡 |
| Validação em hardware real | 🟡 |

🟡 iniciado, 💡 previsto, 🔴 por fazer.

## 📂 Estrutura do repositório

```text
SYNWAVE-SERVER/
├── .github/
│       # Fluxos de trabalho e modelos
├── docs/
│       # Documentação e fontes das figuras
├── images/
│       # Banner, ícone e figuras
├── schemas/
│       # Esquemas JSON
├── src/
│       # Código-fonte
├── tests/
│       # Testes
├── tools/
│       # Ferramentas e validador
├── README.md, README_deu.md, README_fra.md, README_ita.md
│   README_jpn.md, README_por.md, README_spa.md, README_zho.md
│       # Este documento em oito idiomas
├── CODE_OF_CONDUCT.md, CONTRIBUTING.md, SECURITY.md
│   SUPPORT.md
│       # Contribuição, conduta, segurança e apoio
├── .gitattributes, .gitignore
│       # Definições do Git
├── .env.example, package-lock.json, package.json
│   tsconfig.json
│       # Configuração de compilação
├── build-test.bat, build-test.sh, build.bat, build.sh
│   run.bat, run.sh, test.bat, test.sh
│       # Lançadores para compilar, testar e executar
├── CHANGELOG.md
│       # Histórico de alterações
├── LICENSE
│       # Texto da licença
└── synwave.project.json
        # Manifesto do projeto
```

<p align="center">
  <img src="images/repository-structure.svg" alt="Estrutura do repositório" width="100%">
</p>

## 🚀 Primeiros passos

Verifique o repositório e depois compile e teste. As compilações também correm no GitHub Actions.

```bash
python tools/synwave_ci_validate.py
npm ci
npm run typecheck
npm run build
npm test
```

## 🛡️ Segurança

Nada emite por omissão. Armar é distinto de configurar, a inibição de RF por hardware, independente, tem a última palavra, e um valor desatualizado ou em falta é desconhecido, nunca bom. Emitir exige licença na maioria dos países.

## 🔗 Repositórios relacionados

**SYNWAVE** é composto por repositórios independentes. Cada um tem a sua versão, os seus testes e o seu README; esta é a família completa:

* **[SYNWAVE-CORE](https://github.com/JuanenRac/SYNWAVE-CORE)** - O modelo comum do SYNWAVE: os contratos e definições em que os outros repositórios assentam.
* **[SYNWAVE-DOCS](https://github.com/JuanenRac/SYNWAVE-DOCS)** - A documentação pública do SYNWAVE e as ferramentas que desenham a marca e escrevem os README de todos os repositórios.
* **SYNWAVE-SERVER** (este repositório) - O servidor do SYNWAVE: o ponto único com que os clientes falam para a API, o estado e a orquestração.
* **[SYNWAVE-STUDIO](https://github.com/JuanenRac/SYNWAVE-STUDIO)** - A aplicação web para configurar e operar o SYNWAVE a partir de um computador.
* **[SYNWAVE-HMI](https://github.com/JuanenRac/SYNWAVE-HMI)** - A consola local do equipamento, num ecrã tátil ESP32-P4.
* **[SYNWAVE-HMI-NETWORK](https://github.com/JuanenRac/SYNWAVE-HMI-NETWORK)** - Um painel autónomo para a bancada ou a parede: um ecrã tátil ESP32-P4 de 10,1 polegadas que funciona sozinho e chega ao servidor por Ethernet ou Wi-Fi.
* **[SYNWAVE-ANDROID](https://github.com/JuanenRac/SYNWAVE-ANDROID)** - A aplicação Android para supervisionar e controlar o SYNWAVE a partir de um telemóvel ou tablet.
* **[SYNWAVE-IOS](https://github.com/JuanenRac/SYNWAVE-IOS)** - A aplicação para iPhone para supervisionar e controlar o SYNWAVE, uma adaptação da versão Android.
* **[SYNWAVE-WATCH-ANDROID](https://github.com/JuanenRac/SYNWAVE-WATCH-ANDROID)** - A aplicação Wear OS para alertas e um resumo breve do estado no pulso.
* **[SYNWAVE-MEDIA](https://github.com/JuanenRac/SYNWAVE-MEDIA)** - Ingestão de média: fontes, buffers, reamostragem e metadados antes da codificação.
* **[SYNWAVE-ENCODER](https://github.com/JuanenRac/SYNWAVE-ENCODER)** - Os motores de codificação do SYNWAVE, desenvolvidos pelo projeto.
* **[SYNWAVE-MUX](https://github.com/JuanenRac/SYNWAVE-MUX)** - Multiplexagem conforme a norma de difusão, para FM e DAB.
* **[SYNWAVE-BROADCAST](https://github.com/JuanenRac/SYNWAVE-BROADCAST)** - Planeamento e coordenação dos serviços no ar: perfis, continuidade e comutação em falha.
* **[SYNWAVE-CONTROL](https://github.com/JuanenRac/SYNWAVE-CONTROL)** - A fronteira entre os serviços e o hardware: abstração, controladores e supervisão.
* **[SYNWAVE-FPGA](https://github.com/JuanenRac/SYNWAVE-FPGA)** - O desenho da FPGA: a parte de tempo real do caminho do sinal e as suas proteções em hardware.
* **[SYNWAVE-RF](https://github.com/JuanenRac/SYNWAVE-RF)** - Controlo de RF: perfis, permissão para emitir, dados de calibração e telemetria.
* **[SYNWAVE-RF-ANALYZER](https://github.com/JuanenRac/SYNWAVE-RF-ANALYZER)** - Aquisição e medição sobre uma amostra acoplada do sinal de saída.
* **[SYNWAVE-HARDWARE](https://github.com/JuanenRac/SYNWAVE-HARDWARE)** - Os ficheiros de desenho da placa de suporte: conversores, relógios, RF de baixo nível e encravamento.
* **[SYNWAVE-PA](https://github.com/JuanenRac/SYNWAVE-PA)** - O desenho de andares de potência FM e DAB separados, com filtros e arrefecimento.
* **[SYNWAVE-POWER](https://github.com/JuanenRac/SYNWAVE-POWER)** - O desenho das fontes, da distribuição em corrente contínua, das proteções e da ordem de arranque.
* **[SYNWAVE-FIRMWARE](https://github.com/JuanenRac/SYNWAVE-FIRMWARE)** - O firmware dos controladores dos módulos: andares de potência, fontes e supervisor auxiliar.
* **[SYNWAVE-OS](https://github.com/JuanenRac/SYNWAVE-OS)** - A imagem Linux do módulo de computação, com serviços, atualização e recuperação.
* **[SYNWAVE-INFRA](https://github.com/JuanenRac/SYNWAVE-INFRA)** - Entrega: empacotamento, assinatura, listas de componentes, instalação e reversão.
* **[SYNWAVE-TOOLS](https://github.com/JuanenRac/SYNWAVE-TOOLS)** - Ferramentas de desenvolvimento: validadores, diagnóstico, análise de registos e apoios de laboratório.
* **[SYNWAVE-TEST](https://github.com/JuanenRac/SYNWAVE-TEST)** - Simuladores, vetores de conformidade e bancadas de ensaio para todo o ecossistema.
* **[SYNWAVE-SDK](https://github.com/JuanenRac/SYNWAVE-SDK)** - Bibliotecas cliente para programas que usam a API pública do SYNWAVE.
* **[SYNWAVE-UPDATER](https://github.com/JuanenRac/SYNWAVE-UPDATER)** - Encontra, instala e atualiza os repositórios SYNWAVE num computador, um projeto de cada vez, na linha de comandos ou numa janela em oito idiomas.

## 👤 Autor

**JuanenRac (Electro Hobby 3D)** · electrohobby3d@gmail.com

## 📄 Licença

Consulte [LICENSE](LICENSE) (GPL-3.0-or-later).
