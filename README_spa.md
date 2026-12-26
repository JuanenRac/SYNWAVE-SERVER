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
  <b>Español</b> |
  <a href="README_deu.md">Deutsch</a> |
  <a href="README_fra.md">Français</a> |
  <a href="README_ita.md">Italiano</a> |
  <a href="README_jpn.md">日本語</a> |
  <a href="README_zho.md">简体中文</a> |
  <a href="README_por.md">Português</a>
</p>

**El servidor de SYNWAVE: el punto único con el que hablan los clientes para la API, el estado y la orquestación.**

<p align="center">
  <img src="https://img.shields.io/badge/License-GPL%203.0--or--later-D90429.svg" alt="GPL-3.0-or-later">
  <img src="https://img.shields.io/badge/Language-TypeScript-5E656E.svg" alt="Language: TypeScript">
  <img src="https://img.shields.io/badge/Version-0.1.7-D90429.svg" alt="Version: 0.1.7">
  <img src="https://img.shields.io/badge/Maturity-functional-0B0B0D.svg" alt="Maturity: functional">
</p>

---

**Estado real:** Este repositorio está en una fase inicial. En banco, funciona en una Raspberry Pi Compute Module 5. La parte de radio es simulada: no hay FPGA, etapa de RF ni transmisor, y no se transmite nada.

---

## 📋 De un vistazo

| | |
|---|---|
| Versión | `0.1.7` |
| Madurez | Funcional |
| Tecnología | Node.js 22.13+, TypeScript |
| Destino | Linux en el módulo de cómputo |
| Licencia | GPL-3.0-or-later |
| Pruebas | 487 (`node --test`) |

## 📡 Qué es

El servidor de SYNWAVE: el punto único con el que hablan los clientes para la API, el estado y la orquestación.

SYNWAVE es un proyecto de transmisor y excitador digital FM (87-108 MHz) y DAB (174-230 MHz) con salida RF de bajo nivel para amplificadores externos. Son objetivos de diseño, no cifras medidas.

## 🧩 Arquitectura

<p align="center">
  <img src="images/architecture.svg" alt="Arquitectura" width="100%">
</p>

Ofrece HTTP, WebSocket y MQTT, toma sus contratos de SYNWAVE-CORE y nunca toca el hardware directamente. Studio, las apps y el SDK dependen de él, no al revés.

### Comprobar las descargas

Los paquetes de cada versión publicada van firmados con Ed25519. La clave pública es [`synwave-update-key.pem`](https://github.com/JuanenRac/SYNWAVE-SERVER/blob/main/docs/synwave-update-key.pem) y los pasos para comprobar una descarga están en [VERIFYING_DOWNLOADS.md](https://github.com/JuanenRac/SYNWAVE-SERVER/blob/main/docs/VERIFYING_DOWNLOADS.md) (en inglés).

## 🔧 Qué hay hoy

Un primer servidor TypeScript sobre un subsistema simulado: estado, telemetría con calidad y frescura, alarmas, eventos, transacciones de configuración y seis roles de usuario, con pruebas. Dice a cada llamante quién es y qué permite su rol, y las pruebas fallan cuando una ruta, un permiso, un código de error o un mensaje difiere de los contratos OpenAPI y AsyncAPI de SYNWAVE-CORE. Nadie puede entrar hasta que se le da un fichero de usuarios, solo escucha en el propio equipo y ninguna petición puede hacerle transmitir. La API, en borrador, está en docs/API.md. Una petición de silencio RF solo se da por hecha cuando coinciden tres lecturas simuladas; hasta entonces figura como pedida y, pasado un plazo, como no confirmada, con una alarma crítica. A un administrador le permite actualizar los programas desde la última release de GitHub o desde un paquete subido, aceptando solo lo firmado; las dos vías vienen apagadas y nada se ha probado en una máquina real. Con una carpeta de datos configurada, la configuración, las alarmas, la auditoría y la última petición de silencio sobreviven a un reinicio; un administrador gestiona usuarios con contraseña y códigos de un solo uso opcionales (apagados hasta que cada usuario los activa) y hace copias de seguridad cifradas. La vista del transmisor muestra la referencia de tiempo con el tiempo que queda sin ella y un bloqueo de «solo local». Actualizar los programas exige además una segunda confirmación, el silencio confirmado y el transmisor desarmado, y se puede programar para más tarde. Un administrador puede leer la información, el registro y un informe de diagnóstico del servidor y reiniciarlo, y los códigos de un solo uso tienen códigos de recuperación. Guarda además los ajustes RDS y el aviso de tráfico y escribe el texto de ajustes de SYNWAVE-MUX; ningún codificador los recibe. La auditoría va encadenada con huellas y la puede leer un rol de auditor, y mantiene un registro de nodos simulados. Además entrega lecturas FM y DAB simuladas con su histórico y exportación y permite cambiar y deshacer ajustes, ofrece las cifras de SYNWAVE-RF-ANALYZER en solo lectura (apagado hasta poner su dirección) y puede avisar de las alarmas por webhook firmado, syslog, correo y Telegram, con escalado; cada canal está apagado hasta configurarlo y solo se ha probado contra sustitutos.

Los ajustes RDS guardan además formas de mostrar el nombre de la emisora, textos por turnos, fuentes de datos, un horario semanal y preajustes; lo que SYNWAVE-MUX todavía no puede enviar se indica como tal. Tiene también un horario del nivel de salida bajo un límite de licencia (apagado de fábrica; solo baja el nivel, sobre una salida simulada; un nivel escrito por encima del límite se rechaza) y sirve el editor del múltiplex de emisoras de radio por internet, con un interruptor por función: software con audio real, sin RF. Por él se pueden fijar además las entradas y salidas de red de un múltiplex (codificadores ZeroMQ, cambios en vivo, más destinos EDI); todo apagado hasta elegirlo. Los límites del analizador de RF dan sus propios avisos, cada uno con su interruptor. Maneja hasta 8 salidas FM y 4 DAB a la vez (`GET /api/v1/outputs`), todas simuladas.

Una aplicación puede encontrar el servidor en la red local (UDP 18546): el descubrimiento viene encendido de fábrica y el emparejamiento por QR apagado, un administrador cambia cualquiera de los dos, y sigue haciendo falta iniciar sesión. Tiene además medidores de nivel, el estado del múltiplex de un vistazo, la página de recepción EDI de SYNWAVE-TOOLS (apagada hasta que se indique su dirección) y la calibración del analizador de RF.

Desde un cliente un administrador cambia los ajustes del servidor (actualizaciones, acceso, direcciones), el nivelador general y los ficheros ETI y EDI de las emisoras, y enciende o apaga el servicio del analizador de RF donde la instalación lo permite; los ajustes guardados forman parte de las copias de seguridad. Una parrilla de programación única (apagada de fábrica) puede reunir programa, RDS, avisos y nivel de salida en un calendario semanal con festivos y eventos con fecha, sin quitar las parrillas anteriores; simulación.

Cada equipo puede tener un perfil (FM, DAB o ambos, y su modelo de potencia) que solo fija la fábrica, con la operación de fábrica desactivada de serie; lo que el perfil excluye no se puede activar. La pantalla del equipo se puede atender por su cable USB con el programa `hmi-bridge` (desactivado de serie; ver docs/HMI_USB.md). También desactivados de serie: roles que un administrador edita desde un cliente, ofertas de reanudar tras un corte de red eléctrica o de tomar el relevo como reserva (una persona sigue armando y activando), una grabadora de lo que sale al aire y una caja negra del supervisor. Los textos RDS pueden venir además de una fuente TCP, y el plan de las portadoras RDS2 se fija y se muestra solo en simulación.

## 📸 Capturas de pantalla

Salida real de los comandos que se ven, dibujada como imagen por `tools/screenshots.py` (workflow `Screenshots`). Todos los valores son simulados, no medidas de hardware.

<p align="center">
  <img src="docs/screenshots/health-and-system.png" alt="Salud y estado del sistema" width="90%">
  <br>
  <sub>Salud y estado del sistema</sub>
</p>

<p align="center">
  <img src="docs/screenshots/telemetry.png" alt="Lecturas de telemetría" width="90%">
  <br>
  <sub>Lecturas de telemetría</sub>
</p>

<p align="center">
  <img src="docs/screenshots/fault-and-alarms.png" alt="Un fallo simulado y la alarma que levanta" width="90%">
  <br>
  <sub>Un fallo simulado y la alarma que levanta</sub>
</p>

## 📊 Estado del proyecto

| Elemento | Estado |
|---|---|
| Estructura, pruebas y CI | 🟡 |
| Funciones | 🟡 |
| Validación en hardware real | 🟡 |

🟡 empezado, 💡 previsto, 🔴 sin hacer.

## 📂 Estructura del repositorio

```text
SYNWAVE-SERVER/
├── .github/
│       # Flujos de trabajo y plantillas
├── docs/
│       # Documentación y fuentes de las figuras
├── images/
│       # Banner, icono y figuras
├── schemas/
│       # Esquemas JSON
├── src/
│       # Código fuente
├── tests/
│       # Pruebas
├── tools/
│       # Herramientas y validador del repositorio
├── README.md, README_deu.md, README_fra.md, README_ita.md
│   README_jpn.md, README_por.md, README_spa.md, README_zho.md
│       # Este documento en ocho idiomas
├── CODE_OF_CONDUCT.md, CONTRIBUTING.md, SECURITY.md
│   SUPPORT.md
│       # Contribución, conducta, seguridad y soporte
├── .gitattributes, .gitignore
│       # Ajustes de Git
├── .env.example, package-lock.json, package.json
│   tsconfig.json
│       # Configuración de compilación
├── build-test.bat, build-test.sh, build.bat, build.sh
│   run.bat, run.sh, test.bat, test.sh
│       # Lanzadores para compilar, probar y ejecutar
├── CHANGELOG.md
│       # Historial de cambios
├── LICENSE
│       # Texto de la licencia
└── synwave.project.json
        # Manifiesto del proyecto
```

<p align="center">
  <img src="images/repository-structure.svg" alt="Estructura del repositorio" width="100%">
</p>

## 🚀 Primeros pasos

Comprueba el repositorio y después compílalo y pruébalo. Las compilaciones se ejecutan además en GitHub Actions.

```bash
python tools/synwave_ci_validate.py
npm ci
npm run typecheck
npm run build
npm test
```

## 🛡️ Seguridad

Nada transmite por defecto. Armar es distinto de configurar, la inhibición de RF por hardware, independiente, tiene la última palabra y un dato caducado o ausente es desconocido, nunca correcto. Transmitir requiere licencia en la mayoría de países.

## 🔗 Repositorios relacionados

**SYNWAVE** está formado por repositorios independientes. Cada uno tiene su versión, sus pruebas y su README; esta es la familia completa:

* **[SYNWAVE-CORE](https://github.com/JuanenRac/SYNWAVE-CORE)** - El modelo común de SYNWAVE: los contratos y definiciones sobre los que se construyen los demás repositorios.
* **[SYNWAVE-DOCS](https://github.com/JuanenRac/SYNWAVE-DOCS)** - La documentación pública de SYNWAVE y las herramientas que dibujan la marca y escriben los README de todos los repositorios.
* **SYNWAVE-SERVER** (este repositorio) - El servidor de SYNWAVE: el punto único con el que hablan los clientes para la API, el estado y la orquestación.
* **[SYNWAVE-STUDIO](https://github.com/JuanenRac/SYNWAVE-STUDIO)** - La aplicación web para configurar y operar SYNWAVE desde un ordenador.
* **[SYNWAVE-HMI](https://github.com/JuanenRac/SYNWAVE-HMI)** - La consola local del equipo, en una pantalla táctil ESP32-P4.
* **[SYNWAVE-HMI-NETWORK](https://github.com/JuanenRac/SYNWAVE-HMI-NETWORK)** - Un panel independiente para el banco o la pared: una pantalla táctil ESP32-P4 de 10,1 pulgadas que funciona sola y llega al servidor por Ethernet o Wi-Fi.
* **[SYNWAVE-ANDROID](https://github.com/JuanenRac/SYNWAVE-ANDROID)** - La aplicación Android para supervisar y controlar SYNWAVE desde un móvil o una tableta.
* **[SYNWAVE-IOS](https://github.com/JuanenRac/SYNWAVE-IOS)** - La aplicación para iPhone para supervisar y controlar SYNWAVE, adaptación de la de Android.
* **[SYNWAVE-WATCH-ANDROID](https://github.com/JuanenRac/SYNWAVE-WATCH-ANDROID)** - La aplicación Wear OS para alertas y un resumen breve del estado en la muñeca.
* **[SYNWAVE-MEDIA](https://github.com/JuanenRac/SYNWAVE-MEDIA)** - Ingesta de medios: fuentes, búferes, remuestreo y metadatos antes de codificar.
* **[SYNWAVE-ENCODER](https://github.com/JuanenRac/SYNWAVE-ENCODER)** - Los motores de codificación de SYNWAVE, desarrollados por el proyecto.
* **[SYNWAVE-MUX](https://github.com/JuanenRac/SYNWAVE-MUX)** - Multiplexación según cada estándar de difusión, para FM y DAB.
* **[SYNWAVE-BROADCAST](https://github.com/JuanenRac/SYNWAVE-BROADCAST)** - Planificación y coordinación de los servicios en emisión: perfiles, continuidad y conmutación por fallo.
* **[SYNWAVE-CONTROL](https://github.com/JuanenRac/SYNWAVE-CONTROL)** - La frontera entre los servicios y el hardware: abstracción, controladores y supervisión.
* **[SYNWAVE-FPGA](https://github.com/JuanenRac/SYNWAVE-FPGA)** - El diseño de la FPGA: la parte de tiempo real del camino de la señal y sus protecciones en hardware.
* **[SYNWAVE-RF](https://github.com/JuanenRac/SYNWAVE-RF)** - Control de RF: perfiles, permiso para transmitir, datos de calibración y telemetría.
* **[SYNWAVE-RF-ANALYZER](https://github.com/JuanenRac/SYNWAVE-RF-ANALYZER)** - Adquisición y medida sobre una muestra acoplada de la señal de salida.
* **[SYNWAVE-HARDWARE](https://github.com/JuanenRac/SYNWAVE-HARDWARE)** - Los ficheros de diseño de la placa portadora: conversores, relojes, RF de bajo nivel y enclavamiento.
* **[SYNWAVE-PA](https://github.com/JuanenRac/SYNWAVE-PA)** - El diseño de las etapas de potencia FM y DAB por separado, con sus filtros y refrigeración.
* **[SYNWAVE-POWER](https://github.com/JuanenRac/SYNWAVE-POWER)** - El diseño de las fuentes, la distribución en continua, las protecciones y el orden de encendido.
* **[SYNWAVE-FIRMWARE](https://github.com/JuanenRac/SYNWAVE-FIRMWARE)** - El firmware de los controladores de los módulos: etapas de potencia, fuentes y supervisor auxiliar.
* **[SYNWAVE-OS](https://github.com/JuanenRac/SYNWAVE-OS)** - La imagen Linux del módulo de cómputo, con sus servicios, actualización y recuperación.
* **[SYNWAVE-INFRA](https://github.com/JuanenRac/SYNWAVE-INFRA)** - Entrega: empaquetado, firma, listas de componentes, despliegue y vuelta atrás.
* **[SYNWAVE-TOOLS](https://github.com/JuanenRac/SYNWAVE-TOOLS)** - Herramientas de desarrollo: validadores, diagnóstico, análisis de registros y ayudas de laboratorio.
* **[SYNWAVE-TEST](https://github.com/JuanenRac/SYNWAVE-TEST)** - Simuladores, vectores de conformidad y bancos de prueba para todo el ecosistema.
* **[SYNWAVE-SDK](https://github.com/JuanenRac/SYNWAVE-SDK)** - Librerías cliente para programas que usan la API pública de SYNWAVE.
* **[SYNWAVE-UPDATER](https://github.com/JuanenRac/SYNWAVE-UPDATER)** - Busca, instala y actualiza los repositorios de SYNWAVE en un ordenador, un proyecto cada vez, desde la línea de comandos o una ventana en ocho idiomas.

## 👤 Autor

**JuanenRac (Electro Hobby 3D)** · electrohobby3d@gmail.com

## 📄 Licencia

Consulte [LICENSE](LICENSE) (GPL-3.0-or-later).
