// テスト用の偽物（D1・KV・fetch）
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";

const SCHEMA = readFileSync(new URL("../schema.sql", import.meta.url), "utf8");

// D1 互換の最小実装（prepare/bind/first/all/run と batch）
export function fakeD1() {
  const db = new DatabaseSync(":memory:");
  db.exec(SCHEMA);
  const stmt = (sql, args = []) => ({
    sql,
    args,
    bind: (...a) => stmt(sql, a),
    async first() { return db.prepare(sql).get(...args) ?? null; },
    async all() { return { results: db.prepare(sql).all(...args) }; },
    async run() {
      const r = db.prepare(sql).run(...args);
      return { meta: { changes: Number(r.changes) } };
    },
  });
  return {
    raw: db,
    prepare: (sql) => stmt(sql),
    async batch(list) {
      db.exec("BEGIN");
      try {
        const out = [];
        for (const s of list) out.push(await s.run());
        db.exec("COMMIT");
        return out;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  };
}

export function fakeKV() {
  const map = new Map();
  return {
    map,
    async put(k, v, opts = {}) { map.set(k, { value: v, metadata: opts.metadata ?? null }); },
    async delete(k) { map.delete(k); },
    async getWithMetadata(k) {
      const e = map.get(k);
      if (!e) return { value: null, metadata: null };
      const v = e.value;
      const ab = v instanceof Uint8Array ? v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength) : v;
      return { value: ab, metadata: e.metadata };
    },
  };
}

// Cloudflare Images バインディングの偽物。info は固定の寸法を返し、変換結果は out を返す
export function fakeResize({ width = 3200, height = 2400, format = "image/jpeg", out = new Uint8Array([0x52, 0x49, 0x46, 0x46]), fail = null } = {}) {
  const calls = { info: 0, inputs: [], transforms: [], outputs: [] };
  const read = async (stream) => new Uint8Array(await new Response(stream).arrayBuffer());
  return {
    calls,
    async info(stream) { calls.info++; await read(stream); return { width, height, format, fileSize: 0 }; },
    input(stream) {
      const p = read(stream).then((b) => calls.inputs.push(b));
      const chain = {
        transform(t) { calls.transforms.push(t); return chain; },
        async output(o) {
          await p;
          calls.outputs.push(o);
          if (fail) throw new Error(fail);
          return { response: () => new Response(out, { headers: { "Content-Type": o.format } }) };
        },
      };
      return chain;
    },
  };
}

export function makeEnv(extra = {}) {
  return {
    DB: fakeD1(),
    IMAGES: fakeKV(),
    CHANNEL_ID: "100",
    ALLOWED_ORIGIN: "*",
    GRACE_MINUTES: "5",
    DAY_START_HOUR: "4",
    DISCORD_TOKEN: "test-token",
    ...extra,
  };
}

// fetch を差し替える。handler(method, url, body) が Response を返す。呼び出しは calls に記録。
export function mockFetch(handler) {
  const calls = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const method = init.method || "GET";
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, url: String(url), body, headers: init.headers || {} });
    const r = await handler(method, String(url), body);
    return r ?? new Response("not mocked", { status: 599 });
  };
  return { calls, restore: () => { globalThis.fetch = orig; } };
}

export const jsonRes = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json" } });

// Discord の Snowflake を時刻から作る
export function snowflake(ms, seq = 0) {
  return String(((BigInt(ms) - 1420070400000n) << 22n) + BigInt(seq));
}

export function imageMsg(id, ms, extra = {}) {
  return {
    id,
    timestamp: new Date(ms).toISOString(),
    author: { id: "1", bot: false },
    attachments: [
      {
        id: "a" + id,
        filename: "c.jpg",
        content_type: "image/jpeg",
        width: 3200,
        height: 2400,
        url: `https://cdn.discordapp.com/attachments/100/${id}/c.jpg?ex=1`,
        proxy_url: `https://media.discordapp.net/attachments/100/${id}/c.jpg?ex=1`,
      },
    ],
    ...extra,
  };
}

export async function insertPost(env, p) {
  await env.DB.prepare(
    "INSERT INTO posts (message_id, posted_at, day, status, key_hash, reply_id) VALUES (?, ?, ?, ?, ?, ?)"
  ).bind(p.message_id, p.posted_at, p.day ?? "2026-01-01", p.status ?? "pending", p.key_hash ?? "h", p.reply_id ?? null).run();
}

// 最小のJPEG風バイト列: SOI, APP0, APP1(EXIF), DQT, SOS+データ, EOI
export function sampleJpeg() {
  const seg = (marker, payload) => [0xff, marker, (payload.length + 2) >> 8, (payload.length + 2) & 0xff, ...payload];
  const app0 = seg(0xe0, [0x4a, 0x46, 0x49, 0x46, 0x00, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
  const exif = seg(0xe1, [0x45, 0x78, 0x69, 0x66, 0, 0, ...Array(40).fill(0x47)]); // "Exif\0\0" + GPS風データ
  const dqt = seg(0xdb, Array(65).fill(1));
  const sos = seg(0xda, [1, 1, 0, 0, 0x3f, 0]);
  const data = [0x12, 0x34, 0xff, 0x00, 0x56, 0xff, 0xd0, 0x78]; // スタッフィング・RSTを含む
  return {
    full: new Uint8Array([0xff, 0xd8, ...app0, ...exif, ...dqt, ...sos, ...data, 0xff, 0xd9]),
    withoutExif: new Uint8Array([0xff, 0xd8, ...app0, ...dqt, ...sos, ...data, 0xff, 0xd9]),
  };
}
