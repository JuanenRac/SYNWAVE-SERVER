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
  <b>简体中文</b> |
  <a href="README_por.md">Português</a>
</p>

**SYNWAVE 的服务器：客户端获取 API、状态和编排功能的唯一入口。**

<p align="center">
  <img src="https://img.shields.io/badge/License-GPL%203.0--or--later-D90429.svg" alt="GPL-3.0-or-later">
  <img src="https://img.shields.io/badge/Language-TypeScript-5E656E.svg" alt="Language: TypeScript">
  <img src="https://img.shields.io/badge/Version-0.1.7-D90429.svg" alt="Version: 0.1.7">
  <img src="https://img.shields.io/badge/Maturity-functional-0B0B0D.svg" alt="Maturity: functional">
</p>

---

**真实状态:** 本仓库处于初期阶段。在测试台上，它运行于 Raspberry Pi Compute Module 5。无线部分为模拟：没有 FPGA、射频级或发射机，不会发射任何信号。

---

## 📋 概览

| | |
|---|---|
| 版本 | `0.1.7` |
| 成熟度 | 可用 |
| 技术栈 | Node.js 22.13+, TypeScript |
| 目标环境 | 计算模块上的 Linux |
| 许可证 | GPL-3.0-or-later |
| 测试 | 487 (`node --test`) |

## 📡 项目简介

SYNWAVE 的服务器：客户端获取 API、状态和编排功能的唯一入口。

SYNWAVE 是一个数字 FM（87-108 MHz）与 DAB（174-230 MHz）发射机/激励器项目，提供用于外部功放的低电平射频输出。以上为设计目标，并非实测数据。

## 🧩 架构

<p align="center">
  <img src="images/architecture.svg" alt="架构" width="100%">
</p>

它提供 HTTP、WebSocket 和 MQTT，契约来自 SYNWAVE-CORE，从不直接访问硬件。Studio、应用和 SDK 依赖它，而不是相反。

### 校验下载

发布版本的软件包使用 Ed25519 签名。公钥为 [`synwave-update-key.pem`](https://github.com/JuanenRac/SYNWAVE-SERVER/blob/main/docs/synwave-update-key.pem)，校验下载的步骤见 [VERIFYING_DOWNLOADS.md](https://github.com/JuanenRac/SYNWAVE-SERVER/blob/main/docs/VERIFYING_DOWNLOADS.md)（英文）。

## 🔧 当前内容

基于模拟子系统的首个 TypeScript 服务器：状态、带质量和时效的遥测、告警、事件、配置事务以及六种用户角色，并附测试。它会告诉每个调用方其身份及角色所允许的操作；当路由、权限、错误码或消息与 SYNWAVE-CORE 的 OpenAPI 和 AsyncAPI 契约不一致时，测试会失败。在提供用户文件之前任何人都无法登录，它只在本机监听，任何请求都无法让它发射。API 草案见 docs/API.md。只有当三个模拟读数一致时，射频静音请求才算完成；在此之前显示为已请求，超过期限则为未确认，并发出严重告警。管理员可以从 GitHub 最新发布版或上传的软件包更新程序，只接受带签名的内容；两种方式默认都关闭，且尚未在真实机器上试过。设置数据文件夹后，配置、告警、审计记录和最近一次静音请求在重启后仍然保留；管理员管理带密码和可选一次性验证码（用户自行开启前为关闭）的账户，并可创建加密备份。发射机视图显示时间基准、失去基准后的剩余时间以及“仅本地”锁定。更新程序还需要二次确认、静音已确认且发射机解除待发，并可定时安装。管理员可读取服务器信息、日志和诊断文档并重启服务器；一次性验证码配有恢复码。它还管理 RDS 设置和交通通告，并生成 SYNWAVE-MUX 的设置文本；目前没有编码器接收这些内容。审计记录以哈希串联，可由审计员角色读取；它还维护模拟节点的登记表。它还提供模拟的 FM 和 DAB 读数及其历史与导出，支持修改和回滚设置，以只读方式提供 SYNWAVE-RF-ANALYZER 的数值（设置其地址之前关闭），并可通过签名 webhook、syslog、电子邮件和 Telegram 发送告警通知，支持升级通知；每个通道在配置之前都是关闭的，且只对替身做过测试。

RDS 设置还包括电台名称的显示方式、轮换文本、数据源、每周时间表和保存的预设；SYNWAVE-MUX 尚不能发送的内容会如实标出。还有受许可上限约束的输出电平时间表（出厂关闭；只会降低电平，输出为仿真；超过上限的电平会被拒绝），并为网络电台复用编辑器提供服务，每项功能都有开关：这是处理真实音频的软件，不发射射频。还可通过它设置复用的网络输入输出（ZeroMQ 编码器、运行中修改、更多 EDI 目的地）；在选择之前全部关闭。射频分析仪的各项限值会产生各自的警告，每项都有开关。可同时管理最多 8 路 FM 和 4 路 DAB 输出（`GET /api/v1/outputs`），全部为模拟。

应用可以在本地网络中发现服务器（UDP 18546）：发现功能出厂即开启，二维码配对出厂关闭，管理员可分别切换，且仍需登录。另有电平表、复用状态总览、SYNWAVE-TOOLS 的 EDI 接收页面（在填写其地址之前关闭）以及射频分析仪校准。

管理员可从客户端修改服务器设置（更新、登录、地址）、全局响度均衡器以及电台的 ETI 和 EDI 文件，并在安装允许时开关射频分析仪服务；已保存的设置包含在备份中。单一节目编排表（出厂时关闭）可把节目、RDS、通告和输出电平合并到一个带节假日和指定日期事件的周历中，原有的时间表保持不变；仅为模拟。

每台设备可以有一个设备配置（FM、DAB 或两者，以及功率型号），只能由工厂固定，工厂操作出厂时关闭；配置排除的功能无法启用。设备屏幕可由程序 `hmi-bridge` 通过 USB 线提供服务（出厂关闭；见 docs/HMI_USB.md）。以下功能出厂时同样关闭：管理员从客户端编辑角色，停电后恢复或作为备机接管的提议（仍需由人员布防并发射），播出内容录音机，以及监控器的黑匣子。RDS 文本还可来自 TCP 数据源，RDS2 副载波计划仅在仿真中设置和显示。

## 📸 屏幕截图

所示命令的真实输出，由 `tools/screenshots.py`（工作流 `Screenshots`）绘制成图片。所有数值均为模拟值，并非硬件测量结果。

<p align="center">
  <img src="docs/screenshots/health-and-system.png" alt="健康检查与系统状态" width="90%">
  <br>
  <sub>健康检查与系统状态</sub>
</p>

<p align="center">
  <img src="docs/screenshots/telemetry.png" alt="遥测读数" width="90%">
  <br>
  <sub>遥测读数</sub>
</p>

<p align="center">
  <img src="docs/screenshots/fault-and-alarms.png" alt="模拟故障及其触发的报警" width="90%">
  <br>
  <sub>模拟故障及其触发的报警</sub>
</p>

## 📊 项目状态

| 项目 | 状态 |
|---|---|
| 结构、测试与 CI | 🟡 |
| 功能 | 🟡 |
| 实体硬件验证 | 🟡 |

🟡 已开始，💡 计划中，🔴 未进行。

## 📂 仓库结构

```text
SYNWAVE-SERVER/
├── .github/
│       # 工作流与模板
├── docs/
│       # 文档与插图来源
├── images/
│       # 横幅、图标和插图
├── schemas/
│       # JSON Schema
├── src/
│       # 源代码
├── tests/
│       # 测试
├── tools/
│       # 仓库工具与校验器
├── README.md, README_deu.md, README_fra.md, README_ita.md
│   README_jpn.md, README_por.md, README_spa.md, README_zho.md
│       # 本文档的八种语言版本
├── CODE_OF_CONDUCT.md, CONTRIBUTING.md, SECURITY.md
│   SUPPORT.md
│       # 贡献、行为准则、安全与支持
├── .gitattributes, .gitignore
│       # Git 设置
├── .env.example, package-lock.json, package.json
│   tsconfig.json
│       # 构建配置
├── build-test.bat, build-test.sh, build.bat, build.sh
│   run.bat, run.sh, test.bat, test.sh
│       # 构建、测试和运行脚本
├── CHANGELOG.md
│       # 变更记录
├── LICENSE
│       # 许可证全文
└── synwave.project.json
        # 项目清单
```

<p align="center">
  <img src="images/repository-structure.svg" alt="仓库结构" width="100%">
</p>

## 🚀 快速开始

先校验仓库，再构建和测试。构建也会在 GitHub Actions 中运行。

```bash
python tools/synwave_ci_validate.py
npm ci
npm run typecheck
npm run build
npm test
```

## 🛡️ 安全

默认不发射任何信号。解除保险与配置相互独立，独立的硬件射频禁止具有最终决定权；过期或缺失的数据视为未知，绝不视为正常。在大多数国家，发射需要许可证。

## 🔗 相关仓库

**SYNWAVE** 由相互独立的仓库组成。每个仓库有自己的版本、测试和 README，完整列表如下：

* **[SYNWAVE-CORE](https://github.com/JuanenRac/SYNWAVE-CORE)** - SYNWAVE 的共享模型：其他仓库所依赖的契约和定义。
* **[SYNWAVE-DOCS](https://github.com/JuanenRac/SYNWAVE-DOCS)** - SYNWAVE 的公开文档，以及绘制品牌图形并生成所有仓库 README 的工具。
* **SYNWAVE-SERVER** (本仓库) - SYNWAVE 的服务器：客户端获取 API、状态和编排功能的唯一入口。
* **[SYNWAVE-STUDIO](https://github.com/JuanenRac/SYNWAVE-STUDIO)** - 用于在电脑上配置和操作 SYNWAVE 的 Web 应用。
* **[SYNWAVE-HMI](https://github.com/JuanenRac/SYNWAVE-HMI)** - 设备的本地控制台，运行在 ESP32-P4 触摸屏上。
* **[SYNWAVE-HMI-NETWORK](https://github.com/JuanenRac/SYNWAVE-HMI-NETWORK)** - 用于工作台或墙面的独立面板：10.1 英寸 ESP32-P4 触摸屏，可单独运行，通过以太网或 Wi-Fi 连接服务器。
* **[SYNWAVE-ANDROID](https://github.com/JuanenRac/SYNWAVE-ANDROID)** - 用手机或平板监控和控制 SYNWAVE 的 Android 应用。
* **[SYNWAVE-IOS](https://github.com/JuanenRac/SYNWAVE-IOS)** - 用于监控和控制 SYNWAVE 的 iPhone 应用，移植自 Android 版。
* **[SYNWAVE-WATCH-ANDROID](https://github.com/JuanenRac/SYNWAVE-WATCH-ANDROID)** - 在手腕上查看警报和简要状态的 Wear OS 应用。
* **[SYNWAVE-MEDIA](https://github.com/JuanenRac/SYNWAVE-MEDIA)** - 媒体接入：编码之前的信号源、缓冲、重采样和元数据。
* **[SYNWAVE-ENCODER](https://github.com/JuanenRac/SYNWAVE-ENCODER)** - SYNWAVE 项目自主开发的编码引擎。
* **[SYNWAVE-MUX](https://github.com/JuanenRac/SYNWAVE-MUX)** - 按广播标准进行复用，面向 FM 和 DAB。
* **[SYNWAVE-BROADCAST](https://github.com/JuanenRac/SYNWAVE-BROADCAST)** - 播出业务的排期与协调：配置档、连续性和故障切换。
* **[SYNWAVE-CONTROL](https://github.com/JuanenRac/SYNWAVE-CONTROL)** - 服务与硬件之间的边界：抽象层、驱动和监督。
* **[SYNWAVE-FPGA](https://github.com/JuanenRac/SYNWAVE-FPGA)** - FPGA 设计：信号通路的实时部分及其硬件保护。
* **[SYNWAVE-RF](https://github.com/JuanenRac/SYNWAVE-RF)** - 射频控制：配置档、发射许可、校准数据和遥测。
* **[SYNWAVE-RF-ANALYZER](https://github.com/JuanenRac/SYNWAVE-RF-ANALYZER)** - 对从输出信号耦合出的采样进行采集和测量。
* **[SYNWAVE-HARDWARE](https://github.com/JuanenRac/SYNWAVE-HARDWARE)** - 载板设计文件：转换器、时钟、低电平射频和联锁。
* **[SYNWAVE-PA](https://github.com/JuanenRac/SYNWAVE-PA)** - FM 与 DAB 独立功放级及其滤波和散热的设计。
* **[SYNWAVE-POWER](https://github.com/JuanenRac/SYNWAVE-POWER)** - 电源、直流配电、保护和上电时序的设计。
* **[SYNWAVE-FIRMWARE](https://github.com/JuanenRac/SYNWAVE-FIRMWARE)** - 模块内控制器的固件：功放模块、电源和辅助监督器。
* **[SYNWAVE-OS](https://github.com/JuanenRac/SYNWAVE-OS)** - 计算模块的 Linux 镜像，包含服务、更新和恢复功能。
* **[SYNWAVE-INFRA](https://github.com/JuanenRac/SYNWAVE-INFRA)** - 交付：打包、签名、组件清单、部署和回滚。
* **[SYNWAVE-TOOLS](https://github.com/JuanenRac/SYNWAVE-TOOLS)** - 开发工具：校验器、诊断、日志分析和实验室辅助工具。
* **[SYNWAVE-TEST](https://github.com/JuanenRac/SYNWAVE-TEST)** - 面向整个生态系统的模拟器、一致性向量和测试台。
* **[SYNWAVE-SDK](https://github.com/JuanenRac/SYNWAVE-SDK)** - 供调用 SYNWAVE 公共 API 的程序使用的客户端库。
* **[SYNWAVE-UPDATER](https://github.com/JuanenRac/SYNWAVE-UPDATER)** - 在计算机上逐个查找、安装和更新 SYNWAVE 仓库，可使用命令行或支持八种语言的窗口。

## 👤 作者

**JuanenRac (Electro Hobby 3D)** · electrohobby3d@gmail.com

## 📄 许可证

参见 [LICENSE](LICENSE) (GPL-3.0-or-later).
