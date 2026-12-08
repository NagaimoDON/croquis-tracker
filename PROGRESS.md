# PROGRESS

最終更新: 2026-12-08

## 現在の状態

フェーズ A・B は完了。**フェーズ C（Cloudflare）と F（GitHub）は、ログインを待っている**。フェーズ D（Discord）は依頼中。

| フェーズ | 状態 | メモ |
|---|---|---|
| A 実装とテスト | ✅ 完了 | `npm test` 34件すべて成功。スクリーンショット確認済み |
| B README | ✅ 完了 | |
| C Cloudflare の準備 | ⏸ 待ち | `wrangler whoami` が未ログイン → 依頼1 |
| D Discord の情報 | ⏸ 待ち | 依頼2 |
| E デプロイ | 未着手 | C・D のあと |
| F GitHub | ⏸ 待ち | `gh` が未ログイン → 依頼3。公開設定は要相談1 |
| G 実機での確認 | 未着手 | |

---

## 人間への依頼

### 依頼1：Cloudflare にログインする（フェーズ C）

1. Cloudflare のアカウントがなければ <https://dash.cloudflare.com/sign-up> で作る（無料。クレジットカードは不要）
2. Claude Code の入力欄で、次をそのまま入力して Enter（先頭の `!` を含める）

   ```
   ! cd C:\Users\akihi\Documents\_claude_folder\crq_tracker\worker; npx.cmd wrangler login
   ```

3. ブラウザが開くので、Cloudflare にログインして **Allow** を押す
4. ターミナルに `Successfully logged in.` と出たら完了。Claude に「ログインした」と伝える

### 依頼2：Discord Bot を作り、チャンネル ID を教える（フェーズ D）

1. <https://discord.com/developers/applications> を開き、右上の **New Application** → 名前（例: `Croquis Log`）を入れて **Create**
2. 左メニューの **Bot** を開く
   1. **Reset Token** → **Yes, do it!** → 表示されたトークンを **Copy** して、メモ帳に一時的に貼っておく
      - **トークンは Claude に送らないでください。** チャットにもファイルにも書かないこと
   2. 少し下の **Privileged Gateway Intents** で **MESSAGE CONTENT INTENT** を ON → 下に出る **Save Changes**
3. 左メニューの **OAuth2** を開き、**OAuth2 URL Generator** で
   1. SCOPES の **bot** にチェック
   2. 下に出る BOT PERMISSIONS で **View Channels**・**Send Messages**・**Read Message History** にチェック
   3. 一番下の GENERATED URL を **Copy** → ブラウザで開く → クロッキー用のサーバーを選んで **認証**
4. Discord アプリで **ユーザー設定（歯車）→ 詳細設定 → 開発者モード** を ON
5. クロッキー用チャンネルを右クリック → **チャンネル ID をコピー** → **この ID を Claude に送る**（ID は公開されても問題ない）
6. Bot を一度だけ Gateway に接続する。PowerShell（Claude Code の外の、普通のターミナル）を開いて、次を1行ずつ実行する

   ```powershell
   cd C:\Users\akihi\Documents\_claude_folder\crq_tracker\worker
   $env:DISCORD_TOKEN = "ここにトークンを貼る"; node tools/connect-once.mjs; Remove-Item Env:DISCORD_TOKEN
   ```

   `接続成功: Croquis Log` のように出れば OK

7. トークンを Worker に登録する（**依頼1のあと**に行う。同じ PowerShell で）

   ```powershell
   npx.cmd wrangler secret put DISCORD_TOKEN
   ```

   `Enter a secret value:` と聞かれたらトークンを貼り付けて Enter。
   ※ Worker がまだ存在しない場合は「作成しますか」と聞かれるので `Y`。
   ※ D1・KV の作成と `wrangler.toml` の書き換えを Claude が済ませてから行うほうが確実なので、Claude から「準備できた」と伝えるまで待ってもよい
8. 終わったらメモ帳のトークンは消す

### 依頼3：GitHub CLI にログインする（フェーズ F）

Claude Code の入力欄で次を入力し、表示に従ってブラウザで認証する（`GitHub.com` → `HTTPS` → `Login with a web browser` を選ぶ）。

```
! gh auth login
```

---

## 要相談

### 要相談1：リポジトリの名前と公開設定（フェーズ F の前に決めたい）

2つの指示が食い違っている。

- このプロジェクトの `CLAUDE.md`（8章）：リポジトリ名は `croquis-tracker`、GitHub Pages のため **public** で作る
- 上位フォルダの `CLAUDE.md`：新規リポジトリ名は `claude-` で始め、**必ず private**。公開設定の変更とサイトの公開は事前確認が必要

無料プランの GitHub Pages は public リポジトリでしか使えない。どちらにするか決めてほしい。

- 案A（推奨）：プロジェクトの指示どおり `croquis-tracker` を **public** で作り、Pages を有効にする
- 案B：`claude-croquis-tracker` を public で作る（命名だけ上位の規則に合わせる）。サイトの URL は `…github.io/claude-croquis-tracker/` になる
- 案C：GitHub が有料プランなら private のまま Pages を使う（`gh` ログイン後に確認できる）

公開してよいことが確認できるまで、リポジトリは作らない。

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

- 削除フォームを開いた状態：[desktop-delete-open.png](screenshots/desktop-delete-open.png)
- API に接続できないとき：[mobile-error.png](screenshots/mobile-error.png)

確認結果：どの幅でもページ全体の横スクロールはない。ヒートマップの初期位置は右端。コンソールエラーはない。

### フェーズ B（README）

`README.md` に、初回セットアップ、設定の変更方法、ログとデータの見方、削除の方法、トラブル対応をまとめた。

---

## 完了条件

- [x] `npm test` がすべて通る
- [x] Playwright で撮ったスクリーンショット（デスクトップとスマホ）に崩れがない
- [ ] Worker がデプロイされ、`/api/data` が JSON を返す
- [ ] GitHub Pages が公開され、サイトにエラーが表示されない
- [ ] 実機での確認
  - [ ] 画像を投稿すると、1分以内に Bot が削除キーを返信し、サイトの今日のマスが黄色になる
  - [ ] 約5〜6分後に返信が「公開しました」に変わり、マスが緑になって画像が表示される
  - [ ] 画像を投稿し、5分以内に元のメッセージを消すと、Bot の返信も消えて記録されない
  - [ ] サイトから削除キーで削除すると、記録と画像が消える
- [x] README.md に、オーナーが一人で運用できる手順が書かれている
- [ ] `PROGRESS.md` に最終結果・公開 URL・残った課題がまとめられている

## 残った課題・メモ

- `npm install` 時に `workerd` などのインストールスクリプトが npm の設定で止められている。`wrangler deploy --dry-run` は成功したので、デプロイには影響しない見込み（`wrangler dev` を使う場合は要確認）
- 作業フォルダの `croquis-tracker.zip`（以前の実装）は `.gitignore` で除外している。不要なら削除してよい（削除は未実施）
