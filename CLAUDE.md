# Croquis Log — Claude Code 作業指示書

このファイルはこのプロジェクトで最初に読む指示です。ここに書いた仕様・手順・停止条件に従い、人間の操作が必要な箇所以外は自分で判断して最後まで進めてください。

---

## 0. ゴール

Discord の専用チャンネルに画像を貼るだけで、「その日にクロッキーをしたか」が GitHub の草のようなヒートマップに記録され、GitHub Pages で公開されている状態にする。

完了条件は「11. 完了条件」に書いた。すべて満たしたら作業終了とし、`PROGRESS.md` に結果をまとめる。

---

## 0.5 作成済みのリソース（2026-12-08 時点）

Cloudflare 側は以下をダッシュボードで作成済み。**新しく作り直さず、これを使う。**

| 項目 | 値 |
|---|---|
| アカウント ID | `175361d540a4c36c7edc4df6d39e6a42` |
| D1 データベース名 | `croquis` |
| D1 database_id | `20972485-11eb-4862-a210-f332422b9eb8` |
| KV namespace 名 | `croquis-images`（バインディング名は `IMAGES`） |
| KV id | `8e4b32e7469e4a7f96c96caf3f4463c8` |

Discord 側は以下を作成済み。

| 項目 | 値 |
|---|---|
| アプリ名 | `Croquis Log` |
| Application ID | `1579795519881084950` |
| Message Content Intent | 有効化済み |
| クロッキー用チャンネル ID（`CHANNEL_ID`） | `1548342236750549033` |
| 招待 URL | `https://discord.com/oauth2/authorize?client_id=1579795519881084950&scope=bot&permissions=68608`（View Channels / Send Messages / Read Message History） |

- Bot トークンはオーナーが用意する。トークンはオーナーが自分で `wrangler secret put` する（7章を参照）
- D1 には 4章の schema（posts / images / meta とインデックス）を適用済み。`schema.sql` は `IF NOT EXISTS` で書き、再適用しても壊れないようにしておく
- workers.dev のサブドメインはまだ登録していない。初回の `wrangler deploy` で聞かれたら、`PROGRESS.md` でオーナーに名前を決めてもらう

---

## 1. 仕様（変更禁止）

以下はオーナーが決めた仕様である。実装の都合で変えたくなったら、変えずに `PROGRESS.md` の「要相談」に書いて止まる。

### 投稿と判定
- 特定サーバーの特定チャンネル（`CHANNEL_ID`）に投稿された**画像付きメッセージはすべてクロッキー**として扱う
- Bot の投稿と画像のない投稿は無視する
- 投稿を検出したら、Bot が**同じチャンネルに返信**して「受け付けた旨」「公開予定時刻」「削除キー」を知らせる（サーバーは本人と信頼できる人しかいない前提なので、DM にしなくてよい）
- 投稿から **5分の猶予**を置く。
  - 5分経過時点で元メッセージが消えていたら**誤爆**とし、記録を破棄して Bot の返信も消す
  - 編集で画像がなくなっていた場合も誤爆と同じ扱いにする
  - 残っていれば**公開してよい画像**とみなし、画像を保存して公開する。Bot の返信は「公開しました＋削除キー」に書き換える
- 猶予を過ぎたあとに Discord 側で削除されても、検知はしない（記録は残る）

### 日付
- 日付は **毎朝 4:00 JST** に切り替わる。3:59 までの投稿は前日の分として扱う
- 計算式：`new Date(ms + (9 - 4) * 3600_000).toISOString().slice(0, 10)`

### 表示
- 色は3色だけにする：**やった＝緑 / 5分の待機中＝黄 / やっていない＝灰**
- 1日に何枚投稿しても色の濃さは変えない
- 待機中の投稿の画像はサイトに出さない

### 削除
- 投稿ごとに削除キーを発行する。形式は `xxxx-xxxx-xxxx`（紛らわしい文字を除いた英小文字と数字）
- サイトの削除専用ページ（`/delete/`）に削除キーを入れると、その投稿と画像が完全に消える
- DB には削除キーそのものを保存せず、**SHA-256 ハッシュだけ**を保存する

### 制約
- **自前のサーバーは使わない。** 常時起動の Bot も作らない
- 利用するのは無料枠だけにする（クレジットカード登録が必要なサービスや有料プランは使わない）
- 投稿の手間を増やさない。スラッシュコマンドは使わず、画像を貼るだけにする

---

## 2. アーキテクチャ（決定済み）

```
Discord チャンネルに画像を貼る
   ↓（1分以内）
Cloudflare Worker（Cron Trigger で毎分起動）
  ・REST API で新着メッセージを取得し、待機中として D1 に登録
  ・同じチャンネルに削除キーを返信
   ↓（投稿から5分後）
  ・元メッセージの存在を確認
      消えていた → 破棄し、返信も削除
      残っていた → 画像を縮小して KV に保存し、完了にする。返信を書き換える
  ・HTTP API: /api/data, /img/:id, /api/delete
   ↑
GitHub Pages（docs/index.html）が API を読んで表示する
```

- Discord Gateway（WebSocket）は使わず、**REST のポーリング**で実装する。これがサーバーを不要にしている要の部分なので変えないこと
- データの保存先は D1、画像の保存先は Workers KV にする（どちらも無料枠で使え、カード登録も不要）
- 画像を Git リポジトリに入れてはいけない。削除しても履歴に残ってしまうため

---

## 3. リポジトリ構成

```
croquis-tracker/
├─ CLAUDE.md            … この指示書
├─ PROGRESS.md          … 進捗・要相談・人間への依頼（自分で作成・更新する）
├─ README.md            … オーナー向けのセットアップ・運用手順
├─ .gitignore           … .wrangler/ node_modules/ .dev.vars を必ず含める
├─ worker/
│  ├─ wrangler.template.toml … wrangler.toml の元。wrangler.toml は tools/deploy.mjs が生成し、Git に入れない
│  ├─ package.json      … wrangler を devDependency に入れる。テスト用スクリプトも置く
│  ├─ schema.sql
│  ├─ src/index.js
│  ├─ test/             … node:test によるテスト
│  └─ tools/           … connect-once.mjs、deploy.mjs（D1・KV の確保からデプロイまで）、screenshot.mjs
└─ docs/
   ├─ index.html        … サイト本体（HTML・CSS・JS を1ファイルにまとめる）
   ├─ delete/index.html … 削除専用ページ
   └─ config.js         … API の URL（Actions でデプロイすると自動で書き換わる）
.github/workflows/deploy.yml … fork した人がブラウザだけで公開できるようにするデプロイ（2026-12-08 追加）
```

同じフォルダに以前の実装（`worker/src/index.js` や `docs/index.html`）がすでにある場合は、それを土台にする。この指示書と食い違う箇所は、指示書に合わせて直す。

---

## 4. Worker の実装要件

### wrangler.toml
- `[triggers] crons = ["* * * * *"]`
- vars には次を置く：`CHANNEL_ID`、`ALLOWED_ORIGIN`（初期値 `"*"`、公開後に Pages のオリジンへ変更）、`GRACE_MINUTES = "5"`、`DAY_START_HOUR = "4"`
- バインディングは D1（`DB`）と KV（`IMAGES`）の2つ
- `DISCORD_TOKEN` は **secret で設定**する。toml やコードに書かない

### schema.sql
- `posts`：message_id（主キー）, posted_at（ミリ秒）, day, status（`pending`/`done`）, key_hash, reply_id
- `images`：id（KV のキー。`<message_id>-<連番>`）, message_id, content_type, width, height
- `meta`：k, v（`last_id` などを入れる）
- 用途に合わせてインデックスを張る

### 定期処理（scheduled）
1. **初回起動時**（`last_id` がまだない）はチャンネルの最新メッセージ ID だけを記録し、過去の投稿は取り込まない
2. `GET /channels/{id}/messages?after={last_id}&limit=50` で新着を取得し、ID の昇順で処理する（1回の起動で最大5ページ）。ID の大小比較は BigInt で行う
3. 新規の画像投稿は `INSERT OR IGNORE` で登録する。二重に返信しないよう、実際に挿入できたときだけ返信する
   - 返信には `message_reference` を付け、`allowed_mentions: { parse: [], replied_user: false }` にする
   - 公開予定時刻は Discord のタイムスタンプ記法 `<t:UNIX:R>` で書く
4. 猶予を過ぎた `pending` の投稿を確認する
   - `GET` が 404 なら誤爆として扱う
   - 404 以外のエラーなら何もせず、次回に再試行する
   - 画像を保存できなかった場合も `pending` のままにして、次回に再試行する
5. 完了したら返信を書き換える。削除キーは DB に保存していないので、自分の返信の本文から読み取る

### 画像の保存
- 元画像（`url`、cdn.discordapp.com）を取得し、**JPEG なら EXIF（APP1 セグメント）を取り除く**（GPS 情報の流出を防ぐため。純粋な JS で実装する）
- 縮小は Cloudflare Images の Workers バインディング（`[images] binding = "RESIZE"`）で行う：長辺 1600px の WebP にする（アスペクト比は保つ）。無料枠は月5,000件で、超えても課金されず失敗するだけ（2026-12-09 変更）
  - Discord のメディアプロキシ（media.discordapp.net）は、Workers からのアクセスを Cloudflare の「Attention Required!」ページ（403）で拒否する。User-Agent を変えても同じだったので使わない（2026-12-09 に確認）
- 縮小に失敗したとき・バインディングがないときは、元画像（JPEG は EXIF を除いたもの）をそのまま保存する。元画像を取得できなかったときだけ、次回に再試行する
- Workers 上で画像処理ライブラリを使ってデコード・リサイズしてはいけない。無料枠の CPU 時間を超えるため
- KV の値の上限（25MB）を超える画像は保存しない

### HTTP API
| メソッド・パス | 内容 |
|---|---|
| `GET /api/data` | `{ today, dayStartHour, posts: [{ id, day, status, postedAt, images: [{src,w,h}] }] }`。`Cache-Control: no-store` を付ける。待機中の投稿は images を空にする |
| `GET /img/:id` | KV から画像を返す。id は `^\d+-\d+$` の形だけ受け付ける。`Cache-Control: public, max-age=86400` |
| `GET /thumb/:id` | 一覧用のサムネイル（KV の `thumb:<id>`）を返す。なければ本体を返す（2026-12-09 追加） |
| `POST /api/delete` | `{ key }` を受け取り、ハッシュが一致する投稿と画像（KV と D1 の両方）を削除する。キーが一致しなければ 404 |
| `OPTIONS *` | CORS のプリフライトに応答する |

すべてのレスポンスに `ALLOWED_ORIGIN` を使った CORS ヘッダーを付ける。例外が起きてもスタックトレースは返さず、`{"error":"internal_error"}` と 500 を返す。

### tools/connect-once.mjs
一度も Gateway に接続したことのない Bot は、メッセージの送信を拒否されることがある。その対策として、Gateway に1回だけ接続（IDENTIFY して READY を受け取る）してから切断するスクリプトを用意する。Node 22 の組み込み `WebSocket` を使い、依存パッケージは入れない。トークンは環境変数 `DISCORD_TOKEN` から読む。

---

## 5. サイトの実装要件（docs/index.html）

- 1ファイルで完結させる（API の URL だけは共通の config.js から読む）。外部ライブラリは使わない
- API の URL は `docs/config.js` の `window.CROQUIS_API` に置く（2026-12-08 オーナーの指示で、fork しやすくするため変更）
- 表示する内容
  - 統計：**連続日数**（今日がまだ緑でなければ昨日から数える）、**累計日数**、**今日の状態**（やった！／待機中…／まだ）
  - ヒートマップ：53週分、日曜始まり、右端が今日。月のラベルと曜日のラベル（月・水・金）を付ける。今日のマスは枠線で示す。未来の日はマスを出さない
  - 凡例：なし・待機中・やった
  - ページ下部に「これまでのクロッキー」として、公開済みの画像を新しい順にサムネイル（`/thumb/:id`、長辺 400px）で並べる。21枚ずつ「もっと見る」で追加する（2026-12-09 オーナーの指示）
  - 画像をクリックすると、ページ内で拡大表示する（閉じる・前後の画像への切り替えができる。2026-12-09 オーナーの指示）
  - マスをクリックすると、その日の画像一覧を出す。初期表示は、今日の画像があれば今日、なければ（記録の有無にかかわらず）昨日を出す（2026-12-08 オーナーの指示で変更）
  - 削除フォーム：トップページには置かず、専用ページ `docs/delete/index.html`（URL は `/croquis-tracker/delete/`）にする。トップページからリンクしない。`noindex` を付ける。実行前に確認を出し、結果を表示する（2026-12-08 オーナーの指示で変更）
  - 日付の切り替わり時刻などの説明文は載せない（2026-12-08 オーナーの指示）
- 60秒ごとに再取得する
- 日付は `"YYYY-MM-DD"` を UTC として計算し、閲覧者のタイムゾーンの影響を受けないようにする
- ダークモードに対応する（`prefers-color-scheme`）。スマホ幅（390px）でも横スクロールが出ないようにする。ただしヒートマップの中だけは横スクロールしてよく、初期位置は右端にする
- API に接続できなかったときは、その旨を表示する

---

## 6. テスト（自分で実行すること）

`worker/test/` に `node:test` でテストを書き、`npm test` で実行できるようにする。外部と通信する部分（D1・KV・fetch）は、偽物（fake）を注入するかモックに差し替えてテストする。そのために必要なら、`index.js` の処理を関数に分けてよい。

最低限、次をテストする：
- 日付の境界：03:59 JST は前日、04:00 JST は当日、翌日 01:00 JST は前日
- 削除キーの形式と、ハッシュでの照合
- 初回起動では取り込まないこと
- Bot の投稿と画像のない投稿を無視すること
- 同じメッセージを二重に登録・返信しないこと
- 猶予前は何もしないこと
- 猶予後に 404 なら破棄して返信も消すこと／残っていれば完了にすること／404 以外のエラーなら pending のまま残すこと
- `/api/data` が待機中の画像を返さないこと
- `/api/delete` で D1 と KV の両方から消えること／キーが違えば 404 になること
- EXIF の除去で APP1 セグメントがなくなり、画像本体は壊れないこと

サイトは Playwright で確認する。`/api/data` を偽のデータに差し替え、デスクトップ幅（1100px）とスマホ幅（390px）でスクリーンショットを撮って目で確認する。コンソールエラーがないことも確認する。スクリーンショットは `PROGRESS.md` から参照できる場所に保存する。

---

## 7. 作業の進め方

フェーズごとに `PROGRESS.md` を更新し、意味のある単位で git commit する。

| フェーズ | 内容 | 人間の操作 |
|---|---|---|
| A | 実装とテスト（4〜6章）。`npm test` がすべて通るまで | 不要 |
| B | README.md を作成（オーナー向けの手順） | 不要 |
| C | Cloudflare の準備：`npx wrangler whoami` でログインを確認し、0.5章のアカウントと一致するか確かめる → 0.5章の D1・KV の ID を toml に反映 → `npx wrangler d1 execute croquis --remote --command "SELECT name FROM sqlite_master"` でテーブルがあるか確認する | ログインしていなければ依頼 |
| D | 0.5章の `CHANNEL_ID` を toml に反映（Bot 作成・Intent 設定は済み） | トークンの登録（`wrangler secret put`）と `connect-once.mjs` の実行を依頼 |
| E | `npx wrangler deploy` → `/api/data` が JSON を返すか確認 → `docs/index.html` の API を書き換える | 不要 |
| F | GitHub：リポジトリを作って push → Pages を `main` ブランチの `/docs` で有効化（`gh api` で設定）→ `ALLOWED_ORIGIN` を Pages のオリジンに変えて再デプロイ | gh にログインしていなければ依頼 |
| G | 実機での確認（11章） | 画像の投稿を依頼 |

人間の操作が必要になったら、次の手順を守る。
1. `PROGRESS.md` の「人間への依頼」に、**何を・どこで・どの順に**やればよいかを、初心者でも迷わない細かさで書く
2. 依頼と関係なく進められる作業があれば、先に進める
3. 待つしかなくなったら、そこで止まって依頼内容を報告する

### 人間に依頼する作業（自分ではやらないこと）
- **Discord Developer Portal での作業**：アプリの作成、トークンの発行、**MESSAGE CONTENT INTENT** の有効化、OAuth2 で Bot をサーバーに招待（scope は `bot`、権限は View Channels / Send Messages / Read Message History）、チャンネル ID の取得（開発者モードを ON にする）
- **トークンを扱う作業**：`npx wrangler secret put DISCORD_TOKEN` と `node tools/connect-once.mjs` は、オーナーが自分のターミナルで実行する。トークンを受け取ったり、ファイルやログに書いたりしてはいけない
- **アカウントの作成とブラウザでのログイン**：Cloudflare のアカウント作成と `wrangler login` の承認、`gh auth login`

---

## 8. GitHub リポジトリについての注意

- GitHub Pages は、**無料プランでは公開リポジトリでしか使えない**。サイト自体を公開する前提なので、このリポジトリは**公開（public）**で作る。ただし `gh api user` で確認して有料プランだった場合は、非公開でもよい
- 公開リポジトリになるので、push の前に毎回、トークンや ID 以外の秘密情報が含まれていないか `git diff --cached` で確認する。D1・KV の ID とチャンネル ID は公開されても問題ない
- リポジトリ名は `croquis-tracker` にする。同じ名前のリポジトリがすでにあれば、上書きせずに止まって相談する

---

## 9. 環境（Windows）

- PowerShell で実行する前提で書く。`npx` が実行ポリシーで止まるときは `npx.cmd` を使う
- Node.js 22 以上が必要。なければ `PROGRESS.md` でインストールを依頼する
- wrangler はグローバルに入れず、`worker/package.json` の devDependency として入れる

---

## 10. 止まって相談すること

次のどれかに当てはまったら、作業を止めて `PROGRESS.md` の「要相談」に書く。
- 1章の仕様を変えないと実現できない
- 有料プランやカード登録が必要になる
- 既存のリポジトリ・Cloudflare のリソース・Discord のメッセージ（Bot 自身の返信以外）を削除・上書きする必要がある
- 同じエラーを3回試しても解消できない
- Discord や Cloudflare の API 仕様が、この指示書の前提と違っている（公式ドキュメントで確認したうえで報告する）

---

## 11. 完了条件

- [ ] `npm test` がすべて通る
- [ ] Playwright で撮ったスクリーンショット（デスクトップとスマホ）に崩れがない
- [ ] Worker がデプロイされ、`/api/data` が JSON を返す
- [ ] GitHub Pages が公開され、サイトにエラーが表示されない
- [ ] 実機での確認（オーナーに依頼し、結果を `wrangler tail` と D1 のクエリで確認する）
  - [ ] 画像を投稿すると、1分以内に Bot が削除キーを返信し、サイトの今日のマスが黄色になる
  - [ ] 約5〜6分後に返信が「公開しました」に変わり、マスが緑になって画像が表示される
  - [ ] 画像を投稿し、5分以内に元のメッセージを消すと、Bot の返信も消えて記録されない
  - [ ] サイトから削除キーで削除すると、記録と画像が消える
- [ ] README.md に、オーナーが一人で運用できる手順（設定の変更方法・ログの見方・トラブル対応）が書かれている
- [ ] `PROGRESS.md` に最終結果・公開 URL・残った課題がまとめられている
