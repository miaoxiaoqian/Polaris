<img src="client/src/brand/relay-mark-180.png" width="76" alt="Polaris">

# Polaris

[简体中文](README.md) · [English](README.en.md) · [日本語](README.ja.md)

パソコンのサイドバーまたはスマートフォンの画面下部から **タスク** を開くと、期限とメモが付いた ToDo リストが表示されます。自分で終えた項目にはチェックを入れます。AI に任せたいときは、詳細から担当エージェントを選びます。承認、実行中の会話、成果物、修正依頼を同じタスクで追跡できます。

## 使い方

1. 内容を入力し、Enter で追加します。先に期限やメモを入力する場合は Shift + Enter で詳細を開きます。個人の ToDo 管理には AI エンジンの設定は不要です。
2. 依頼する前に完了条件を入力できます。タスクの内容と完了条件がエージェントに渡ります。個人用のメモはホストに残ります。
3. オンラインのエージェントを選ぶか、**SuperAgent** で担当候補、作業の分割、レビューの要否を確認します。初期設定は手動確認です。自動モードでも HIGH と CRITICAL の操作には承認が必要です。
4. 結果を確認して、完了を承認するか修正を依頼します。修正前の結果は履歴に残り、再実行には確認が必要です。

チャットのテキストメッセージを右クリックまたは長押しすると、ToDo に追加できます。飛書の指定チャットとタスクリスト、連携した WeChat ボット宛ての個別メッセージも取り込めます。明示的なマーカーのみ、またはローカルの依頼判定を選択します。受信だけでは作業は開始されません。期限は並び順と期限切れの表示に使われます。

## macOS でブラウザ版を起動する

Git、Node.js 24、npm を用意します。ネイティブ依存関係のビルドには Xcode Command Line Tools が必要な場合があります。

```bash
git clone https://github.com/miaoxiaoqian/Polaris.git
cd Polaris
npm ci
npm ci --prefix client
node node_modules/typescript/bin/tsc -p tsconfig.app.json
npm --prefix client run build
node task-plugin/start.mjs --smoke
node task-plugin/start.mjs
```

`--smoke` は一時ホストで動作を確認して終了します。最後のコマンドでホストを起動し、連携設定を省略する場合は Enter を押します。ターミナルに表示された使い切りのリンクを自分のブラウザで開き、照合コードを確認してください。停止するには Ctrl+C を押します。既存のタスク用ホストを再利用できます。インストール済みのアプリは変更しません。

タスクはホストごとに SQLite に保存されます。別のホストにレビューを依頼する場合、自分で入力した要約と依頼元の識別情報を共有します。ファイルは元のホストに残ります。モデルへの通信先は選択したエンジンとプロバイダーの設定によって決まります。

[連携設定](task-plugin/README.md) · [技術レポート](docs/polaris-technical-report.md) · [テスト手順](docs/polaris/10-testing.md) · [既知の制限](docs/polaris/13-known-issues.md)（中国語）

[ライセンス](LICENSE) · [著作権と第三者表記](LICENSING.md)
