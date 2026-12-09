// クロッキー記録 Worker
// - 1分ごと: Discordチャンネルを確認 → 新規画像投稿を「待機中」にして削除キーを返信
// - 猶予(既定5分)経過後: 元投稿が残っていれば画像を保存して「完了」、消えていれば誤爆として破棄
// - HTTP: /api/data（サイト用データ）, /img/:id（画像）, /api/delete（削除キーで削除）

const DISCORD_API = "https://discord.com/api/v10";
const USER_AGENT = "DiscordBot (https://github.com/croquis-tracker, 1.0)";
const MAX_SIDE = 1600; // 保存時の長辺(px)
const THUMB_SIDE = 400; // サムネイル（ページ下部の一覧用）の長辺(px)
const KV_MAX_BYTES = 25 * 1024 * 1024; // KVの値の上限
const KEY_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"; // 紛らわしい文字(i,l,o,0,1)を除外
const MAX_PAGES = 5;
// Discord のメッセージフラグ SUPPRESS_NOTIFICATIONS（@silent と同じ。プッシュ通知・デスクトップ通知を出さない）
const SUPPRESS_NOTIFICATIONS = 1 << 12;
// 過去分の取り込み（バックフィル）で1回の起動に登録する最大件数（Discordの送信レート制限に配慮）
const BACKFILL_PER_RUN = 3;
// 無料プランは1回の起動で外部へのサブリクエストが50件まで。余裕を残して45件で打ち切り、残りは次回に回す
const SUBREQUEST_BUDGET = 45;

class BudgetExceeded extends Error {}

// env.budget があれば残りを確認する（なければ制限なし。テスト用）
function ensureBudget(env, n) {
  if (env.budget && env.budget.left < n) throw new BudgetExceeded(`subrequest budget exhausted (need ${n}, left ${env.budget.left})`);
}
function spend(env) {
  if (!env.budget) return;
  ensureBudget(env, 1);
  env.budget.left--;
}

export default {
  async scheduled(_event, env, _ctx) {
    await runScheduled(env);
  },

  async fetch(request, env) {
    return handleFetch(request, env);
  },
};

// 取得に失敗しても確定処理は進める（逆も同様）
export async function runScheduled(baseEnv, budget = SUBREQUEST_BUDGET) {
  const env = { ...baseEnv, budget: { left: budget } };
  try {
    await pollNewMessages(env);
  } catch (e) {
    console.error("poll error:", e.message);
  }
  try {
    await finalizePending(env);
  } catch (e) {
    console.error("finalize error:", e.message);
  }
  try {
    await backfillOld(env);
  } catch (e) {
    console.error("backfill error:", e.message);
  }
}

export async function handleFetch(request, env) {
  const url = new URL(request.url);
  try {
    if (request.method === "OPTIONS") return withCors(new Response(null, { status: 204 }), env);
    if (request.method === "GET" && url.pathname === "/api/data") return withCors(await apiData(env, url), env);
    if (request.method === "GET" && url.pathname.startsWith("/img/")) return withCors(await serveImage(env, url), env);
    if (request.method === "GET" && url.pathname.startsWith("/thumb/")) return withCors(await serveImage(env, url, true), env);
    if (request.method === "POST" && url.pathname === "/api/delete") return withCors(await apiDelete(env, request), env);
    return withCors(json({ error: "not_found" }, 404), env);
  } catch (e) {
    console.error("fetch error:", e);
    return withCors(json({ error: "internal_error" }, 500), env);
  }
}

// ---------- 日付 ----------

// 4:00 JST区切りの日付(YYYY-MM-DD)
export function dayOf(ms, startHour = 4) {
  return new Date(ms + (9 - startHour) * 3600_000).toISOString().slice(0, 10);
}

// ---------- Discord ----------

async function discord(env, method, path, body) {
  spend(env);
  const headers = { Authorization: `Bot ${env.DISCORD_TOKEN}`, "User-Agent": USER_AGENT };
  if (body) headers["Content-Type"] = "application/json";
  return fetch(DISCORD_API + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
}

export function imageAttachments(msg) {
  return (msg.attachments || []).filter(
    (a) => (a.content_type || "").startsWith("image/") || /\.(png|jpe?g|webp|gif|heic|avif)$/i.test(a.filename || "")
  );
}

export function cmpId(a, b) {
  const x = BigInt(a), y = BigInt(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

// ---------- 定期処理 ----------

async function getMeta(env, k) {
  const row = await env.DB.prepare("SELECT v FROM meta WHERE k = ?").bind(k).first();
  return row ? row.v : null;
}
async function setMeta(env, k, v) {
  await env.DB.prepare("INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(k, v).run();
}

export async function pollNewMessages(env) {
  const ch = env.CHANNEL_ID;
  let lastId = await getMeta(env, "last_id");

  // 初回: 既存の投稿は取り込まず、現時点の最新メッセージから開始する
  if (!lastId) {
    const res = await discord(env, "GET", `/channels/${ch}/messages?limit=1`);
    if (!res.ok) throw new Error(`init fetch failed: ${res.status} ${await res.text()}`);
    const msgs = await res.json();
    await setMeta(env, "last_id", msgs[0]?.id ?? "0");
    return;
  }

  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await discord(env, "GET", `/channels/${ch}/messages?after=${lastId}&limit=50`);
    if (!res.ok) throw new Error(`poll failed: ${res.status} ${await res.text()}`);
    const msgs = (await res.json()).sort((a, b) => cmpId(a.id, b.id));
    if (msgs.length === 0) break;

    for (const m of msgs) {
      if (cmpId(m.id, lastId) <= 0) continue;
      await registerMessage(env, m);
      lastId = m.id;
      await setMeta(env, "last_id", lastId);
    }
    if (msgs.length < 50) break;
  }
}

// 過去分の取り込み（オーナーが meta.backfill_before にメッセージIDを入れたときだけ動く）
// そのIDより前のメッセージを新しい順にさかのぼり、画像投稿を投稿日の日付で登録する。
// 登録後は通常と同じく finalizePending が画像を保存して返信を「公開しました」に書き換える。
// 最後までさかのぼったら backfill_before を "done" にする。
export async function backfillOld(env) {
  const before = await getMeta(env, "backfill_before");
  if (!before || before === "done") return;
  if (env.budget && env.budget.left < 2) return; // 次回へ

  const res = await discord(env, "GET", `/channels/${env.CHANNEL_ID}/messages?before=${before}&limit=50`);
  if (!res.ok) throw new Error(`backfill fetch failed: ${res.status} ${await res.text()}`);
  const msgs = (await res.json()).sort((a, b) => cmpId(b.id, a.id)); // 新しい順
  if (msgs.length === 0) {
    await setMeta(env, "backfill_before", "done");
    console.log("backfill finished");
    return;
  }

  let n = 0;
  for (const m of msgs) {
    if (cmpId(m.id, before) >= 0) continue;
    if (isTarget(m)) {
      if (n >= BACKFILL_PER_RUN) return; // 続きは次回
      if (env.budget && env.budget.left < 1) return;
      const r = await registerMessage(env, m, { backfill: true });
      if (r === "failed") return; // 返信に失敗 → 位置を進めずに次回再試行
      if (r === "replied") n++;
    }
    await setMeta(env, "backfill_before", m.id);
  }
}

function isTarget(m) {
  return !m.author?.bot && imageAttachments(m).length > 0;
}

// 戻り値: "skipped"（対象外・登録済み）/ "replied" / "failed"（返信に失敗）
async function registerMessage(env, m, { backfill = false } = {}) {
  if (!isTarget(m)) return "skipped";
  ensureBudget(env, 1); // 返信できないなら登録もしない（last_id を進めずに次回へ）

  const postedAt = Date.parse(m.timestamp);
  const key = randomKey();
  const hash = await sha256(key);

  const r = await env.DB.prepare(
    "INSERT OR IGNORE INTO posts (message_id, posted_at, day, status, key_hash) VALUES (?, ?, ?, 'pending', ?)"
  ).bind(m.id, postedAt, dayOf(postedAt, startHour(env)), hash).run();
  if (!r.meta.changes) return "skipped"; // 登録済み → 二重に返信しない

  const publishAt = Math.ceil((postedAt + graceMs(env)) / 1000);
  const res = await discord(env, "POST", `/channels/${env.CHANNEL_ID}/messages`, {
    content: backfill ? backfillText(key, dayOf(postedAt, startHour(env))) : pendingText(key, publishAt),
    message_reference: { message_id: m.id, fail_if_not_exists: false },
    allowed_mentions: { parse: [], replied_user: false },
    flags: SUPPRESS_NOTIFICATIONS,
  });
  if (res.ok) {
    const reply = await res.json();
    await env.DB.prepare("UPDATE posts SET reply_id = ? WHERE message_id = ?").bind(reply.id, m.id).run();
    return "replied";
  }
  console.error("reply failed", res.status, await res.text());
  if (backfill) {
    // 過去分は急がないので、削除キーを伝えられなかった登録は取り消して次回やり直す
    await env.DB.prepare("DELETE FROM posts WHERE message_id = ?").bind(m.id).run();
    return "failed";
  }
  return "replied";
}

export async function finalizePending(env) {
  const due = await env.DB.prepare(
    "SELECT * FROM posts WHERE status = 'pending' AND posted_at <= ? ORDER BY posted_at"
  ).bind(Date.now() - graceMs(env)).all();

  for (const p of due.results) {
    if (env.budget && env.budget.left < 4) break; // 残りは次回
    const res = await discord(env, "GET", `/channels/${env.CHANNEL_ID}/messages/${p.message_id}`);
    if (res.status === 404) { await discardMisfire(env, p); continue; }
    if (!res.ok) { console.error("check failed", p.message_id, res.status); continue; } // 次回再試行

    const msg = await res.json();
    const atts = imageAttachments(msg);
    if (atts.length === 0) { await discardMisfire(env, p); continue; } // 編集で画像が消された

    // 画像の取得・縮小・サムネイル(3回/枚)と返信の書き換え(2回)に足りなければ次回へ
    if (env.budget && env.budget.left < atts.length * 3 + 2) break;

    // まず全画像を取得する。1枚でも取得に失敗したら pending のまま次回再試行
    const fetched = [];
    let failed = false;
    for (const a of atts) {
      const img = await downloadImage(a, env);
      if (img === null) { failed = true; break; }
      fetched.push(img); // "too_large" は保存しない
    }
    if (failed) { console.error("download failed", p.message_id); continue; }

    const stmts = [];
    let i = 0;
    for (const img of fetched) {
      if (img === "too_large") continue;
      const id = `${p.message_id}-${i++}`;
      await env.IMAGES.put(id, img.body, { metadata: { type: img.type } });
      if (img.thumb) await env.IMAGES.put(thumbKey(id), img.thumb, { metadata: { type: "image/webp" } });
      stmts.push(
        env.DB.prepare(
          "INSERT OR REPLACE INTO images (id, message_id, content_type, width, height) VALUES (?, ?, ?, ?, ?)"
        ).bind(id, p.message_id, img.type, img.w ?? null, img.h ?? null)
      );
    }
    stmts.push(env.DB.prepare("UPDATE posts SET status = 'done' WHERE message_id = ?").bind(p.message_id));
    await env.DB.batch(stmts);

    if (p.reply_id) {
      // 返信を「公開済み」に書き換える（削除キーはDBにないので返信本文から読み取る）
      const key = await getReplyKey(env, p.reply_id);
      if (key) {
        const r = await discord(env, "PATCH", `/channels/${env.CHANNEL_ID}/messages/${p.reply_id}`, { content: doneText(key) });
        if (!r.ok) console.error("edit reply failed", r.status);
      }
    }
  }
}

async function discardMisfire(env, p) {
  await env.DB.prepare("DELETE FROM posts WHERE message_id = ?").bind(p.message_id).run();
  if (p.reply_id) {
    const r = await discord(env, "DELETE", `/channels/${env.CHANNEL_ID}/messages/${p.reply_id}`);
    if (!r.ok && r.status !== 404) console.error("delete reply failed", r.status);
  }
}

async function getReplyKey(env, replyId) {
  const res = await discord(env, "GET", `/channels/${env.CHANNEL_ID}/messages/${replyId}`);
  if (!res.ok) return null;
  const m = await res.json();
  return extractKey(m.content || "");
}

export function extractKey(text) {
  const match = /削除キー: `([a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4})`/.exec(text);
  return match ? match[1] : null;
}

export function pendingText(key, publishAtSec) {
  return `🟡 受け付けました。<t:${publishAtSec}:R>に公開されます（それまでに元の投稿を消すと取り消せます）。\n削除キー: \`${key}\``;
}
export function backfillText(key, day) {
  return `⏳ 過去の投稿（${day} の分）として登録しました。まもなく公開されます。
削除キー: \`${key}\``;
}
export function doneText(key) {
  return `🟢 公開しました。\n削除キー: \`${key}\``;
}

// ---------- 画像 ----------

// 元画像を取得し（JPEG は EXIF を除去）、Cloudflare Images のバインディング（env.RESIZE）で
// 長辺 1600px の WebP に縮小する。縮小できなければ元画像のまま保存する。
// Discord のメディアプロキシ（media.discordapp.net）は Workers からのアクセスを 403 で拒否するため使わない。
// 戻り値: {body,type,w,h} / "too_large"（KVに入らない）/ null（取得失敗。再試行する）
export async function downloadImage(a, env = {}) {
  let body, type;
  try {
    spend(env);
    const res = await fetch(a.url, { headers: { "User-Agent": USER_AGENT } });
    type = (res.headers.get("content-type") || "").split(";")[0].trim();
    if (!res.ok || !type.startsWith("image/")) {
      console.warn(`image fetch failed (original): ${res.status} ${type} ${await describeFailure(a.url, res)}`);
      return null;
    }
    body = new Uint8Array(await res.arrayBuffer());
  } catch (e) {
    console.error("download error", e.message);
    return null;
  }
  if (type === "image/jpeg" || type === "image/jpg") body = stripExif(body);

  const resized = await resizeImage(body, env, MAX_SIDE, 85);
  // 一覧用のサムネイル。作れなければ一覧でも本体の画像を使う
  const thumb = resized ? await resizeImage(body, env, THUMB_SIDE, 75) : null;
  if (resized) return { ...resized, thumb: thumb?.body ?? null };
  if (body.byteLength > KV_MAX_BYTES) return "too_large";
  return { body, type, w: a.width, h: a.height, thumb: null };
}

const RESIZE_INPUT_MAX = 20 * 1024 * 1024; // Images バインディングの入力の上限
const RESIZABLE = /^image\/(jpeg|jpg|png|webp)$/; // GIF（アニメーション）などはそのまま保存する

// 長辺 maxSide 以下の WebP にする。バインディングがない・失敗した（無料枠の超過を含む）ときは null
export async function resizeImage(body, env, maxSide = MAX_SIDE, quality = 85) {
  if (!env.RESIZE) return null;
  if (body.byteLength > RESIZE_INPUT_MAX) return null;
  try {
    const src = () => new Blob([body]).stream();
    const info = await env.RESIZE.info(src()); // .info() は課金されない
    if (!RESIZABLE.test(info.format || "")) return null;
    const s = Math.min(1, maxSide / Math.max(info.width, info.height));
    const w = Math.max(1, Math.round(info.width * s));
    const h = Math.max(1, Math.round(info.height * s));
    spend(env);
    const result = await env.RESIZE.input(src())
      .transform({ width: w, height: h, fit: "scale-down" })
      .output({ format: "image/webp", quality });
    const out = new Uint8Array(await result.response().arrayBuffer());
    if (!out.byteLength || out.byteLength > KV_MAX_BYTES) return null;
    return { body: out, type: "image/webp", w, h };
  } catch (e) {
    console.warn(`image resize failed: ${e.message}`);
    return null;
  }
}

// 画像取得の失敗をログ用に説明する。署名（ex/is/hm）の値やトークンは出さない
const SIGNED_PARAMS = ["ex", "is", "hm"];
export async function describeFailure(url, res) {
  let where = "";
  try {
    const u = new URL(url);
    const params = [...u.searchParams.keys()].join(",");
    const signed = SIGNED_PARAMS.map((k) => `${k}=${u.searchParams.has(k) ? "yes" : "no"}`).join(" ");
    where = `host=${u.host} params=[${params}] ${signed}`;
  } catch { where = "host=?"; }
  const h = (k) => res.headers.get(k) || "-";
  let text = "";
  try { text = (await res.text()).slice(0, 2000); } catch { /* 本文なし */ }
  text = redactSecrets(text).replace(/\s+/g, " ").trim().slice(0, 200);
  return `${where} server=${h("server")} cf-mitigated=${h("cf-mitigated")} cf-ray=${h("cf-ray")} body="${text}"`;
}

export function redactSecrets(text) {
  return String(text)
    .replace(/([?&](?:ex|is|hm)=)[^&"'\s]+/gi, "$1***")
    .replace(/Bot\s+[A-Za-z0-9._-]{20,}/g, "Bot ***");
}

// JPEGからAPP1セグメント(EXIF/XMP)を取り除く。JPEGでなければそのまま返す。
export function stripExif(buf) {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return b;

  const parts = [b.subarray(0, 2)];
  let i = 2;
  while (i < b.length) {
    if (b[i] !== 0xff) return b; // 想定外の構造 → 触らない
    let m = i + 1;
    while (m < b.length && b[m] === 0xff) m++; // フィルバイト
    if (m >= b.length) return b;
    const marker = b[m];
    const segStart = m - 1;

    // 長さを持たないマーカー
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      parts.push(b.subarray(segStart, m + 1));
      i = m + 1;
      continue;
    }
    if (marker === 0xd9) { parts.push(b.subarray(segStart, m + 1)); i = m + 1; break; }
    if (m + 2 >= b.length) return b;
    const len = (b[m + 1] << 8) | b[m + 2];
    const end = m + 1 + len;
    if (len < 2 || end > b.length) return b;

    if (marker === 0xda) {
      // SOS以降（画像データ）はそのまま残す
      parts.push(b.subarray(segStart));
      i = b.length;
      break;
    }
    if (marker !== 0xe1) parts.push(b.subarray(segStart, end));
    i = end;
  }
  if (i < b.length) parts.push(b.subarray(i));

  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// ---------- HTTP API ----------

async function apiData(env, url) {
  const posts = (await env.DB.prepare(
    "SELECT message_id, posted_at, day, status FROM posts ORDER BY posted_at"
  ).all()).results;
  const images = (await env.DB.prepare("SELECT id, message_id, width, height FROM images ORDER BY id").all()).results;

  const byMsg = new Map();
  for (const img of images) {
    if (!byMsg.has(img.message_id)) byMsg.set(img.message_id, []);
    byMsg.get(img.message_id).push({ src: `${url.origin}/img/${img.id}`, thumb: `${url.origin}/thumb/${img.id}`, w: img.width, h: img.height });
  }

  return json(
    {
      today: dayOf(Date.now(), startHour(env)),
      dayStartHour: startHour(env),
      posts: posts.map((p) => ({
        id: p.message_id,
        day: p.day,
        status: p.status,
        postedAt: p.posted_at,
        images: p.status === "done" ? byMsg.get(p.message_id) || [] : [], // 待機中の画像は出さない
      })),
    },
    200,
    { "Cache-Control": "no-store" }
  );
}

export const thumbKey = (id) => `thumb:${id}`;

// /img/:id は本体、/thumb/:id はサムネイル（なければ本体）を返す
async function serveImage(env, url, thumb = false) {
  const id = url.pathname.slice(thumb ? "/thumb/".length : "/img/".length);
  if (!/^\d+-\d+$/.test(id)) return json({ error: "bad_id" }, 400);
  let { value, metadata } = thumb ? await env.IMAGES.getWithMetadata(thumbKey(id), "arrayBuffer") : { value: null };
  if (!value) ({ value, metadata } = await env.IMAGES.getWithMetadata(id, "arrayBuffer"));
  if (!value) return json({ error: "not_found" }, 404);
  return new Response(value, {
    headers: {
      "Content-Type": metadata?.type || "image/webp",
      "Cache-Control": "public, max-age=86400",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

async function apiDelete(env, request) {
  let key = "";
  try { key = String((await request.json()).key || "").trim().toLowerCase(); } catch {}
  if (!key) return json({ error: "no_key" }, 400);

  const hash = await sha256(key);
  const post = await env.DB.prepare("SELECT message_id FROM posts WHERE key_hash = ?").bind(hash).first();
  if (!post) return json({ error: "invalid_key" }, 404);

  const imgs = (await env.DB.prepare("SELECT id FROM images WHERE message_id = ?").bind(post.message_id).all()).results;
  for (const img of imgs) {
    await env.IMAGES.delete(img.id);
    await env.IMAGES.delete(thumbKey(img.id));
  }
  await env.DB.batch([
    env.DB.prepare("DELETE FROM images WHERE message_id = ?").bind(post.message_id),
    env.DB.prepare("DELETE FROM posts WHERE message_id = ?").bind(post.message_id),
  ]);
  return json({ deleted: post.message_id, images: imgs.length });
}

// ---------- ユーティリティ ----------

function graceMs(env) { return Number(env.GRACE_MINUTES || 5) * 60_000; }
function startHour(env) { return Number(env.DAY_START_HOUR ?? 4); }

export function randomKey() {
  // 31文字から偏りなく選ぶため、248以上の値は捨てる
  const limit = 256 - (256 % KEY_ALPHABET.length);
  let s = "";
  while (s.replace(/-/g, "").length < 12) {
    for (const v of crypto.getRandomValues(new Uint8Array(16))) {
      if (v >= limit) continue;
      const n = s.replace(/-/g, "").length;
      if (n >= 12) break;
      if (n === 4 || n === 8) s += "-";
      s += KEY_ALPHABET[v % KEY_ALPHABET.length];
    }
  }
  return s; // 例: abcd-efgh-jkmn
}

export async function sha256(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function json(obj, status = 200, headers = {}) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...headers },
  });
}

function withCors(res, env) {
  const r = new Response(res.body, res);
  r.headers.set("Access-Control-Allow-Origin", env.ALLOWED_ORIGIN || "*");
  r.headers.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  r.headers.set("Access-Control-Allow-Headers", "Content-Type");
  r.headers.set("Access-Control-Max-Age", "86400");
  if ((env.ALLOWED_ORIGIN || "*") !== "*") r.headers.append("Vary", "Origin");
  return r;
}
