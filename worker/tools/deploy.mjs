// Cloudflare に必要なものをそろえて Worker をデプロイする（何度実行しても同じ結果になる）
//
//   1. D1 データベース "croquis" と KV "croquis-images" を探し、なければ作る
//   2. wrangler.template.toml から wrangler.toml を作る（ID と設定を埋め込む）
//   3. schema.sql を適用する（IF NOT EXISTS なので既存のデータは消えない）
//   4. Worker をデプロイし、workers.dev の URL を得る
//      （Images バインディングで失敗したら、それを外してデプロイし直す）
//   5. DISCORD_TOKEN があれば secret として登録する
//   6. --backfill を付けたときは、チャンネルの過去の画像を取り込む設定をする（最初の1回だけ有効）
//
// GitHub Actions（.github/workflows/deploy.yml）から呼ばれる。手元からも実行できる:
//   cd worker; $env:CHANNEL_ID="..."; node tools/deploy.mjs
//
// 環境変数:
//   CHANNEL_ID       必須（手元で2回目以降は、前回の wrangler.toml の値を使う）
//   ALLOWED_ORIGIN   サイトのオリジン（例 https://yourname.github.io）。省略時は前回の値か "*"
//   GRACE_MINUTES    省略時 5 / DAY_START_HOUR 省略時 4
//   DISCORD_TOKEN    あれば Worker の secret に登録する（ログには出さない）
//   CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID   Actions から使うとき（手元では wrangler login で代用できる）

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync, appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { snowflakeAt, renderTemplate, readVars, parseWorkerUrl, extractJson, stripAnsi, validate, withoutImagesBinding } from "./deploy-lib.mjs";

const D1_NAME = "croquis";
const KV_TITLE = "croquis-images";
const WORKER_NAME = "croquis-tracker";

const dir = fileURLToPath(new URL("..", import.meta.url));
// wrangler の実行ファイル（package.json の bin から探す。exports で直接 require できないため）
const wranglerPkg = JSON.parse(readFileSync(dir + "node_modules/wrangler/package.json", "utf8"));
const wranglerBin = dir + "node_modules/wrangler/" + (typeof wranglerPkg.bin === "string" ? wranglerPkg.bin : wranglerPkg.bin.wrangler);
const backfill = process.argv.includes("--backfill");

function wrangler(args, { input, quiet = false } = {}) {
  const r = spawnSync(process.execPath, [wranglerBin, ...args], {
    cwd: dir,
    input,
    encoding: "utf8",
    env: { ...process.env, FORCE_COLOR: "0", WRANGLER_SEND_METRICS: "false" },
    maxBuffer: 64 * 1024 * 1024,
  });
  const out = stripAnsi((r.stdout || "") + (r.stderr || ""));
  if (r.status !== 0) {
    console.error(out);
    throw new Error(`wrangler ${args[0]} ${args[1] ?? ""} が失敗しました（終了コード ${r.status}）`);
  }
  if (!quiet) console.log(out.trim().split("\n").filter((l) => !/telemetry|^\s*$/i.test(l)).join("\n"));
  return out;
}

function step(msg) { console.log(`\n=== ${msg}`); }

// ---------- 1. D1・KV ----------
step("D1 データベースを確認");
let d1 = extractJson(wrangler(["d1", "list", "--json"], { quiet: true })).find((d) => d.name === D1_NAME);
if (!d1) {
  console.log(`${D1_NAME} がないので作成します`);
  wrangler(["d1", "create", D1_NAME]);
  d1 = extractJson(wrangler(["d1", "list", "--json"], { quiet: true })).find((d) => d.name === D1_NAME);
  if (!d1) throw new Error("D1 を作成しましたが見つかりません");
}
console.log(`D1: ${D1_NAME} (${d1.uuid})`);

step("KV を確認");
const listKv = () => extractJson(wrangler(["kv", "namespace", "list"], { quiet: true })).find((n) => n.title === KV_TITLE);
let kv = listKv();
if (!kv) {
  console.log(`${KV_TITLE} がないので作成します`);
  const out = wrangler(["kv", "namespace", "create", KV_TITLE]);
  kv = listKv();
  if (!kv) {
    const m = out.match(/([0-9a-f]{32})/);
    if (!m) throw new Error("KV を作成しましたが ID がわかりません");
    kv = { id: m[1], title: KV_TITLE };
  }
}
console.log(`KV: ${kv.title} (${kv.id})`);

// ---------- 2. wrangler.toml ----------
step("wrangler.toml を作成");
const tomlPath = dir + "wrangler.toml";
const prev = existsSync(tomlPath) ? readVars(readFileSync(tomlPath, "utf8")) : {};
const pick = (k, def) => process.env[k]?.trim() || prev[k] || def;
const values = {
  CHANNEL_ID: pick("CHANNEL_ID"),
  ALLOWED_ORIGIN: pick("ALLOWED_ORIGIN", "*"),
  GRACE_MINUTES: pick("GRACE_MINUTES", "5"),
  DAY_START_HOUR: pick("DAY_START_HOUR", "4"),
  D1_ID: d1.uuid,
  KV_ID: kv.id,
};
const errors = validate(values);
if (errors.length) throw new Error(errors.join("\n"));
writeFileSync(tomlPath, renderTemplate(readFileSync(dir + "wrangler.template.toml", "utf8"), values));
console.log(`CHANNEL_ID=${values.CHANNEL_ID} ALLOWED_ORIGIN=${values.ALLOWED_ORIGIN} GRACE_MINUTES=${values.GRACE_MINUTES} DAY_START_HOUR=${values.DAY_START_HOUR}`);

// ---------- 3. スキーマ ----------
step("テーブルを作成（既存のデータはそのまま）");
wrangler(["d1", "execute", D1_NAME, "--remote", "--file=schema.sql", "--yes"], { quiet: true });
console.log("OK");

// ---------- 4. デプロイ ----------
step("Worker をデプロイ");
let deployOut;
try {
  deployOut = wrangler(["deploy"]);
} catch (e) {
  // 画像の縮小（Cloudflare Images）が使えないアカウントやトークンでも動くように、縮小なしでもう一度試す
  console.warn("::warning::Images バインディング付きでのデプロイに失敗したので、画像の縮小なし（元画像を保存）でデプロイし直します");
  writeFileSync(tomlPath, withoutImagesBinding(readFileSync(tomlPath, "utf8")));
  deployOut = wrangler(["deploy"]);
}
const url = parseWorkerUrl(deployOut, WORKER_NAME);
if (!url) throw new Error("デプロイしましたが workers.dev の URL がわかりません。Cloudflare のダッシュボードで workers.dev のサブドメインを確認してください");

// ---------- 5. トークン ----------
if (process.env.DISCORD_TOKEN?.trim()) {
  step("DISCORD_TOKEN を登録");
  wrangler(["secret", "put", "DISCORD_TOKEN"], { input: process.env.DISCORD_TOKEN.trim(), quiet: true });
  console.log("OK");
} else {
  console.log("\nDISCORD_TOKEN が渡されていないので、トークンの登録は飛ばしました（登録済みならそのまま使われます）");
}

// ---------- 6. 過去分の取り込み ----------
if (backfill) {
  step("過去の画像を取り込む設定");
  const before = snowflakeAt(Date.now());
  // DO NOTHING: 一度設定したら（取り込み済みでも）上書きしない。削除キーで消した投稿が再び取り込まれるのを防ぐ
  wrangler(["d1", "execute", D1_NAME, "--remote", "--yes", "--command",
    `INSERT INTO meta (k, v) VALUES ('backfill_before', '${before}') ON CONFLICT(k) DO NOTHING`], { quiet: true });
  console.log("OK（1分ごとに数件ずつ取り込みます。すでに設定済みだった場合は何もしません）");
}

console.log(`\nWORKER_URL=${url}`);
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `worker_url=${url}\n`);
