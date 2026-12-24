<img src="client/src/brand/relay-mark-180.png" width="76" alt="Polaris">

# Polaris

[简体中文](README.md) · [English](README.en.md) · [日本語](README.ja.md)

複数のパソコンで動く AI エージェントを一つの画面で確認し、依頼先を選んで、実行中の会話を追跡できます。

## 最初の依頼

デスクトップのサイドバーから **SuperAgent** を開きます（⌘5 または Ctrl+5）。オンラインのエージェントを用意し、初期設定の観察モードで「`@codex ファイルを変更せず、テスト方法を調べてください`」と入力します。候補のホストと担当者を確認し、必要に応じて変更してから、承認待ちの一覧に追加します。承認後は会話を開いて回答を確認してください。

別の端末でレビューを依頼する場合は、差分や閲覧可能なコミットのリンクを添えて新しい依頼を作成します。ファイルは自動で共有されません。候補の選定には名前とキーワードが使われます。手動で登録したタスクや外部サービスから取り込んだ依頼は、**タスクパネル**で管理できます。

**直接送信と自動モードでは、リスクが高い依頼も追加の承認なしで送信されます。** 送信後は実際の成果を確認してください。依頼本文を含むチケットは最大 120 件、操作記録は最大 200 件まで端末に保存されます。秘密情報の入力は避けてください。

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
