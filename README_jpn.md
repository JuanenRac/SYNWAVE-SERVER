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
  <b>日本語</b> |
  <a href="README_zho.md">简体中文</a> |
  <a href="README_por.md">Português</a>
</p>

**SYNWAVE のサーバー。API、状態、オーケストレーションについてクライアントが接続する唯一の窓口です。**

<p align="center">
  <img src="https://img.shields.io/badge/License-GPL%203.0--or--later-D90429.svg" alt="GPL-3.0-or-later">
  <img src="https://img.shields.io/badge/Language-TypeScript-5E656E.svg" alt="Language: TypeScript">
  <img src="https://img.shields.io/badge/Version-0.1.7-D90429.svg" alt="Version: 0.1.7">
  <img src="https://img.shields.io/badge/Maturity-functional-0B0B0D.svg" alt="Maturity: functional">
</p>

---

**現状の正直な説明:** このリポジトリは初期段階です。ベンチでは Raspberry Pi Compute Module 5 上で動作しています。無線部分はシミュレーションで、FPGA、RF 段、送信機はなく、何も送信されません。

---

## 📋 概要

| | |
|---|---|
| バージョン | `0.1.7` |
| 成熟度 | 動作する段階 |
| 技術構成 | Node.js 22.13+, TypeScript |
| 対象 | 演算モジュール上の Linux |
| ライセンス | GPL-3.0-or-later |
| テスト | 487 (`node --test`) |

## 📡 これは何か

SYNWAVE のサーバー。API、状態、オーケストレーションについてクライアントが接続する唯一の窓口です。

SYNWAVE は、外部増幅器向けの小信号 RF 出力を持つデジタル FM（87-108 MHz）と DAB（174-230 MHz）の送信機・励振器のプロジェクトです。数値は設計目標であり、実測値ではありません。

## 🧩 アーキテクチャ

<p align="center">
  <img src="images/architecture.svg" alt="アーキテクチャ" width="100%">
</p>

HTTP、WebSocket、MQTT を提供し、契約は SYNWAVE-CORE から取り、ハードウェアに直接触れることはありません。Studio、アプリ、SDK がサーバーに依存し、その逆はありません。

### ダウンロードの確認

リリースのパッケージは Ed25519 で署名されています。公開鍵は [`synwave-update-key.pem`](https://github.com/JuanenRac/SYNWAVE-SERVER/blob/main/docs/synwave-update-key.pem) で、ダウンロードの確認手順は [VERIFYING_DOWNLOADS.md](https://github.com/JuanenRac/SYNWAVE-SERVER/blob/main/docs/VERIFYING_DOWNLOADS.md)（英語）にあります。

## 🔧 現時点の内容

シミュレーションしたサブシステム上で動く最初の TypeScript サーバーです。状態、品質と鮮度を持つテレメトリ、アラーム、イベント、設定トランザクション、6 つのユーザーロール、テストがあります。呼び出し元に本人とロールで許可される操作を返し、ルート、権限、エラーコード、メッセージが SYNWAVE-CORE の OpenAPI・AsyncAPI 契約と食い違うとテストが失敗します。ユーザーファイルを与えるまで誰もログインできず、待ち受けは自機のみで、どの要求でも送信させることはできません。API の草案は docs/API.md にあります。RF ミュートの要求は、3 つの模擬測定値が一致して初めて完了と扱います。それまでは「要求中」、期限を過ぎると「未確認」となり、重大アラームを出します。管理者は GitHub の最新リリースまたはアップロードしたパッケージからプログラムを更新でき、受け付けるのは署名されたものだけです。どちらの方法も既定では無効で、実機ではまだ何も試していません。データフォルダーを設定すると、設定、アラーム、監査記録、最後のミュート要求は再起動後も残ります。管理者はパスワードと任意のワンタイムコード（利用者が自分で有効にするまで無効）を持つユーザーを管理し、暗号化したバックアップを作成できます。送信機の表示には、時刻基準と基準なしで残る時間、「ローカルのみ」のロックが示されます。プログラムの更新には二度目の確認、確認済みのミュート、送信機の非武装状態も必要で、予約もできます。管理者はサーバーの情報、ログ、診断文書を読み、再起動できます。ワンタイムコードには回復コードがあります。RDS 設定と交通情報も管理し、SYNWAVE-MUX の設定テキストを書き出します。受け取るエンコーダーはありません。監査記録はハッシュで連鎖し、監査担当のロールで読めます。シミュレーション上のノードの登録簿もあります。また、シミュレーションの FM・DAB 測定値を履歴とエクスポート付きで提供し、設定の変更と取り消しができ、SYNWAVE-RF-ANALYZER の値を読み取り専用で提供します（アドレスを設定するまで無効）。アラームは署名付き webhook、syslog、電子メール、Telegram で通知でき、エスカレーションもあります。どのチャネルも設定するまで無効で、代替の相手でのみ試しています。

RDS 設定には局名の表示方法、交代で流すテキスト、データソース、週間スケジュール、保存したプリセットもあります。SYNWAVE-MUX がまだ送れないものはそのように表示します。ライセンス上限の範囲で動く出力レベルのスケジュールもあります（出荷時はオフ。レベルを下げるだけで、出力はシミュレーションです。上限を超える値は拒否します）。インターネットラジオの局をまとめる多重エディターも提供し、機能ごとにスイッチがあります。実際の音声を扱うソフトウェアで、RF は出ません。多重のネットワーク入出力（ZeroMQ エンコーダー、動作中の変更、追加の EDI 宛先）もここから設定できます。選ぶまではすべてオフです。RF アナライザーの限界値は専用の警告を出し、それぞれにスイッチがあります。最大 8 つの FM 出力と 4 つの DAB 出力を同時に扱います（`GET /api/v1/outputs`）。すべてシミュレーションです。

アプリはローカルネットワーク上でサーバーを見つけられます（UDP 18546）。検出は出荷時に有効、QR によるペアリングは無効で、管理者がそれぞれを切り替えます。サインインは引き続き必要です。ほかにレベルメーター、多重の状態の一覧、SYNWAVE-TOOLS の EDI 受信ページ（アドレスを設定するまで無効）、RF アナライザーの校正があります。

管理者はクライアントからサーバー設定（更新、サインイン、アドレス）、全体のレベラー、各局の ETI・EDI ファイルを変更でき、インストールが許す場合は RF アナライザーのサービスを切り替えられます。保存した設定はバックアップに含まれます。番組表の一本化（出荷時はオフ）により、番組、RDS、告知、出力レベルを、祝日と日付指定のイベントを持つ一つの週間カレンダーにまとめられます。従来の時間表は残ります。シミュレーションです。

装置ごとに、工場だけが決められる装置プロファイル（FM、DAB またはその両方と電力モデル）を持てます。工場操作は出荷時は無効で、プロファイルが除外した機能は有効にできません。装置の画面は、プログラム `hmi-bridge` によって USB ケーブル経由で利用できます（出荷時は無効。docs/HMI_USB.md を参照）。次の機能も出荷時は無効です。管理者がクライアントから編集する役割、停電後の再開や予備機としての引き継ぎの提案（送出の準備と開始は引き続き人が行います）、放送内容の録音機、スーパーバイザーのブラックボックス。RDS テキストは TCP ソースからも取得でき、RDS2 搬送波の計画はシミュレーションでのみ設定・表示します。

## 📸 スクリーンショット

表示されているコマンドの実際の出力を `tools/screenshots.py`（ワークフロー `Screenshots`）が画像にしたものです。値はすべてシミュレーションであり、ハードウェアの測定値ではありません。

<p align="center">
  <img src="docs/screenshots/health-and-system.png" alt="ヘルスとシステム状態" width="90%">
  <br>
  <sub>ヘルスとシステム状態</sub>
</p>

<p align="center">
  <img src="docs/screenshots/telemetry.png" alt="テレメトリの読み取り値" width="90%">
  <br>
  <sub>テレメトリの読み取り値</sub>
</p>

<p align="center">
  <img src="docs/screenshots/fault-and-alarms.png" alt="模擬障害とそれによるアラーム" width="90%">
  <br>
  <sub>模擬障害とそれによるアラーム</sub>
</p>

## 📊 プロジェクトの状況

| 項目 | 状態 |
|---|---|
| 構成、テスト、CI | 🟡 |
| 機能 | 🟡 |
| 実機での検証 | 🟡 |

🟡 着手済み、💡 予定、🔴 未実施。

## 📂 リポジトリ構成

```text
SYNWAVE-SERVER/
├── .github/
│       # ワークフローとテンプレート
├── docs/
│       # ドキュメントと図の元データ
├── images/
│       # バナー、アイコン、図
├── schemas/
│       # JSON スキーマ
├── src/
│       # ソースコード
├── tests/
│       # テスト
├── tools/
│       # ツールと検証スクリプト
├── README.md, README_deu.md, README_fra.md, README_ita.md
│   README_jpn.md, README_por.md, README_spa.md, README_zho.md
│       # この文書の 8 言語版
├── CODE_OF_CONDUCT.md, CONTRIBUTING.md, SECURITY.md
│   SUPPORT.md
│       # 貢献、行動規範、セキュリティ、サポート
├── .gitattributes, .gitignore
│       # Git の設定
├── .env.example, package-lock.json, package.json
│   tsconfig.json
│       # ビルド設定
├── build-test.bat, build-test.sh, build.bat, build.sh
│   run.bat, run.sh, test.bat, test.sh
│       # ビルド・テスト・実行用スクリプト
├── CHANGELOG.md
│       # 変更履歴
├── LICENSE
│       # ライセンス本文
└── synwave.project.json
        # プロジェクトマニフェスト
```

<p align="center">
  <img src="images/repository-structure.svg" alt="リポジトリ構成" width="100%">
</p>

## 🚀 はじめに

リポジトリを検査してから、ビルドとテストを行います。ビルドは GitHub Actions でも実行されます。

```bash
python tools/synwave_ci_validate.py
npm ci
npm run typecheck
npm run build
npm test
```

## 🛡️ 安全

既定では何も送信しません。アームは設定とは別の操作で、独立したハードウェアの RF 禁止が最終決定権を持ちます。古い値や欠けた値は不明であり、正常とは扱いません。多くの国で送信には免許が必要です。

## 🔗 関連リポジトリ

**SYNWAVE** は独立したリポジトリで構成されています。それぞれに固有のバージョン、テスト、README があります。全体は次のとおりです。

* **[SYNWAVE-CORE](https://github.com/JuanenRac/SYNWAVE-CORE)** - SYNWAVE の共通モデル。他のリポジトリが土台にする契約と定義です。
* **[SYNWAVE-DOCS](https://github.com/JuanenRac/SYNWAVE-DOCS)** - SYNWAVE の公開ドキュメントと、ブランド画像と全リポジトリの README を生成するツールです。
* **SYNWAVE-SERVER** (このリポジトリ) - SYNWAVE のサーバー。API、状態、オーケストレーションについてクライアントが接続する唯一の窓口です。
* **[SYNWAVE-STUDIO](https://github.com/JuanenRac/SYNWAVE-STUDIO)** - コンピューターから SYNWAVE を設定・操作する Web アプリケーションです。
* **[SYNWAVE-HMI](https://github.com/JuanenRac/SYNWAVE-HMI)** - ESP32-P4 タッチディスプレイ上の、装置のローカル操作卓です。
* **[SYNWAVE-HMI-NETWORK](https://github.com/JuanenRac/SYNWAVE-HMI-NETWORK)** - 作業台や壁に置く独立型の操作パネルです。10.1 インチの ESP32-P4 タッチスクリーンが単独で動作し、Ethernet または Wi-Fi でサーバーに接続します。
* **[SYNWAVE-ANDROID](https://github.com/JuanenRac/SYNWAVE-ANDROID)** - スマートフォンやタブレットから SYNWAVE を監視・操作する Android アプリです。
* **[SYNWAVE-IOS](https://github.com/JuanenRac/SYNWAVE-IOS)** - SYNWAVE を監視・操作する iPhone アプリです。Android 版を移植したものです。
* **[SYNWAVE-WATCH-ANDROID](https://github.com/JuanenRac/SYNWAVE-WATCH-ANDROID)** - 手首でアラートと簡単な状態を確認する Wear OS アプリです。
* **[SYNWAVE-MEDIA](https://github.com/JuanenRac/SYNWAVE-MEDIA)** - メディアの取り込み。符号化の前段となる入力、バッファ、リサンプリング、メタデータを担当します。
* **[SYNWAVE-ENCODER](https://github.com/JuanenRac/SYNWAVE-ENCODER)** - プロジェクトで独自開発する SYNWAVE の符号化エンジンです。
* **[SYNWAVE-MUX](https://github.com/JuanenRac/SYNWAVE-MUX)** - 放送方式ごとの多重化を担当します。対象は FM と DAB です。
* **[SYNWAVE-BROADCAST](https://github.com/JuanenRac/SYNWAVE-BROADCAST)** - 放送サービスの編成と調整。プロファイル、継続性、切り替えを扱います。
* **[SYNWAVE-CONTROL](https://github.com/JuanenRac/SYNWAVE-CONTROL)** - サービスとハードウェアの境界。抽象化、ドライバー、監視を担当します。
* **[SYNWAVE-FPGA](https://github.com/JuanenRac/SYNWAVE-FPGA)** - FPGA 設計。信号経路のリアルタイム部分とハードウェア保護を担当します。
* **[SYNWAVE-RF](https://github.com/JuanenRac/SYNWAVE-RF)** - RF 制御。プロファイル、送信許可、校正データ、テレメトリを扱います。
* **[SYNWAVE-RF-ANALYZER](https://github.com/JuanenRac/SYNWAVE-RF-ANALYZER)** - 出力信号から結合して取り出したサンプルの取得と測定を担当します。
* **[SYNWAVE-HARDWARE](https://github.com/JuanenRac/SYNWAVE-HARDWARE)** - キャリア基板の設計ファイル。変換器、クロック、小信号 RF、インターロックを含みます。
* **[SYNWAVE-PA](https://github.com/JuanenRac/SYNWAVE-PA)** - FM と DAB を分けた電力増幅段と、そのフィルター・冷却の設計です。
* **[SYNWAVE-POWER](https://github.com/JuanenRac/SYNWAVE-POWER)** - 電源、直流配電、保護、電源投入順序の設計です。
* **[SYNWAVE-FIRMWARE](https://github.com/JuanenRac/SYNWAVE-FIRMWARE)** - モジュール内のコントローラー用ファームウェアです。増幅段、電源、補助監視を対象とします。
* **[SYNWAVE-OS](https://github.com/JuanenRac/SYNWAVE-OS)** - 演算モジュール用の Linux イメージ。サービス、更新、復旧を含みます。
* **[SYNWAVE-INFRA](https://github.com/JuanenRac/SYNWAVE-INFRA)** - 配布まわり。パッケージ化、署名、構成部品一覧、展開、切り戻しを担当します。
* **[SYNWAVE-TOOLS](https://github.com/JuanenRac/SYNWAVE-TOOLS)** - 開発ツール。検証、診断、ログ解析、実験室向けの補助を提供します。
* **[SYNWAVE-TEST](https://github.com/JuanenRac/SYNWAVE-TEST)** - エコシステム全体向けのシミュレーター、適合性テストベクトル、試験ベンチです。
* **[SYNWAVE-SDK](https://github.com/JuanenRac/SYNWAVE-SDK)** - SYNWAVE の公開 API を使うプログラム向けのクライアントライブラリです。
* **[SYNWAVE-UPDATER](https://github.com/JuanenRac/SYNWAVE-UPDATER)** - コンピューター上の SYNWAVE リポジトリを、コマンドラインまたは 8 言語のウィンドウから、1 プロジェクトずつ検出・インストール・更新します。

## 👤 作者

**JuanenRac (Electro Hobby 3D)** · electrohobby3d@gmail.com

## 📄 ライセンス

詳細は [LICENSE](LICENSE) (GPL-3.0-or-later).
