# Croquis Log

Discord のチャンネルに画像を貼るだけで、クロッキーをした日が GitHub の草のようなヒートマップに記録されるサイトです。サーバーは不要で、Cloudflare と GitHub の無料枠だけで動きます（クレジットカードの登録も不要）。

```
画像を貼る → 1分以内に Bot が削除キーを返信（黄）→ 5分後に公開（緑）
             5分以内に元の投稿を消せば取り消し
```

## 自分用に作る（ブラウザだけ・約15分）

### 1. fork する
このリポジトリを右上の **Fork** から自分のアカウントにコピーします。

### 2. Discord の Bot を作る
1. [Developer Portal](https://discord.com/developers/applications) → **New Application**
2. **Bot** → **Reset Token** でトークンをコピー。同じ画面の **MESSAGE CONTENT INTENT** を ON
3. **OAuth2 → URL Generator** で `bot` と、`View Channels` / `Send Messages` / `Read Message History` にチェック → 出てきた URL で自分のサーバーに招待
4. Discord の **設定 → 詳細設定 → 開発者モード** を ON → 使うチャンネルを右クリック → **チャンネル ID をコピー**

### 3. Cloudflare の API トークンを作る
1. [Cloudflare](https://dash.cloudflare.com/sign-up) に無料登録
2. ダッシュボードの **Workers & Pages** を開き、右側の **Account ID** をコピー
3. 右上のアイコン → **My Profile → API Tokens → Create Token** → テンプレート **Edit Cloudflare Workers** の **Use template**
4. Permissions に **Account / D1 / Edit** を1行追加 → **Continue to summary → Create Token** → トークンをコピー

### 4. fork したリポジトリに設定する
**Settings → Secrets and variables → Actions** で次を登録します。

| 種類 | 名前 | 値 |
|---|---|---|
| Secrets | `CLOUDFLARE_API_TOKEN` | 手順3のトークン |
| Secrets | `DISCORD_TOKEN` | 手順2の Bot トークン |
| Variables | `CLOUDFLARE_ACCOUNT_ID` | 手順3の Account ID |
| Variables | `CHANNEL_ID` | 手順2のチャンネル ID |

**Settings → Pages** の Source を **GitHub Actions** にします。

### 5. デプロイする
**Actions** タブ → （初回は緑のボタンで Actions を有効にする）→ **deploy** → **Run workflow**。
チャンネルにすでにある画像も取り込みたいときは、チェックを入れてから実行します。

数分で完了し、`https://<ユーザー名>.github.io/croquis-tracker/` で公開されます。以後は main に push するたびに自動でデプロイされます。

> 実行直後の1分間は準備だけなので、画像はその後に貼ってください。

## 使い方
- 画像付きの投稿はすべてクロッキーとして記録します（Bot の投稿と画像のない投稿は無視）。1日に何枚貼っても、その日は「やった」の1日分です
- 日付は毎朝 4:00（JST）に切り替わります
- 公開後に消したいときは `https://<ユーザー名>.github.io/croquis-tracker/delete/` に削除キーを入れます（トップページからはリンクしていないので、ブックマークしておく）

## 設定を変える
Variables に次を追加・変更して、**Run workflow** で再デプロイします。

| 名前 | 意味 | 初期値 |
|---|---|---|
| `GRACE_MINUTES` | 取り消せる猶予（分） | `5` |
| `DAY_START_HOUR` | 日付が切り替わる時刻（JST） | `4` |
| `ALLOWED_ORIGIN` | API を使えるサイト（独自ドメインにしたとき） | `https://<ユーザー名>.github.io` |

## 困ったとき
| 症状 | 確認すること |
|---|---|
| Actions が「設定が足りない」で終わる | 手順4の Secrets / Variables の名前 |
| Cloudflare のステップで失敗する | API トークンの権限（D1 Edit を足したか）と Account ID |
| Bot が返信しない | Bot をサーバーに招待したか / チャンネルの権限 / MESSAGE CONTENT INTENT |
| サイトに「接続できませんでした」 | Pages の Source が GitHub Actions になっているか |
| 画像が縮小されず元のサイズで保存される | Logs の `image resize failed`。Cloudflare Images の無料枠（月5,000枚）を超えると、翌月まで元画像で保存される |

Worker のログは Cloudflare のダッシュボード（Workers & Pages → croquis-tracker → Logs）で見られます。

## 開発
```sh
cd worker
npm install
npm test            # テスト
npm run shots       # サイトのスクリーンショット（初回は npx playwright install chromium）
npm run deploy      # 手元からデプロイ（wrangler login 済みで、CHANNEL_ID を環境変数に入れる）
```

`CLAUDE.md` と `PROGRESS.md` は作者の開発記録です。使うだけなら読まなくて大丈夫です。
