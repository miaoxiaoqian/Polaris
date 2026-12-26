<p align="center"><img src="client/src/brand/relay-mark-180.png" width="88" alt="Polaris"></p>
<h1 align="center">Polaris</h1>
<p align="center">自分のタスクも、エージェントへの依頼も、ひとつのリストで管理できます。</p>
<p align="center"><a href="#使い方">使い方</a> · <a href="#飛書wechat-との連携と音声対話">飛書・WeChat</a> · <a href="README.md" title="简体中文">中文</a> · <a href="README.en.md">English</a></p>

パソコンのサイドバーかスマホの画面下部で **タスク**（任务）を開くと、期限、カテゴリ、メモを一覧できます。個人の ToDo 管理に AI モデルは不要です。作業を依頼するには、実行先のホストでエンジンを設定します。担当を自分で選ぶほか、**SuperAgent**（中枢）に候補を提案してもらえます。

「明天下午三点前整理访谈记录」（明日の午後 3 時までにインタビュー記録を整理する）と入力すると、期限が **明日 15:00** に設定されます。日付を押すと、保存する前にカテゴリとメモを追加できます。

[![パソコンでタスクを入力し、明日 15 時の期限を確認して、仕事のカテゴリとメモを追加し保存する様子](assets/product/polaris-tasks/quick-add.gif)](assets/product/polaris-tasks/quick-add.gif?raw=1)

*サンプルデータを使い、中国語の画面をブラウザで録画しました。GIF を押すと拡大できます。* [パソコンの静止画](assets/product/polaris-tasks/desktop.png?raw=1)

## スマホで期限を変更する

「逾期」（期限切れ）を開き、先頭のタスク「确认移动端交互细节」（スマホの操作を確認）の右にある **12/23** をタップします。「明天」（明日）を選んで「保存日期」（日付を保存）を押すと、期限切れの一覧からこのタスクが消えます。「全部」（すべて）から同じタスクを開くと、新しい期限を確認できます。

<p align="center">
  <a href="assets/product/polaris-tasks/reschedule.gif?raw=1"><img src="assets/product/polaris-tasks/reschedule.gif" width="300" alt="スマホで期限切れのタスクを明日に変更し、すべてのタスクから元のメモと新しい期限を確認する様子"></a>
</p>

<details>
<summary>スマホの操作を 3 枚の画像で確認する</summary>

<p align="center">
  <a href="assets/product/polaris-tasks/overdue.png?raw=1"><img src="assets/product/polaris-tasks/overdue.png" width="32%" alt="手順 1。期限切れの一覧の先頭にあるタスクの期限は 12 月 23 日です。"></a>
  <a href="assets/product/polaris-tasks/reschedule.png?raw=1"><img src="assets/product/polaris-tasks/reschedule.png" width="32%" alt="手順 2。日付選択画面で明日を選び、右下のボタンで保存します。"></a>
  <a href="assets/product/polaris-tasks/details.png?raw=1"><img src="assets/product/polaris-tasks/details.png" width="32%" alt="手順 3。期限が明日に変わり、元のカテゴリとメモ、エージェントの選択欄が表示されています。"></a>
</p>

</details>

同じホストに接続したパソコンで一覧を更新すると、新しい期限が表示されます。カテゴリとメモはそのまま残り、期限を変更してもエージェントへの依頼は送信されません。

初期設定は **ポラリスブルー** のライトモードです。**設定 → 一般 → カラーパレット** で配色を選び、明るさをシステム設定に合わせることもできます。保存済みの設定は引き継がれます。

## 使い方

1. 「添加待办」を選び、内容を入力して Enter で追加します。Shift + Enter で期限、カテゴリ（分类）、メモを入力できます。
2. 依頼する前に完了条件を入力できます。タスクの本文と完了条件がエージェントに渡ります。カテゴリと個人用のメモは指示に含まれません。
3. オンラインのエージェントを選ぶか、「交给中枢」を押して **SuperAgent** の担当候補、作業の分割、レビューの要否を確認します。初期設定は手動確認です。自動モードでも HIGH と CRITICAL の操作には承認が必要です。
4. 結果を確認して、完了を承認するか修正を依頼します。承認、実行中の会話、過去の成果物、修正依頼を同じタスクで確認できます。再実行には確認が必要です。

タスクごとにカテゴリを 1 つ設定できます。詳細で「未分类」（未分類）または現在のカテゴリ名を押すと変更できます。カテゴリ、登録元、状態を組み合わせて絞り込めます。クイック入力で追加したタスクには選択中のカテゴリが適用されます。

メモに食材を 1 行ずつ書き、「チェックリストにする」を押して保存します。買ったものにチェックを付けると一覧に進捗が表示されます。タスク全体は自分で完了にします。[スマホでの操作を見る（13 秒）](assets/product/polaris-tasks/note-checklist.gif?raw=1)。

「清除截止时间」を押すと期限がすぐに解除されます。セッションストレージが利用できる場合、同じタブで再読み込みしても、一覧の下の「继续编辑草稿」で新規タスクの下書きから再開できます。ウィンドウを閉じる前に保存してください。

承認、情報の補足、成果物の確認が必要なときは「待确认」（要確認）が表示されます。同じホストに同名の Agent がいる場合は、名前の横の番号で依頼先を確認できます。[操作手順](docs/polaris/11-user-guide.md#集中处理待确认的任务) · [11 秒の確認デモ](assets/product/polaris-tasks/review.gif?raw=1)。

「逾期」を選ぶと、期限を過ぎた未完了のタスクを確認できます。日付だけを指定した場合は、現地の日付が翌日に変わると期限切れになります。個人のタスクを誤って完了にしたり、未完了に戻したりした場合は、10 秒以内に「撤销」を押すと元に戻せます。

チャットのテキストメッセージを右クリックまたは長押しし、「加入待办」を選ぶと ToDo に追加できます。期限を過ぎても Agent は自動で実行を開始しません。

## 毎日のトレーニング予定と買い物リストを受け取る

現行のソースからビルドしたアプリで **タスク → スケジュールタスク → 新しいスケジュールタスク** を開きます。Bot を選んで **運動と買い物の例を挿入** を押し、末尾に予定を貼り付けます。Bot の作業フォルダーに `每日计划.md` を置いても構いません。

毎朝 7 時半に始めるなら、時刻を 07:30 に変更し、タイムゾーンを指定します。次回の実行日時と結果を受け取る Polaris の会話を確認して、**スケジュールタスクを作成** を押します。ホストと Bot はオンラインにしておいてください。

トレーニングの日だけ受け取りたい場合は「毎週」を選び、[月・水・金をまとめて指定](assets/product/polaris-tasks/weekly-days.png?raw=1)します。予定は 1 件で十分です。返信は[送信先の会話](assets/product/polaris-tasks/weekly-list.png?raw=1)、実行履歴は[タスクの詳細](assets/product/polaris-tasks/weekly-history.png?raw=1)で確認できます。

[月曜の予定に水曜と金曜を追加する操作をスマホのデモで見る（13 秒）](assets/product/polaris-tasks/weekly-schedule.gif?raw=1)。デモと画面例にはサンプルデータを使用しています。

**買い物の前に**、個別チャットの予定で「結果を表示 → タスクに追加」を選びます。タイトルを決めて保存すると、その回の買い物リストが個人メモに残ります。買い物が済んだら完了にできます。次回以降のタスクは自動で作成されません。[保存の手順（中国語）](docs/polaris/11-user-guide.md#把这次的清单加入待办)

スマホで受け取るには、[本人の個別チャットで返信を有効にし](docs/polaris/14-mobile-messaging.md#手机简报)、繰り返しの予定から「タスク詳細 → スマホへの配信」を開きます。

- **WeChat と Feishu** では「問い合わせ時のみ」を選べます。`简报` を送ると当日の結果が届き、`关闭简报` でそのチャットへの配信を停止できます。
- **Feishu** では「完了時に送信」も選べます。最初に個別チャットで `简报` を送って確認すると、次回の定期実行から新しい結果が届きます。[スマホのデモを見る（14 秒）](assets/product/polaris-tasks/mobile-brief.gif?raw=1)。

<details>
<summary>タスク一覧から実行時刻を設定する様子を見る（13 秒）</summary>

[![タスク一覧から運動と買い物の例を挿入し、毎朝 7 時半に設定。次回の実行日時と専用の会話を確認し、保存前に終了する様子](assets/product/polaris-tasks/daily-schedule.gif)](assets/product/polaris-tasks/daily-schedule.gif?raw=1)

</details>

[設定画面、記入例、コピーして使える指示文（中国語）](docs/polaris/11-user-guide.md#每日训练和采购清单)

## 飛書・WeChat との連携と音声対話

初期設定では取り込みのみ行います。飛書の指定チャットと WeChat ボット宛ての個別メッセージは、目印のあるものだけを取り込むか、端末上で依頼を判定するかを選べます。飛書のタスクリストからは未完了の項目を取り込みます。取り込んだだけで返信や作業依頼が送られることはありません。

本人とボットの個別チャットに限り、ホスト側でサービスごとに返信を有効にできます。「只管待办」（タスク管理のみ）では、文字や音声で操作できます。`待办` で番号を確認し、`改期 1 明天` で 1 番の期限を明日に変更できます。対話を許可するエージェントを指定すると、担当を「中枢」に選ばせるか、固定できます。許可したエージェントはツールの実行やファイルの変更が可能です。

対話を許可した個別チャットでは `有哪些助手` で一覧を確認できます。2 番目の担当者と週報について話す場合は `找2号助手 讨论周报` と送ります。この指定は今回のメッセージだけに有効です。[指名の手順](docs/polaris/14-mobile-messaging.md#按编号联系助手)。

返信はまずテキストで届きます。音声返信を有効にすると、返信文が指定の音声合成サービスに送られ、飛書では音声メッセージ、WeChat では MP3 ファイルも受け取れます。連続して話すには、ペアリング済みのスマートフォンで「任务 → 语音对话」を開き、「开始说话」でマイクをオンにします。

**Feishu で受信できても返信が来ない場合**　「タスク → 受信 → Feishu を確認」でアプリ認証、受信権限、個人チャットを確認します。メッセージは送信せず、返信設定も変更しません。[約 8 秒のデモ](assets/product/polaris-tasks/feishu-check.gif?raw=1) · [確認手順（中国語）](docs/polaris/14-mobile-messaging.md#检查飞书)

音声の利用にはサービス側の権限とホスト側の文字起こし・音声処理環境が必要です。WeChat、音声、スマートフォン実機への配信は個別に検証してください。[モバイル設定と操作例（中国語）](docs/polaris/14-mobile-messaging.md)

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
