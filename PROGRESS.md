# PROGRESS

最終更新: 2026-12-08

## 現在の状態

フェーズ A〜F は完了（Bot のトークン登録だけ残り）。**サイトは公開済み：<https://nagaimodon.github.io/croquis-tracker/>**。Bot のトークンの登録（依頼1）と、実機での確認（依頼2）を待っている。

| フェーズ | 状態 | メモ |
|---|---|---|
| A 実装とテスト | ✅ 完了 | `npm test` 34件すべて成功。スクリーンショット確認済み |
| B README | ✅ 完了 | |
| C Cloudflare の準備 | ✅ 完了 | ログインは 0.5章のアカウントと一致。作成済みの D1・KV の ID を toml に反映し、テーブルがあることを確認した（データは0件） |
| D Discord の情報 | ⏸ 一部待ち | `CHANNEL_ID` は反映済み。トークンの登録と `connect-once.mjs` の実行を依頼中（依頼1） |
| E デプロイ | ✅ 完了 | `https://croquis-tracker.croquis-tracker-worker.workers.dev`。`/api/data` が JSON を返すことを確認 |
| F GitHub | ✅ 完了 | <https://github.com/NagaimoDON/croquis-tracker>（public）。Pages を `main` の `/docs` で公開。`ALLOWED_ORIGIN` を `https://nagaimodon.github.io` にして再デプロイ。公開サイトが本番 API を読めること、エラーがないことを確認 |
| G 実機での確認 | ⏸ 待ち | 依頼1・依頼2 |

---

## 人間への依頼

### 依頼1：Bot のトークンを登録する（フェーズ D）

トークンは Claude に送らず、ご自身のターミナルで扱ってください。

1. Bot がまだサーバーに招待されていなければ、次の URL をブラウザで開き、クロッキー用のサーバーを選んで **認証** する
   `https://discord.com/oauth2/authorize?client_id=1579795519881084950&scope=bot&permissions=68608`
2. <https://discord.com/developers/applications> → **Croquis Log** → 左メニュー **Bot** → **Reset Token** → **Yes, do it!** → **Copy**（まだ控えていなければ）
3. Windows のスタートメニューから **PowerShell** を開き（Claude Code の外の普通のターミナル）、次を1行ずつ実行する

   ```powershell
   cd （このリポジトリのフォルダ）\worker
   $env:DISCORD_TOKEN = "ここにトークンを貼る"; node tools/connect-once.mjs; Remove-Item Env:DISCORD_TOKEN
   ```

   `接続成功: Croquis Log` のように出れば OK

4. 同じ PowerShell で次を実行し、`Enter a secret value:` と聞かれたらトークンを貼り付けて Enter

   ```powershell
   npx.cmd wrangler secret put DISCORD_TOKEN
   ```

   `Success! Uploaded secret DISCORD_TOKEN` と出れば完了。Claude に「登録した」と伝える
5. メモ帳などに控えたトークンは消す

登録すると、1分以内に Worker が動き始める。最初の1回はチャンネルの現在位置を記録するだけなので、**登録から1〜2分たってから**画像を投稿してほしい（それより前の投稿は取り込まれない）。

### 依頼2：実機での確認（フェーズ G）

依頼1 から1〜2分たってから行う。

1. クロッキー用チャンネルに画像を1枚貼る（12/4 の絵でもよい。記録は投稿した日＝12/8 になる）
   - 1分以内に Bot が「🟡 受け付けました」と削除キーを返信し、サイトの今日のマスが黄色になる
   - 約5〜6分後に返信が「🟢 公開しました」に変わり、マスが緑になって画像が出る
2. 誤爆テスト（戻ってから）：画像をもう1枚貼り、Bot の返信が来たら5分以内に元の投稿を消す → 数分後に Bot の返信も消え、記録されない
3. 削除テスト（戻ってから）：テスト用の投稿の削除キーを、削除専用ページ <https://nagaimodon.github.io/croquis-tracker/delete/> に入れて削除する → 記録と画像が消える

結果は Claude が `wrangler tail` と D1 のクエリで確認する。

---

## 要相談

現在なし。解決済みのもの：

- リポジトリ名と公開設定 → オーナーの回答により `croquis-tracker` を public で作成（2026-12-08）
- workers.dev のサブドメインが `croquis-tracker-worker` に自動で決まった件 → オーナーの回答により、このまま使う
- `croquis-tracker.zip` → 残しておく

---

## 作業ログ

### フェーズ A（実装とテスト）

以前の実装（`croquis-tracker.zip`）を土台にし、指示書との違いを直した。

- `worker/src/index.js`
  - テストのため処理を関数に分け、export した（`runScheduled`・`handleFetch` など）
  - 定期処理で、新着の取得が失敗しても猶予後の確定処理は実行するようにした
  - 元画像を取得した場合、JPEG の EXIF（APP1 セグメント）を取り除く `stripExif` を追加（純粋な JS）
  - 画像が1枚でも取得できなければ `pending` のまま再試行。KV の上限（25MB）を超える画像だけは保存しない
  - 返信の書き換え・削除に失敗したときはログを出す
  - 削除キーの文字の偏りをなくした（31文字から均等に選ぶ）
  - 1回の起動でのサブリクエスト（外部へのリクエスト）を45件までに制限した。無料プランの上限50件を超えると処理が途中で止まるため。超えそうなら、残りは次回の起動に回す（`last_id` は1件ずつ進めるので、取りこぼしや二重返信はない）
- `worker/test/`：`node:test` で34件。D1 は Node 組み込みの `node:sqlite` に `schema.sql` を流した偽物、KV は Map、fetch は差し替えで用意した
- `docs/index.html`
  - API に接続できないときに目立つ警告を出すようにした
  - スマホでヒートマップを右へスクロールしても、曜日ラベルが残るようにした
  - 選択中のマスの枠を青にした（緑のマスと見分けられるように）
- `worker/tools/screenshot.mjs`：Playwright で偽データを表示し、スクリーンショットを撮る。はみ出し（横スクロール）・コンソールエラー・ヒートマップの初期位置も自動で確認する

#### スクリーンショット

| | ライト | ダーク |
|---|---|---|
| デスクトップ（1100px） | [desktop.png](screenshots/desktop.png) | [desktop-dark.png](screenshots/desktop-dark.png) |
| スマホ（390px） | [mobile.png](screenshots/mobile.png) | [mobile-dark.png](screenshots/mobile-dark.png) |

- 削除専用ページ：[delete-desktop.png](screenshots/delete-desktop.png)（削除成功）・[delete-mobile.png](screenshots/delete-mobile.png)（キー違い）・[delete-mobile-dark.png](screenshots/delete-mobile-dark.png)（形式違い）
- API に接続できないとき：[mobile-error.png](screenshots/mobile-error.png)

確認結果：どの幅でもページ全体の横スクロールはない。ヒートマップの初期位置は右端。コンソールエラーはない。

### フェーズ B（README）

`README.md` に、初回セットアップ、設定の変更方法、ログとデータの見方、削除の方法、トラブル対応をまとめた。

---

### 追加：過去の投稿の取り込み（2026-12-08、オーナーの依頼）

チャンネルにあった過去の画像を、投稿日の日付で登録してほしいという依頼を受けた。仕様（初回は過去の投稿を取り込まない）は変えず、オーナーが位置を指定したときだけ動く「バックフィル」として追加した（手順は README）。

- 結果：9件を取り込み、すべて公開済みになった（2026-09-12・13・14・15・17・19、10-17、11-30、12-04）。各投稿に削除キー付きの返信あり
- テスト：5件を追加（合計39件すべて成功）
- 公開サイトで 9日分が緑になり、画像が表示されることを確認した：`screenshots-local/live-desktop.png`・`live-mobile.png`（実際の作品が写っているため、Git には入れずローカルにだけ置く）
- 保存された JPEG に APP1（EXIF）がないことを確認した
- ギャラリーの画像が縦長の枠で切れていたので、画像本来の縦横比で表示するように直した

### 追加：Bot の返信を通知なしにする（2026-12-08、オーナーの依頼）

返信に Discord のフラグ `SUPPRESS_NOTIFICATIONS`（4096）を付けた。テストで確認し、デプロイ済み。書き換え（「公開しました」への編集）は、もともと通知されない。

### 履歴の書き換え（2026-12-08、オーナーの許可を得て実施）

実際の作品が写ったスクリーンショットを誤って push したため、そのコミットを作り直して force push した。GitHub 上では、古いコミットの SHA を直接知っていれば、しばらく参照できる可能性がある（GitHub 側のキャッシュ。完全に消すには GitHub サポートへの依頼が必要）。

### 追加：ページを開いたときの表示日を変更（2026-12-08、オーナーの指示）

今日の画像があれば今日、なければ（昨日の記録の有無にかかわらず）昨日を表示するようにした（以前は「画像のある直近の日」）。CLAUDE.md 5章も合わせて直した。Playwright で3パターン（今日やった／今日は待機中で昨日やった／今日も昨日もなし）を確認した。

### 追加：見た目の変更（2026-12-08、オーナーの指示）

- トップページから日付の説明文（「日付は毎朝4:00（JST）に切り替わります。」）を消した
- 削除フォームをトップページから外し、専用ページ <https://nagaimodon.github.io/croquis-tracker/delete/> にした。トップページからはリンクしない。検索エンジンに載らないよう `noindex` を付けた
- Playwright で、トップページに削除へのリンクやフォームがないこと、削除ページの成功・キー違い・形式違いの表示、はみ出しとコンソールエラーがないことを確認した

### 追加：fork した人がブラウザだけで公開できるようにする（2026-12-08、オーナーの指示）

- `.github/workflows/deploy.yml`：GitHub の Secrets（`CLOUDFLARE_API_TOKEN`・`DISCORD_TOKEN`）と Variables（`CLOUDFLARE_ACCOUNT_ID`・`CHANNEL_ID`）を入れて Run workflow を押すと、テスト → Bot の Gateway 接続 → D1・KV の確保 → スキーマ適用 → Worker のデプロイ → トークン登録 → サイトの公開まで行う。設定が足りないときは失敗にせず、注意を出して飛ばす。過去の画像の取り込みは Run workflow のチェックで選べる（初回だけ有効）
- `worker/tools/deploy.mjs`：上の Cloudflare 側の処理。手元からも `npm run deploy` で使える。何度実行しても同じ結果になる
- `wrangler.toml` はテンプレート（`wrangler.template.toml`）から生成するようにし、Git から外した。作者の ID がリポジトリに残らない
- サイトの API の URL は `docs/config.js` にまとめ、Actions が公開時に書き換える
- Workers Logs（`[observability]`）を有効にし、ダッシュボードでログを見られるようにした
- README は fork して使う人向けに短く書き直した
- 確認したこと：テスト44件成功。`deploy.mjs` を作者のアカウントで実行し、既存の D1・KV を見つけて使い回すこと、生成した設定が以前と一致することを確認した。Variables（`CHANNEL_ID`・`CLOUDFLARE_ACCOUNT_ID`）は作者のリポジトリに登録済み
- **未確認**：D1・KV を新しく作る流れ（新しいアカウントがないため）と、Actions でのデプロイの全体（作者のリポジトリに Cloudflare の API トークンがないため）。作者のリポジトリは、今は従来どおり `main` の `/docs` から Pages を公開している

## 完了条件

- [x] `npm test` がすべて通る
- [x] Playwright で撮ったスクリーンショット（デスクトップとスマホ）に崩れがない
- [x] Worker がデプロイされ、`/api/data` が JSON を返す（2026-12-08 確認。本番 API につないだサイトもエラーなし）
- [x] GitHub Pages が公開され、サイトにエラーが表示されない（2026-12-08 確認）
- [ ] 実機での確認
  - [ ] 画像を投稿すると、1分以内に Bot が削除キーを返信し、サイトの今日のマスが黄色になる
  - [ ] 約5〜6分後に返信が「公開しました」に変わり、マスが緑になって画像が表示される
  - [ ] 画像を投稿し、5分以内に元のメッセージを消すと、Bot の返信も消えて記録されない
  - [ ] サイトから削除キーで削除すると、記録と画像が消える
- [x] README.md に、オーナーが一人で運用できる手順が書かれている
- [ ] `PROGRESS.md` に最終結果・公開 URL・残った課題がまとめられている

## 残った課題・メモ

- **画像の縮小（メディアプロキシ）が効いていない**：取り込んだ9枚は、どれも元画像（2039×2894 の JPEG・PNG、600〜800KB）のまま保存された。プロキシでの縮小・WebP 変換が失敗し、仕様どおり元画像に切り替わったため。表示と保存には問題なく、KV の 1GB に対して1日1枚でも数年はもつ。原因を調べるため、失敗したときのステータスをログに出すようにした。次に投稿したときに `npx wrangler tail` で `image fetch failed (proxy)` の行を確認する

- `npm install` 時に `workerd` などのインストールスクリプトが npm の設定で止められている。`wrangler deploy --dry-run` は成功したので、デプロイには影響しない見込み（`wrangler dev` を使う場合は要確認）
- 作業フォルダの `croquis-tracker.zip`（以前の実装）は `.gitignore` で除外している。不要なら削除してよい（削除は未実施）
