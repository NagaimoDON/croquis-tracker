# PROGRESS

最終更新: 2026-12-09

## 現在の状態

**すべてのフェーズが完了。** サイト：<https://nagaimodon.github.io/croquis-tracker/>（削除ページ：<https://nagaimodon.github.io/croquis-tracker/delete/>）

| フェーズ | 状態 | メモ |
|---|---|---|
| A 実装とテスト | ✅ 完了 | `npm test` 34件すべて成功。スクリーンショット確認済み |
| B README | ✅ 完了 | |
| C Cloudflare の準備 | ✅ 完了 | ログインは 0.5章のアカウントと一致。作成済みの D1・KV の ID を toml に反映し、テーブルがあることを確認した（データは0件） |
| D Discord の情報 | ✅ 完了 | `CHANNEL_ID` を反映。トークンはオーナーが登録 |
| E デプロイ | ✅ 完了 | `https://croquis-tracker.croquis-tracker-worker.workers.dev`。`/api/data` が JSON を返すことを確認 |
| F GitHub | ✅ 完了 | <https://github.com/NagaimoDON/croquis-tracker>（public）。Pages を `main` の `/docs` で公開。`ALLOWED_ORIGIN` を `https://nagaimodon.github.io` にして再デプロイ。公開サイトが本番 API を読めること、エラーがないことを確認 |
| G 実機での確認 | ✅ 完了 | 2026-12-08 にオーナーが確認（下の「最終結果」） |

---

## 人間への依頼

現在なし（依頼1：トークンの登録、依頼2：実機での確認は、どちらも 2026-12-08 に完了）。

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
- **未確認**：D1・KV を新しく作る流れ（新しいアカウントがないため）
- 2026-12-09：オーナーが Secret `CLOUDFLARE_API_TOKEN`（テンプレート Edit Cloudflare Workers ＋ D1 Edit）を登録し、Pages の公開方法を GitHub Actions に切り替えて Run workflow を実行した → **check・テスト・Cloudflare へのデプロイ・サイトの公開まですべて成功**。既存の D1・KV を使い回し、Images バインディング（`RESIZE`）もこのトークンでそのまま付いた（縮小なしへのフォールバックは起きなかった）。公開サイトの `config.js` が Worker の URL に書き換わり、トップ・削除ページともエラーなし、cron も正常。`DISCORD_TOKEN` は登録せず、Worker に登録済みのものを使っている
- これ以降は `main` に push するたびに、Worker とサイトの両方が Actions で自動デプロイされる

### 追加：画像の縮小を Cloudflare Images に切り替え（2026-12-09、オーナーの依頼）

- オーナーが Observability で `image fetch failed (proxy): 403 text/html` を確認した（12/8 23:30 と 23:32）
- 調査：同じ URL（署名なし）を手元と Cloudflare のエッジ（`wrangler dev --remote` の一時プレビュー）から取得して比べた
  - 手元：media.discordapp.net も cdn.discordapp.com も `404 text/plain`（"This content is no longer available."）
  - エッジ：media.discordapp.net だけ `403 text/html`（タイトル "Attention Required! | Cloudflare"）。User-Agent を DiscordBot・なし・Mozilla に変えても同じ。cdn.discordapp.com は手元と同じ 404
  - 結論：Discord のメディアプロキシは Workers からのアクセスを WAF で拒否している。User-Agent では直らず、回避もしない
- Cloudflare Images の公式ドキュメントで確認したこと：「By default, all users are on the Images Free plan」「5,000 unique transformations each month for free」「You will not be charged for exceeding the limits in the Free plan」（超えると 9422 エラーで失敗するだけ）。入力は 20MB まで。**カード登録が要るかどうかは、ドキュメントには明記がない**
- 実際に試したこと：カード未登録の作者のアカウントで、一時プレビューから Images バインディングを使い、保存済みの画像を変換した。PNG 2894×2039（675KB）→ WebP 1600×1127（59KB）、JPEG 2039×2894（629KB）→ WebP 1127×1600（80KB）。それぞれ 0.2〜0.4秒
- 変更内容
  - メディアプロキシをやめ、元画像を取得 → JPEG なら EXIF を除去 → Images バインディング `RESIZE` で長辺 1600px の WebP にして保存する
  - 縮小に失敗したとき（無料枠の超過など）や、バインディングがないとき（GIF もそのまま保存）は、元画像を保存する
  - 失敗したときのログに、ホスト、パラメータ名、署名（ex/is/hm）の有無、server・cf-mitigated・cf-ray、本文の先頭200文字を出すようにした。署名の値とトークンは伏せる
  - `deploy.mjs`：Images バインディング付きのデプロイに失敗したら、それを外してデプロイし直す（fork した人の API トークンで Images が使えない場合に備えるため。未確認）
  - テスト：49件すべて成功
- 本番にデプロイした（version 9a1400e2）。デプロイ後、`/api/data` と cron が正常に動くことを `wrangler tail` で確認した
- **未確認**：実際の投稿が WebP で保存されること（次に投稿したときに、D1 の images.content_type が `image/webp` になるかを見る）

### 追加：保存済みの画像を WebP に変換（2026-12-09、オーナーの依頼）

- 保存済みの10枚を、一時プレビュー（Images バインディングだけを持つ変換用 Worker）で長辺 1600px の WebP にし、KV を上書きして D1 の content_type・width・height を更新した
- 合計 約6.4MB → 0.72MB（1枚 53〜90KB）。10枚とも `/img/:id` が `image/webp` で返ることを確認した。無料枠は10件分を使った
- 変換前の元画像は、作業フォルダの `originals-local/`（Git には入れない）にバックアップした
- KV は書き換えてから反映まで1分ほどかかった。ブラウザに古い画像のキャッシュ（最大1日）が残ることがあるが、内容は同じ

### 追加：画像をクリックするとページ内でプレビュー（2026-12-09、オーナーの依頼）

- ギャラリーの画像をクリックすると、`<dialog>` で拡大表示する。× ボタン、Esc、背景のクリックで閉じる
- その日に複数枚あるときは、‹ › ボタン、左右の矢印キー、スマホでは左右のスワイプで切り替える
- 中クリックや Ctrl＋クリックは、今までどおり新しいタブで開く
- Playwright で確認した（デスクトップ・スマホ・ダークの4ケース）：開く、矢印キーで次の画像、Esc と背景のクリックで閉じる、ページは移動しない、コンソールエラーなし。スクリーンショットは `screenshots/*-viewer.png`

### 追加：ページ下部に「これまでのクロッキー」の一覧（2026-12-09、オーナーの依頼）

- 公開済みの画像を、新しい順にサムネイルで並べる（日付ラベル付き）。クリックするとプレビューが開き、一覧全体を前後に移動できる
- 負荷を抑えるための工夫
  - 一覧用に長辺 400px の WebP サムネイル（1枚 6〜11KB）を使う。公開時に本体と一緒に作り、KV の `thumb:<id>` に入れる。新しい配信パス `/thumb/:id` は、サムネイルがなければ本体を返す
  - 最初は21枚だけ出し、「もっと見る」で21枚ずつ追加する。画像は `loading="lazy"` で読み込む
  - 60秒ごとの再取得で一覧の内容が変わらなければ、描き直さない（画像を読み直さない）
  - 削除キーで消したときは、サムネイルも消える
- 画像1枚につき Cloudflare Images の変換は2回（本体とサムネイル）になった。無料枠の月5,000回で、月2,500枚まで縮小できる。1回の cron で使う外部アクセスの見積もりは、画像1枚あたり3回に直した
- 保存済みの10枚にもサムネイルを作った（合計 約81KB）
- テスト：50件すべて成功。Playwright で確認したこと：最初は21枚、「もっと見る」で42枚、一覧の画像をクリックすると正しい日付でプレビューが開く、再取得しても一覧を描き直さない、横スクロールなし、コンソールエラーなし
- 本番にデプロイした（version 67831e44）

## 完了条件

- [x] `npm test` がすべて通る
- [x] Playwright で撮ったスクリーンショット（デスクトップとスマホ）に崩れがない
- [x] Worker がデプロイされ、`/api/data` が JSON を返す（2026-12-08 確認。本番 API につないだサイトもエラーなし）
- [x] GitHub Pages が公開され、サイトにエラーが表示されない（2026-12-08 確認）
- [x] 実機での確認（2026-12-08 オーナーが確認。2026-12-09 に D1・KV のクエリで裏付け）
  - [x] 画像を投稿すると、1分以内に Bot が削除キーを返信し、サイトの今日のマスが黄色になる
  - [x] 約5〜6分後に返信が「公開しました」に変わり、マスが緑になって画像が表示される
  - [x] 画像を投稿し、5分以内に元のメッセージを消すと、Bot の返信も消えて記録されない
  - [x] サイトから削除キーで削除すると、記録と画像が消える
- [x] README.md に、オーナーが一人で運用できる手順が書かれている
- [x] `PROGRESS.md` に最終結果・公開 URL・残った課題がまとめられている

## 最終結果（2026-12-09）

- 公開 URL：<https://nagaimodon.github.io/croquis-tracker/>（API：`https://croquis-tracker.croquis-tracker-worker.workers.dev`）
- 実機での確認：2026-12-08 に、オーナーが投稿の公開、誤爆の取り消し、削除キーでの削除が正しく動くことを確かめた
- D1・KV のクエリでも裏付けた（2026-12-09）
  - D1：posts 10件（過去分9件＋12/8 の1件）、すべて `done`。待機中のまま残った投稿はない。images 10件で、投稿と結びつかない画像もない
  - KV：キー10件で、D1 の images と一致する
  - よって、誤爆テストと削除テストの投稿は、D1・KV のどちらにも残っていない
- テスト：44件すべて成功

## 残った課題・メモ

- 画像の縮小が効いていなかった件 → 2026-12-09 に解決（下の「追加：画像の縮小を Cloudflare Images に切り替え」）。それまでに保存した10枚は元画像のまま

- `npm install` 時に `workerd` などのインストールスクリプトが npm の設定で止められている。`wrangler deploy --dry-run` は成功したので、デプロイには影響しない見込み（`wrangler dev` を使う場合は要確認）
- 作業フォルダの `croquis-tracker.zip`（以前の実装）は `.gitignore` で除外している。不要なら削除してよい（削除は未実施）
