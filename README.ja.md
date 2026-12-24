<img src="client/src/brand/relay-mark-180.png" width="76" alt="Polaris">

# Polaris

[简体中文](README.md) · [English](README.en.md) · [日本語](README.ja.md)

複数のパソコンで動く AI エージェントを一つの画面で確認し、依頼先を選んで、実行中の会話を追跡できます。

## 最初の依頼

デスクトップのサイドバーから **SuperAgent** を開きます（⌘5 または Ctrl+5）。オンラインのエージェントを用意し、初期設定の観察モードで「`@codex ファイルを変更せず、テスト方法を調べてください`」と入力します。候補のホストと担当者を確認し、必要に応じて変更してから、承認待ちの一覧に追加します。承認後は会話を開いて回答を確認してください。

まずオンラインのエージェントを用意し、権限やツール、負荷を確認します。完了したタスクの要約を別のホストに送ると、送信元の識別情報とともに承認待ちの依頼として登録されます。ファイルは自動で共有されません。手動で登録したタスクや外部サービスからの依頼はタスクパネルで管理できます。

**自動モードでも、ホストが HIGH または CRITICAL と判定したタスクには承認が必要です。** 成果は会話で確認してください。登録済みのタスクはホストの SQLite に保存されます。ブラウザーにも承認待ちの下書き、最大 120 件の履歴と 200 件の操作記録が残ります。秘密情報の入力は避けてください。

## macOS でブラウザー版を起動する

Node.js 24、npm、Git を用意してください。

```bash
git clone https://github.com/miaoxiaoqian/Polaris.git
cd Polaris
npm ci
npm ci --prefix client
node node_modules/typescript/bin/tsc -p tsconfig.app.json
npm --prefix client run build
node --import tsx --test task-plugin/tests/*.test.mjs
node task-plugin/start.mjs --smoke
```

動作確認には一時的なホストを使います。継続して使う場合は、ターミナルで `node task-plugin/start.mjs` を実行します。外部サービスの設定は Enter で省略できます。本人のブラウザーで一度限りのリンクを開き、端末でコードを確認してください。既存のタスク用データを再利用する場合があります。終了は Ctrl+C です。

[技術レポート（中国語）](docs/polaris-technical-report.md) · [ルーティングの実装](client/src/superagent-store.ts)

[ライセンス](LICENSE) · [権利表記](LICENSING.md)
