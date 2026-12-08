# Croquis Log

Discord の専用チャンネルに画像を貼るだけで、その日にクロッキーをしたかどうかが GitHub の草のようなヒートマップに記録されるサイトです。

```
Discord に画像を貼る
  → 1分以内に Bot が「🟡 受け付けました＋削除キー」を返信（サイトの今日のマスが黄色）
  → 5分後、元の投稿が残っていれば画像を保存（マスが緑になり、返信が「🟢 公開しました」に変わる）
     5分以内に元の投稿を消すと誤爆として扱い、記録せず Bot の返信も消える
```

| 場所 | 役割 |
|---|---|
| `worker/` | Cloudflare Worker。1分ごとに Discord を確認し、記録（D1）と画像（KV）を保存して API を提供する |
| `docs/` | GitHub Pages で公開するサイト（トップは `index.html`、削除専用ページは `delete/index.html`。どちらも1ファイルで完結） |
| `screenshots/` | Playwright で撮った表示確認用のスクリーンショット |

自前のサーバーや常時起動の Bot は使いません。Cloudflare と GitHub の無料枠だけで動きます。

現状と次の作業は [PROGRESS.md](PROGRESS.md) にまとめています。

## 仕様

- チャンネルに投稿された**画像付きメッセージはすべてクロッキー**として扱う。Bot の投稿と画像のない投稿は無視する
- Bot の返信は通知なし（`@silent` と同じ）で送る。チャンネルには表示されるが、プッシュ通知は鳴らない
- 日付は**毎朝 4:00（JST）**に切り替わる。3:59 までの投稿は前日の分になる
- 色は3色だけ：やった＝緑 / 5分の待機中＝黄 / やっていない＝灰。1日に何枚投稿しても色は同じ
- 画像は長辺 1600px の WebP に縮小して保存する（失敗したときは元画像。JPEG は位置情報などの EXIF を取り除く）
- 投稿ごとに削除キー（`xxxx-xxxx-xxxx`）を発行する。削除専用ページ（`/delete/`）に入れると、その投稿と画像が消える。サーバーにはキーのハッシュだけを保存する
- 5分を過ぎてから Discord 側で投稿を消しても、記録は残る（消したいときは削除キーを使う）
- Worker を最初に動かした時点より前の投稿は取り込まない

---

## 初回セットアップ

PowerShell で実行します。`npx` が「スクリプトの実行が無効」と止まるときは、`npx` を `npx.cmd` に置き換えてください。Node.js 22 以上が必要です。

### 1. Discord Bot を作る

1. <https://discord.com/developers/applications> を開き、右上の **New Application** を押す。名前（例: `Croquis Log`）を入れて作成する
2. 左メニューの **Bot** を開く
   - **Reset Token** を押してトークンを表示し、コピーしてメモ帳などに一時的に控える（**他人に見せない・どこにも貼らない**）
   - 下の **Privileged Gateway Intents** にある **MESSAGE CONTENT INTENT** を ON にして **Save Changes**
3. 左メニューの **OAuth2** → **OAuth2 URL Generator** を開く
   - SCOPES で `bot` にチェック
   - BOT PERMISSIONS で `View Channels`・`Send Messages`・`Read Message History` にチェック
   - 一番下の URL をブラウザで開き、自分のサーバーを選んで招待する
4. Discord アプリの **ユーザー設定 → 詳細設定 → 開発者モード** を ON にする。クロッキー用チャンネルを右クリック → **チャンネル ID をコピー**
5. Bot を一度だけ Gateway に接続しておく（一度も接続したことのない Bot は、メッセージを送れないことがあるため）

   ```powershell
   cd worker
   npm install
   $env:DISCORD_TOKEN = "（控えたトークン）"; node tools/connect-once.mjs; Remove-Item Env:DISCORD_TOKEN
   ```

   `接続成功: Bot名` と出れば完了です。

### 2. Cloudflare を準備する

`worker` フォルダで実行します。

```powershell
npx wrangler login                          # ブラウザが開くので Cloudflare にログインして許可する
npx wrangler d1 create croquis              # 表示された database_id を控える
npx wrangler kv namespace create IMAGES     # 表示された id を控える
```

`worker/wrangler.toml` を書き換えます。

- `CHANNEL_ID` … 手順 1-4 のチャンネル ID
- `database_id` … D1 の ID
- `[[kv_namespaces]]` の `id` … KV の ID

続けて実行します。

```powershell
npx wrangler d1 execute croquis --remote --file=schema.sql   # テーブルを作る
npx wrangler secret put DISCORD_TOKEN                        # 聞かれたらトークンを貼り付けて Enter
npx wrangler deploy
```

最後に表示される `https://croquis-tracker.<サブドメイン>.workers.dev` が API の URL です。ブラウザで `…/api/data` を開き、`{"today":"…","dayStartHour":4,"posts":[]}` のように表示されれば成功です。

### 3. GitHub Pages で公開する

1. `docs/index.html` と `docs/delete/index.html` の `const API = "…";` を、手順 2 の Worker の URL に書き換えてコミット・push する
2. GitHub のリポジトリの **Settings → Pages** で、Source を **Deploy from a branch**、Branch を `main`、フォルダを `/docs` にして Save
3. 数分後に `https://<ユーザー名>.github.io/<リポジトリ名>/` で公開される
4. `wrangler.toml` の `ALLOWED_ORIGIN` を `"https://<ユーザー名>.github.io"` に変えて `npx wrangler deploy` し直す（ほかのサイトから API を使われにくくなる）

---

## 運用

### 設定を変える

`worker/wrangler.toml` の `[vars]` を書き換えて、`worker` フォルダで `npx wrangler deploy` を実行します。

| 設定 | 意味 | 初期値 |
|---|---|---|
| `CHANNEL_ID` | 監視するチャンネル | — |
| `GRACE_MINUTES` | 誤爆とみなす猶予（分） | `5` |
| `DAY_START_HOUR` | 日付が切り替わる時刻（JST） | `4` |
| `ALLOWED_ORIGIN` | API を呼べるサイトのオリジン | `"*"` |

チャンネルを変えた場合は、古いチャンネルの位置が残っているので、次も実行してください（新しいチャンネルの最新位置から取り込みが始まります）。

```powershell
npx wrangler d1 execute croquis --remote --command "DELETE FROM meta WHERE k='last_id'"
```

Bot のトークンを作り直したときは、`npx wrangler secret put DISCORD_TOKEN` でもう一度登録します。

### 過去の投稿を取り込む（バックフィル）

ふだんは、Worker を動かし始めた時点より前の投稿を取り込みません。過去の画像を、それぞれの投稿日の日付で取り込みたいときは、取り込みを始める位置（この ID より前を取り込む）を D1 に入れます。

```powershell
# 現在の位置を確認（last_id より前がまだ取り込まれていない）
npx wrangler d1 execute croquis --remote --command "SELECT * FROM meta"
# last_id に 1 を足した値を入れると、last_id のメッセージ自身から過去へさかのぼる
npx wrangler d1 execute croquis --remote --command "INSERT INTO meta (k,v) VALUES ('backfill_before','<ID>') ON CONFLICT(k) DO UPDATE SET v=excluded.v"
```

- 1分ごとに3件ずつ古い方へさかのぼり、Bot が各投稿に「⏳ 過去の投稿として登録しました」と削除キーを返信する。次の起動で画像が保存され、返信が「🟢 公開しました」に変わる
- Bot の投稿と画像のない投稿は無視し、すでに登録済みの投稿には返信しない
- チャンネルの最初までさかのぼると、`backfill_before` が `done` になって止まる

### ログ・データを見る

```powershell
npx wrangler tail                                   # Worker のログをリアルタイムで見る（Ctrl+C で終了）
npx wrangler d1 execute croquis --remote --command "SELECT message_id, day, status, datetime(posted_at/1000,'unixepoch','+9 hours') AS jst FROM posts ORDER BY posted_at DESC LIMIT 20"
npx wrangler d1 execute croquis --remote --command "SELECT * FROM meta"
```

Cloudflare のダッシュボード（Workers & Pages → croquis-tracker）でも、実行回数やエラーを確認できます。

### 投稿を消す

- **5分以内**：Discord で元の投稿を消す → 次の確認で Bot の返信も消え、記録されません
- **公開後**：削除専用ページ <https://nagaimodon.github.io/croquis-tracker/delete/> を開き、削除キーを入れて削除します。削除キーは Bot の返信に書いてあります
  - トップページからはリンクしていません。URL をブックマークしておいてください
- 画像はブラウザに最大1日キャッシュされるため、削除直後は画像の URL を直接開くと見えることがあります（サイトの一覧からはすぐ消えます）

### 開発者向け

```powershell
cd worker
npm test          # Worker のテスト（node:test）
npm run shots     # サイトを偽データで表示して ../screenshots/ にスクリーンショットを保存（Playwright）
```

`npm run shots` を初めて実行する前に、`npx playwright install chromium` でブラウザを入れておきます。

---

## トラブルシューティング

| 症状 | 確認すること |
|---|---|
| Bot が返信しない | `npx wrangler tail` でエラーを見る / Bot をサーバーに招待したか / チャンネルの権限（閲覧・送信・履歴の閲覧）/ `connect-once.mjs` を実行したか |
| ログに `poll failed: 401` | トークンが間違っているか作り直された → `npx wrangler secret put DISCORD_TOKEN` |
| ログに `poll failed: 403` | Bot がそのチャンネルを見る権限がない |
| ログに `poll failed: 404` | `CHANNEL_ID` が間違っている |
| 画像を貼っても反応しない（ログにエラーなし） | MESSAGE CONTENT INTENT が ON か（OFF だと添付ファイルが見えない） |
| 黄色のまま緑にならない | ログに `download failed` や `check failed` が出ていないか。失敗したものは毎分再試行される |
| サイトに「サーバー（API）に接続できませんでした」 | `docs/index.html` の `API` の URL / `ALLOWED_ORIGIN` がサイトのオリジンと一致しているか |
| 初回デプロイ直後の投稿が記録されない | 初回の起動は位置の記録だけを行うため。1分ほど待ってから投稿する |

## 無料枠の目安

- 1分ごとの実行は1日 1,440 回で、Workers（1日10万リクエスト）・D1・KV の無料枠に収まります
- KV の書き込みは1日 1,000 回まで、容量は 1GB までです。画像は1枚 数百KB 程度なので、数千枚まで保存できます
