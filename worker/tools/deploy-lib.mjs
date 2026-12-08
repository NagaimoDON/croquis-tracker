// deploy.mjs で使う、外部と通信しない小さな関数（テストできるように分けている）

export const DISCORD_EPOCH = 1420070400000n;

// 時刻(ms)から Discord のメッセージID（Snowflake）を作る。この ID より前＝その時刻より前の投稿
export function snowflakeAt(ms) {
  return String((BigInt(ms) - DISCORD_EPOCH) << 22n);
}

// wrangler.template.toml の {{NAME}} を置き換える。値のない項目があればエラー
export function renderTemplate(template, values) {
  return template.replace(/\{\{(\w+)\}\}/g, (_, k) => {
    const v = values[k];
    if (v === undefined || v === null || v === "") throw new Error(`設定 ${k} の値がありません`);
    if (/["\\\n]/.test(String(v))) throw new Error(`設定 ${k} に使えない文字が入っています`);
    return String(v);
  });
}

// 既存の wrangler.toml から [vars] の値を読む（手元で再デプロイするとき、前回の設定を引き継ぐため）
export function readVars(toml) {
  const out = {};
  for (const m of toml.matchAll(/^\s*([A-Z_]+)\s*=\s*"([^"]*)"\s*$/gm)) out[m[1]] = m[2];
  return out;
}

// wrangler deploy の出力から workers.dev の URL を取り出す
export function parseWorkerUrl(output, name = "croquis-tracker") {
  const re = new RegExp(`https://${name}\\.[a-z0-9-]+\\.workers\\.dev`, "i");
  const m = stripAnsi(output).match(re);
  return m ? m[0] : null;
}

export function stripAnsi(s) {
  return String(s).replace(/\x1b\[[0-9;]*m/g, "");
}

// wrangler の出力から JSON 部分（最初の [ か { から最後の ] か }）を取り出す
export function extractJson(output) {
  const s = stripAnsi(output);
  const start = s.search(/[[{]/);
  const end = Math.max(s.lastIndexOf("]"), s.lastIndexOf("}"));
  if (start < 0 || end < start) throw new Error("wrangler の出力に JSON がありません");
  return JSON.parse(s.slice(start, end + 1));
}

export function validate(values) {
  const errors = [];
  if (!/^\d{17,20}$/.test(values.CHANNEL_ID || "")) errors.push("CHANNEL_ID は Discord のチャンネルID（17〜20桁の数字）にしてください");
  if (!/^(\*|https?:\/\/[^/\s"]+)$/.test(values.ALLOWED_ORIGIN || "")) errors.push('ALLOWED_ORIGIN は "*" か "https://<ユーザー名>.github.io" の形にしてください');
  if (!/^\d+$/.test(values.GRACE_MINUTES || "")) errors.push("GRACE_MINUTES は分を表す整数にしてください");
  if (!/^([0-9]|1[0-9]|2[0-3])$/.test(values.DAY_START_HOUR || "")) errors.push("DAY_START_HOUR は 0〜23 の整数にしてください");
  return errors;
}

// wrangler.toml から [images] の節を取り除く（その節の直前のコメントも含めて、次の節の手前まで）
export function withoutImagesBinding(toml) {
  return toml.replace(/(?:^#[^\n]*\n)*^\[images\]\n(?:^(?!\[|#)[^\n]*\n)*/m, "");
}
