# Croquis Log

Discordの専用チャンネルに画像を貼ると、GitHub Pagesのヒートマップに記録されるクロッキー継続サイトです。

```
Discordに画像を貼る
  → 1分以内に Bot が「🟡 受け付けました＋削除キー」を返信（サイトは黄色）
  → 5分後に元投稿が残っていれば画像を保存（サイトは緑、返信は「🟢 公開しました」に変化）
     5分以内に元投稿を消した場合は誤爆として破棄（Botの返信も消える）
```

| 場所 | 役割 |
|---|---|
| `worker/` | Cloudflare Worker。1分ごとにDiscordを確認し、データ（D1）と画像（KV）を保存してAPIを提供 |
| `docs/` | GitHub Pagesで公開するサイト |

## 仕様

- 日付は 4:00 JST 区切り（3:59 までの投稿は前日扱い）
- 色: やった=緑 / 5分の待機中=黄 / なし=灰。枚数は関係なし
- 画像は長辺1600pxのWebPに縮小して保存
- 削除キーを使うとサイトから投稿を削除できる
- Botの投稿・画像のない投稿は無視
- **Workerを最初にデプロイした時点より前の投稿は取り込まない**

## 必要なもの

- Discordアカウント、自分のサーバー
- Cloudflareアカウント（無料。クレジットカード登録不要）
- GitHubアカウント
- Node.js 22以上（PCでコマンドを実行するため）

---

## 1. Discord Botを作る

1. [Discord Developer Portal](https://discord.com/developers/applications) → **New Application**（名前は自由）
2. 左メニュー **Bot**
   - **Reset Token** → トークンをコピーして控える（他人に見せない）
   - **Privileged Gateway Intents** の **MESSAGE CONTENT INTENT** をONにして保存
3. 左メニュー **OAuth2** → **OAuth2 URL Generator**
   - SCOPES: `bot`
   - BOT PERMISSIONS: `View Channels` / `Send Messages` / `Read Message History`
   - 生成されたURLを開き、自分のサーバーに招待
4. Discordの **ユーザー設定 → 詳細設定 → 開発者モード** をON → クロッキー用チャンネルを右クリック → **チャンネルIDをコピー**
5. Botを一度だけGatewayに接続しておく（一度も接続していないBotは返信できないことがあるため）

   ```powershell
   cd worker
   $env:DISCORD_TOKEN="（トークン）"; node tools/connect-once.mjs
   ```
   `接続成功: Bot名` と出ればOKです。

## 2. Cloudflare Workerをデプロイする

`worker` フォルダで実行します。

```powershell
cd worker
npx wrangler login                          # ブラウザでCloudflareにログイン

npx wrangler d1 create croquis              # 表示された database_id を控える
npx wrangler kv namespace create IMAGES     # 表示された id を控える
```

`wrangler.toml` の以下を書き換えます。

- `CHANNEL_ID` … 手順1-4のチャンネルID
- `database_id` … D1のID
- `id`（kv_namespaces）… KVのID

続けて実行します。

```powershell
npx wrangler d1 execute croquis --remote --file=schema.sql   # テーブル作成
npx wrangler secret put DISCORD_TOKEN                        # トークンを貼り付け
npx wrangler deploy
```

最後に表示される `https://croquis-tracker.xxxx.workers.dev` を控えます。
ブラウザで `…workers.dev/api/data` を開いて `{"today":…,"posts":[]}` のように出れば成功です。

## 3. GitHub Pagesで公開する

1. GitHubで新しい公開リポジトリを作り、このフォルダ一式をpush
2. `docs/index.html` の `const API = "…"` を手順2のWorkerのURLに書き換えてpush
3. リポジトリの **Settings → Pages** → Source: **Deploy from a branch** → Branch: `main` / フォルダ: `/docs` → Save
4. 数分後 `https://<ユーザー名>.github.io/<リポジトリ名>/` で公開されます

公開できたら、`wrangler.toml` の `ALLOWED_ORIGIN` を `"https://<ユーザー名>.github.io"` に変えて `npx wrangler deploy` し直すと、他サイトからAPIを呼ばれにくくなります（任意）。

## 4. 動作確認

1. チャンネルに画像を1枚貼る
2. 1分以内にBotが「🟡 受け付けました」と削除キーを返信 → サイトの今日のマスが黄色
3. 約5〜6分後に返信が「🟢 公開しました」に変わる → サイトが緑になり画像が表示
4. 誤爆テスト: 画像を貼って、Botの返信が来たあと5分以内に元投稿を削除 → 数分後にBotの返信も消え、記録されない

※ 初回デプロイ直後の1分間は初期化だけ行うので、その間に貼った画像は取り込まれません。

---

## 運用メモ

- **ログを見る**: `npx wrangler tail`
- **設定を変える**（猶予・日付切り替え時刻）: `wrangler.toml` の `GRACE_MINUTES` / `DAY_START_HOUR` を変えて再デプロイ
- **削除後の表示**: 画像はブラウザに1日キャッシュされるため、削除直後も見える場合があります。リストからはすぐ消えます
- **無料枠**: 1分ごとの実行は1日1,440回で、Workers・D1・KVの無料枠に十分収まります。画像は1枚200KB前後なので、KVの1GBで数千枚分です
- **画像の縮小**: Discordの画像プロキシで縮小・WebP変換しています。失敗した場合は元画像をそのまま保存します

## トラブルシューティング

| 症状 | 確認すること |
|---|---|
| Botが返信しない | `wrangler tail` でエラー確認 / Botの権限 / `connect-once.mjs` を実行したか |
| `poll failed: 403` | Botがチャンネルを見られる権限があるか |
| 画像なしの投稿として無視される | MESSAGE CONTENT INTENT がONか |
| サイトに「データを取得できませんでした」 | `docs/index.html` のAPIのURL / `ALLOWED_ORIGIN` |
