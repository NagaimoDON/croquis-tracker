import { test, describe, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  dayOf, randomKey, sha256, stripExif, extractKey, pendingText, doneText,
  pollNewMessages, finalizePending, runScheduled, handleFetch, downloadImage, backfillOld,
  describeFailure, redactSecrets,
} from "../src/index.js";
import { makeEnv, mockFetch, jsonRes, snowflake, imageMsg, insertPost, sampleJpeg, fakeResize } from "./helpers.js";

let mock;
afterEach(() => mock?.restore());

const JST = (s) => Date.parse(s + "+09:00");
const API = "https://discord.com/api/v10";

// ---------------------------------------------------------------- 日付
describe("日付の境界（4:00 JST 切り替え）", () => {
  test("03:59 JST は前日", () => assert.equal(dayOf(JST("2026-03-10T03:59:59")), "2026-03-09"));
  test("04:00 JST は当日", () => assert.equal(dayOf(JST("2026-03-10T04:00:00")), "2026-03-10"));
  test("翌日 01:00 JST は前日", () => assert.equal(dayOf(JST("2026-03-11T01:00:00")), "2026-03-10"));
  test("年またぎ", () => assert.equal(dayOf(JST("2027-01-01T03:00:00")), "2026-12-31"));
});

// ---------------------------------------------------------------- 削除キー
describe("削除キー", () => {
  test("xxxx-xxxx-xxxx 形式で紛らわしい文字を含まない", () => {
    for (let i = 0; i < 500; i++) {
      const k = randomKey();
      assert.match(k, /^[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/);
      assert.doesNotMatch(k, /[01ilo]/);
    }
  });
  test("毎回異なる", () => {
    const s = new Set(Array.from({ length: 200 }, randomKey));
    assert.equal(s.size, 200);
  });
  test("SHA-256 で照合できる", async () => {
    const k = randomKey();
    const h = await sha256(k);
    assert.match(h, /^[0-9a-f]{64}$/);
    assert.equal(await sha256(k), h);
    assert.notEqual(await sha256(randomKey()), h);
    // 既知の値
    assert.equal(await sha256("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
  test("返信本文から読み取れる", () => {
    assert.equal(extractKey(pendingText("abcd-efgh-jkmn", 1)), "abcd-efgh-jkmn");
    assert.equal(extractKey(doneText("abcd-efgh-jkmn")), "abcd-efgh-jkmn");
    assert.equal(extractKey("関係ない文"), null);
  });
});

// ---------------------------------------------------------------- 取り込み
describe("新着の取り込み", () => {
  test("初回起動では最新IDだけ記録し、過去の投稿は取り込まない", async () => {
    const env = makeEnv();
    const t = Date.now() - 60_000;
    mock = mockFetch((m, url) => {
      if (m === "GET" && url === `${API}/channels/100/messages?limit=1`) return jsonRes([imageMsg(snowflake(t), t)]);
    });
    await pollNewMessages(env);
    const meta = await env.DB.prepare("SELECT v FROM meta WHERE k='last_id'").first();
    assert.equal(meta.v, snowflake(t));
    assert.equal((await env.DB.prepare("SELECT COUNT(*) n FROM posts").first()).n, 0);
    assert.ok(!mock.calls.some((c) => c.method === "POST"), "返信していない");
  });

  test("Bot の投稿と画像のない投稿は無視し、画像投稿だけ登録して返信する", async () => {
    const env = makeEnv();
    const t = Date.now();
    await env.DB.prepare("INSERT INTO meta (k,v) VALUES ('last_id', ?)").bind(snowflake(t - 1000)).run();
    const img = imageMsg(snowflake(t, 3), t);
    const msgs = [
      img,
      { ...imageMsg(snowflake(t, 1), t), author: { id: "9", bot: true } },
      { id: snowflake(t, 2), timestamp: new Date(t).toISOString(), author: { id: "1" }, attachments: [], content: "hi" },
      { ...imageMsg(snowflake(t, 4), t), attachments: [{ id: "x", filename: "a.pdf", content_type: "application/pdf" }] },
    ];
    mock = mockFetch((m, url) => {
      if (m === "GET" && url.includes("/messages?after=")) return jsonRes(msgs);
      if (m === "POST") return jsonRes({ id: "999" });
    });
    await pollNewMessages(env);

    const posts = env.DB.raw.prepare("SELECT * FROM posts").all();
    assert.equal(posts.length, 1);
    assert.equal(posts[0].message_id, img.id);
    assert.equal(posts[0].status, "pending");
    assert.equal(posts[0].reply_id, "999");
    assert.equal(posts[0].day, dayOf(t));

    const posts_ = mock.calls.filter((c) => c.method === "POST");
    assert.equal(posts_.length, 1);
    const body = posts_[0].body;
    assert.deepEqual(body.message_reference.message_id, img.id);
    assert.deepEqual(body.allowed_mentions, { parse: [], replied_user: false });
    assert.equal(body.flags, 4096, "通知なしで送る");
    assert.match(body.content, /<t:\d+:R>/);
    const key = extractKey(body.content);
    assert.ok(key);
    assert.equal(posts[0].key_hash, await sha256(key), "DBにはハッシュだけ");
    assert.ok(!JSON.stringify(posts[0]).includes(key), "キー本体はDBにない");

    const last = await env.DB.prepare("SELECT v FROM meta WHERE k='last_id'").first();
    assert.equal(last.v, snowflake(t, 4), "最大IDまで進む");
  });

  test("同じメッセージを二重に登録・返信しない", async () => {
    const env = makeEnv();
    const t = Date.now();
    await env.DB.prepare("INSERT INTO meta (k,v) VALUES ('last_id', ?)").bind(snowflake(t - 1000)).run();
    const img = imageMsg(snowflake(t), t);
    mock = mockFetch((m, url) => {
      if (m === "GET" && url.includes("/messages?after=")) return jsonRes([img]);
      if (m === "POST") return jsonRes({ id: "999" });
    });
    await pollNewMessages(env);
    // last_id を戻して同じメッセージをもう一度受け取る
    await env.DB.prepare("UPDATE meta SET v=? WHERE k='last_id'").bind(snowflake(t - 1000)).run();
    await pollNewMessages(env);
    assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM posts").get().n, 1);
    assert.equal(mock.calls.filter((c) => c.method === "POST").length, 1);
  });

  test("ID の昇順で処理し、BigInt で比較する", async () => {
    const env = makeEnv();
    const t = Date.now();
    await env.DB.prepare("INSERT INTO meta (k,v) VALUES ('last_id', ?)").bind("999999999999999999").run();
    // 桁数の違うIDが文字列比較だと逆転するケース
    const a = imageMsg("1000000000000000000", t), b = imageMsg("1000000000000000001", t);
    let page = 0;
    mock = mockFetch((m, url) => {
      if (m === "GET" && url.includes("/messages?after=")) return jsonRes(page++ === 0 ? [b, a] : []);
      if (m === "POST") return jsonRes({ id: "r" + mock.calls.length });
    });
    await pollNewMessages(env);
    const replied = mock.calls.filter((c) => c.method === "POST").map((c) => c.body.message_reference.message_id);
    assert.deepEqual(replied, [a.id, b.id]);
    assert.equal((await env.DB.prepare("SELECT v FROM meta WHERE k='last_id'").first()).v, b.id);
  });

  test("1回の起動で最大5ページまで取得する", async () => {
    const env = makeEnv();
    await env.DB.prepare("INSERT INTO meta (k,v) VALUES ('last_id', '1')").run();
    let n = 10n;
    mock = mockFetch((m, url) => {
      if (m === "GET" && url.includes("/messages?after=")) {
        const list = Array.from({ length: 50 }, () => ({ id: String(n++), author: {}, attachments: [] }));
        return jsonRes(list);
      }
    });
    await pollNewMessages(env);
    assert.equal(mock.calls.filter((c) => c.url.includes("after=")).length, 5);
  });

  test("取得に失敗しても確定処理は実行される", async () => {
    const env = makeEnv();
    await env.DB.prepare("INSERT INTO meta (k,v) VALUES ('last_id', '1')").run();
    await insertPost(env, { message_id: "50", posted_at: Date.now() - 6 * 60_000, reply_id: "r50" });
    mock = mockFetch((m, url) => {
      if (url.includes("after=")) return jsonRes({ message: "boom" }, 500);
      if (m === "GET" && url.endsWith("/messages/50")) return jsonRes({ message: "Unknown" }, 404);
      if (m === "DELETE") return new Response(null, { status: 204 });
    });
    await runScheduled(env);
    assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM posts").get().n, 0);
  });
});

describe("サブリクエストの上限", () => {
  test("予算が尽きたら取り込みを止め、続きは次回に処理する", async () => {
    const env = makeEnv();
    const t = Date.now();
    await env.DB.prepare("INSERT INTO meta (k,v) VALUES ('last_id', '1')").run();
    const msgs = [imageMsg("10", t), imageMsg("11", t), imageMsg("12", t)];
    let replyN = 0;
    mock = mockFetch((m, url) => {
      if (m === "GET" && url.includes("after=")) {
        const after = BigInt(new URL(url).searchParams.get("after"));
        return jsonRes(msgs.filter((x) => BigInt(x.id) > after));
      }
      if (m === "POST") return jsonRes({ id: "r" + replyN++ });
    });
    const orig = console.error; console.error = () => {};
    try {
      await runScheduled(env, 3); // 取得1 + 返信2 で尽きる
    } finally { console.error = orig; }
    assert.deepEqual(env.DB.raw.prepare("SELECT message_id FROM posts ORDER BY message_id").all().map((r) => r.message_id), ["10", "11"]);
    assert.equal((await env.DB.prepare("SELECT v FROM meta WHERE k='last_id'").first()).v, "11");
    assert.ok(env.DB.raw.prepare("SELECT reply_id FROM posts").all().every((r) => r.reply_id), "登録したものには返信済み");

    await runScheduled(env, 45);
    assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM posts").get().n, 3);
    assert.equal(mock.calls.filter((c) => c.method === "POST").length, 3, "二重返信なし");
  });

  test("確定処理は予算が足りなければ pending のまま次回に回す", async () => {
    const env = makeEnv();
    await env.DB.prepare("INSERT INTO meta (k,v) VALUES ('last_id', '1')").run();
    await insertPost(env, { message_id: "50", posted_at: Date.now() - 6 * 60_000, reply_id: "r50" });
    mock = mockFetch((m, url) => {
      if (url.includes("after=")) return jsonRes([]);
      if (m === "GET" && url.endsWith("/messages/50")) return jsonRes(imageMsg("50", 0));
    });
    await runScheduled(env, 4); // 取得1 + 確認1 → 残り2 < 画像2 + 返信2
    assert.equal(env.DB.raw.prepare("SELECT status FROM posts").get().status, "pending");
    assert.ok(!mock.calls.some((c) => c.url.includes("discordapp")), "画像は取りに行かない");
  });
});

describe("過去分の取り込み（バックフィル）", () => {
  const DAY = 86400_000;
  // 古い順に並んだチャンネルの履歴（10〜19）。画像投稿・Bot・テキストを混ぜる
  function history(t0) {
    const list = [];
    for (let i = 0; i < 10; i++) {
      const id = String(10 + i), ms = t0 + i * DAY;
      if (i === 3) list.push({ id, timestamp: new Date(ms).toISOString(), author: { id: "9", bot: true }, attachments: imageMsg(id, ms).attachments });
      else if (i === 5) list.push({ id, timestamp: new Date(ms).toISOString(), author: { id: "1" }, attachments: [] });
      else list.push(imageMsg(id, ms));
    }
    return list;
  }
  function channel(list, opts = {}) {
    let replyN = 0;
    return mockFetch((m, url) => {
      if (m === "GET" && url.includes("before=")) {
        const before = BigInt(new URL(url).searchParams.get("before"));
        return jsonRes(list.filter((x) => BigInt(x.id) < before).reverse().slice(0, 50)); // Discordは新しい順
      }
      if (m === "POST") return opts.failPost ? jsonRes({ message: "rate" }, 429) : jsonRes({ id: "r" + replyN++ });
    });
  }

  test("backfill_before がなければ何もしない", async () => {
    const env = makeEnv();
    mock = mockFetch(() => jsonRes([]));
    await backfillOld(env);
    assert.equal(mock.calls.length, 0);
  });

  test("指定IDより前の画像投稿を投稿日の日付で登録し、1回3件ずつさかのぼる", async () => {
    const env = makeEnv();
    const t0 = JST("2026-11-01T02:00:00"); // 4時前 → 前日扱い
    const list = history(t0);
    await env.DB.prepare("INSERT INTO meta (k,v) VALUES ('backfill_before', '19')").run();
    mock = channel(list);

    await backfillOld(env);
    let rows = env.DB.raw.prepare("SELECT message_id, day, status FROM posts ORDER BY message_id").all();
    assert.deepEqual(rows.map((r) => r.message_id), ["16", "17", "18"], "新しい方から3件、19自身は含まない");
    assert.equal(rows.find((r) => r.message_id === "18").day, "2026-11-08");
    assert.ok(rows.every((r) => r.status === "pending"));
    const replies = mock.calls.filter((c) => c.method === "POST");
    assert.equal(replies.length, 3);
    assert.match(replies[0].body.content, /過去の投稿（2026-11-08 の分）/);
    assert.ok(extractKey(replies[0].body.content));
    assert.deepEqual(replies[0].body.allowed_mentions, { parse: [], replied_user: false });
    assert.equal(replies[0].body.flags, 4096, "通知なしで送る");

    // 最後まで繰り返す
    for (let i = 0; i < 6; i++) await backfillOld(env);
    rows = env.DB.raw.prepare("SELECT message_id FROM posts ORDER BY message_id").all().map((r) => r.message_id);
    assert.deepEqual(rows, ["10", "11", "12", "14", "16", "17", "18"], "Botとテキストは除く");
    assert.equal((await env.DB.prepare("SELECT v FROM meta WHERE k='backfill_before'").first()).v, "done");
    assert.equal(mock.calls.filter((c) => c.method === "POST").length, 7, "二重返信なし");
  });

  test("登録済みのメッセージには返信しない", async () => {
    const env = makeEnv();
    const list = history(JST("2026-11-01T12:00:00"));
    await insertPost(env, { message_id: "18", posted_at: 1, status: "done" });
    await env.DB.prepare("INSERT INTO meta (k,v) VALUES ('backfill_before', '19')").run();
    mock = channel(list);
    await backfillOld(env);
    const replied = mock.calls.filter((c) => c.method === "POST").map((c) => c.body.message_reference.message_id);
    assert.deepEqual(replied, ["17", "16", "14"]);
  });

  test("返信に失敗したら登録を取り消し、位置を進めない", async () => {
    const env = makeEnv();
    const list = history(JST("2026-11-01T12:00:00"));
    await env.DB.prepare("INSERT INTO meta (k,v) VALUES ('backfill_before', '19')").run();
    mock = channel(list, { failPost: true });
    const orig = console.error; console.error = () => {};
    try { await backfillOld(env); } finally { console.error = orig; }
    assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM posts").get().n, 0);
    assert.equal((await env.DB.prepare("SELECT v FROM meta WHERE k='backfill_before'").first()).v, "19");
  });

  test("取り込んだ過去分は次の確定処理で公開され、返信が書き換わる", async () => {
    const env = makeEnv();
    const t = JST("2026-11-20T21:00:00");
    const old = imageMsg("40", t);
    await env.DB.prepare("INSERT INTO meta (k,v) VALUES ('last_id', '100')").run();
    await env.DB.prepare("INSERT INTO meta (k,v) VALUES ('backfill_before', '41')").run();
    let replyContent = null;
    mock = mockFetch((m, url, body) => {
      if (url.includes("after=")) return jsonRes([]);
      if (url.includes("before=")) return jsonRes(BigInt(new URL(url).searchParams.get("before")) > 40n ? [old] : []);
      if (m === "POST") { replyContent = body.content; return jsonRes({ id: "r40" }); }
      if (m === "GET" && url.endsWith("/messages/40")) return jsonRes(old);
      if (m === "GET" && url.endsWith("/messages/r40")) return jsonRes({ id: "r40", content: replyContent });
      if (url.startsWith("https://cdn.discordapp.com/")) return new Response(new Uint8Array([1]), { headers: { "Content-Type": "image/webp" } });
      if (m === "PATCH") return jsonRes({ id: "r40" });
    });
    await runScheduled(env); // 登録
    await runScheduled(env); // 公開
    const p = env.DB.raw.prepare("SELECT day, status FROM posts").get();
    assert.deepEqual({ ...p }, { day: "2026-11-20", status: "done" });
    assert.ok(env.IMAGES.map.has("40-0"));
    const patch = mock.calls.find((c) => c.method === "PATCH");
    assert.equal(patch.body.content, doneText(extractKey(replyContent)));
    assert.equal((await env.DB.prepare("SELECT v FROM meta WHERE k='backfill_before'").first()).v, "done");
  });
});

// ---------------------------------------------------------------- 確定処理
describe("猶予後の確定処理", () => {
  const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4]);

  test("猶予前は何もしない", async () => {
    const env = makeEnv();
    await insertPost(env, { message_id: "50", posted_at: Date.now() - 4 * 60_000, reply_id: "r" });
    mock = mockFetch(() => jsonRes({}));
    await finalizePending(env);
    assert.equal(mock.calls.length, 0);
    assert.equal(env.DB.raw.prepare("SELECT status FROM posts").get().status, "pending");
  });

  test("猶予後に 404 なら破棄し、返信も消す", async () => {
    const env = makeEnv();
    await insertPost(env, { message_id: "50", posted_at: Date.now() - 5 * 60_000 - 1, reply_id: "r50" });
    mock = mockFetch((m, url) => {
      if (m === "GET" && url.endsWith("/messages/50")) return jsonRes({ message: "Unknown Message" }, 404);
      if (m === "DELETE" && url.endsWith("/messages/r50")) return new Response(null, { status: 204 });
    });
    await finalizePending(env);
    assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM posts").get().n, 0);
    assert.ok(mock.calls.some((c) => c.method === "DELETE" && c.url.endsWith("/messages/r50")));
    assert.equal(env.IMAGES.map.size, 0);
  });

  test("編集で画像がなくなっていたら誤爆として破棄する", async () => {
    const env = makeEnv();
    await insertPost(env, { message_id: "50", posted_at: Date.now() - 6 * 60_000, reply_id: "r50" });
    mock = mockFetch((m, url) => {
      if (m === "GET" && url.endsWith("/messages/50")) return jsonRes({ ...imageMsg("50", 0), attachments: [] });
      if (m === "DELETE") return new Response(null, { status: 204 });
    });
    await finalizePending(env);
    assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM posts").get().n, 0);
    assert.ok(mock.calls.some((c) => c.method === "DELETE"));
  });

  test("残っていれば画像を保存して完了にし、返信を書き換える", async () => {
    const { full, withoutExif } = sampleJpeg();
    const env = makeEnv({ RESIZE: fakeResize({ width: 3200, height: 2400, out: webp }) });
    await insertPost(env, { message_id: "50", posted_at: Date.now() - 6 * 60_000, reply_id: "r50" });
    mock = mockFetch((m, url) => {
      if (m === "GET" && url.endsWith("/messages/50")) return jsonRes(imageMsg("50", 0));
      if (m === "GET" && url.startsWith("https://cdn.discordapp.com/"))
        return new Response(full, { headers: { "Content-Type": "image/jpeg" } });
      if (m === "GET" && url.endsWith("/messages/r50")) return jsonRes({ id: "r50", content: pendingText("abcd-efgh-jkmn", 1) });
      if (m === "PATCH") return jsonRes({ id: "r50" });
    });
    await finalizePending(env);

    assert.equal(env.DB.raw.prepare("SELECT status FROM posts").get().status, "done");
    const img = env.DB.raw.prepare("SELECT * FROM images").get();
    assert.deepEqual({ ...img }, { id: "50-0", message_id: "50", content_type: "image/webp", width: 1600, height: 1200 });
    assert.deepEqual([...env.IMAGES.map.get("50-0").value], [...webp]);
    assert.ok(env.IMAGES.map.has("thumb:50-0"), "一覧用のサムネイルも保存する");

    // 縮小には EXIF を除いた画像を渡し、長辺 1600px の WebP にする
    const r = env.RESIZE.calls;
    assert.deepEqual([...r.inputs[0]], [...withoutExif]);
    assert.deepEqual(r.transforms[0], { width: 1600, height: 1200, fit: "scale-down" });
    assert.deepEqual(r.transforms[1], { width: 400, height: 300, fit: "scale-down" });
    assert.equal(r.outputs[0].format, "image/webp");
    assert.ok(!mock.calls.some((c) => c.url.startsWith("https://media.discordapp.net/")), "メディアプロキシは使わない");

    const patch = mock.calls.find((c) => c.method === "PATCH");
    assert.ok(patch.url.endsWith("/messages/r50"));
    assert.equal(patch.body.content, doneText("abcd-efgh-jkmn"));
  });

  test("404 以外のエラーなら pending のまま残す", async () => {
    const env = makeEnv();
    await insertPost(env, { message_id: "50", posted_at: Date.now() - 6 * 60_000, reply_id: "r50" });
    for (const status of [500, 429, 403]) {
      mock?.restore();
      mock = mockFetch((m, url) => {
        if (m === "GET" && url.endsWith("/messages/50")) return jsonRes({ message: "err" }, status);
      });
      await finalizePending(env);
      assert.equal(env.DB.raw.prepare("SELECT status FROM posts").get().status, "pending", `status ${status}`);
      assert.ok(!mock.calls.some((c) => c.method === "DELETE"));
    }
  });

  test("画像を保存できなかったら pending のまま残す", async () => {
    const env = makeEnv();
    await insertPost(env, { message_id: "50", posted_at: Date.now() - 6 * 60_000, reply_id: "r50" });
    mock = mockFetch((m, url) => {
      if (m === "GET" && url.endsWith("/messages/50")) return jsonRes(imageMsg("50", 0));
      if (url.includes("discordapp")) return new Response("no", { status: 503 });
    });
    await finalizePending(env);
    assert.equal(env.DB.raw.prepare("SELECT status FROM posts").get().status, "pending");
    assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM images").get().n, 0);
    assert.ok(!mock.calls.some((c) => c.method === "PATCH"));
  });

  test("縮小用のバインディングがなければ、EXIF を除いた元画像を保存する", async () => {
    const { full, withoutExif } = sampleJpeg();
    mock = mockFetch((m, url) => {
      if (url.startsWith("https://cdn.discordapp.com/")) return new Response(full, { headers: { "Content-Type": "image/jpeg" } });
    });
    const img = await downloadImage(imageMsg("50", 0).attachments[0], makeEnv());
    assert.equal(img.type, "image/jpeg");
    assert.deepEqual([...img.body], [...withoutExif]);
    assert.equal(img.w, 3200);
  });

  test("縮小に失敗したら（無料枠の超過など）元画像を保存する", async () => {
    const { full, withoutExif } = sampleJpeg();
    mock = mockFetch(() => new Response(full, { headers: { "Content-Type": "image/jpeg" } }));
    const env = makeEnv({ RESIZE: fakeResize({ fail: "IMAGES_TRANSFORM_ERROR 9422" }) });
    const img = await downloadImage(imageMsg("50", 0).attachments[0], env);
    assert.equal(img.type, "image/jpeg");
    assert.deepEqual([...img.body], [...withoutExif]);
  });

  test("小さい画像は拡大せず、GIF は変換しない", async () => {
    mock = mockFetch(() => new Response(new Uint8Array([1, 2, 3]), { headers: { "Content-Type": "image/png" } }));
    const small = makeEnv({ RESIZE: fakeResize({ width: 800, height: 600, format: "image/png" }) });
    const img = await downloadImage(imageMsg("50", 0).attachments[0], small);
    assert.equal(img.type, "image/webp");
    assert.deepEqual([img.w, img.h], [800, 600]);

    const gif = makeEnv({ RESIZE: fakeResize({ format: "image/gif" }) });
    const g = await downloadImage(imageMsg("50", 0).attachments[0], gif);
    assert.equal(g.type, "image/png");
    assert.equal(gif.RESIZE.calls.inputs.length, 0);
  });

  test("元画像を取得できなければ null（次回に再試行）", async () => {
    mock = mockFetch(() => new Response("<html>x</html>", { status: 403, headers: { "Content-Type": "text/html" } }));
    assert.equal(await downloadImage(imageMsg("50", 0).attachments[0], makeEnv({ RESIZE: fakeResize() })), null);
  });

  test("失敗のログにはホスト・パラメータ名・本文の先頭を出し、署名の値は出さない", async () => {
    const url = "https://media.discordapp.net/attachments/1/2/c.png?ex=AAA111&is=BBB222&hm=CCC333&format=webp&width=10";
    const res = new Response(`<html> <a href="${url}">Just a moment...</a> Bot abcdefghijklmnopqrstuvwxyz.123 ${"x".repeat(500)}</html>`,
      { status: 403, headers: { "Content-Type": "text/html", server: "cloudflare", "cf-mitigated": "challenge" } });
    const s = await describeFailure(url, res);
    assert.match(s, /host=media\.discordapp\.net/);
    assert.match(s, /params=\[ex,is,hm,format,width\]/);
    assert.match(s, /ex=yes is=yes hm=yes/);
    assert.match(s, /cf-mitigated=challenge/);
    assert.match(s, /Just a moment/);
    for (const secret of ["AAA111", "BBB222", "CCC333", "abcdefghijklmnopqrstuvwxyz"]) assert.ok(!s.includes(secret), secret);
    const body = s.slice(s.indexOf('body="') + 6, -1);
    assert.ok(body.length <= 200);
    assert.equal(redactSecrets("?hm=zz&x=1"), "?hm=***&x=1");
  });

  test("KV の上限を超える画像は保存しない", async () => {
    const big = new Uint8Array(25 * 1024 * 1024 + 1);
    mock = mockFetch(() => new Response(big, { headers: { "Content-Type": "image/png" } }));
    const r = await downloadImage(imageMsg("50", 0).attachments[0]);
    assert.equal(r, "too_large");
  });
});

// ---------------------------------------------------------------- EXIF
describe("EXIF の除去", () => {
  test("APP1 がなくなり、ほかのセグメントと画像データはそのまま", () => {
    const { full, withoutExif } = sampleJpeg();
    const out = stripExif(full);
    assert.deepEqual([...out], [...withoutExif]);
    const hasApp1 = out.some((v, i) => v === 0xff && out[i + 1] === 0xe1 && i < out.indexOf(0xda) );
    assert.ok(!hasApp1);
    assert.equal(out[0], 0xff); assert.equal(out[1], 0xd8);
    assert.equal(out.at(-2), 0xff); assert.equal(out.at(-1), 0xd9);
  });
  test("APP1 が複数あってもすべて除く", () => {
    const { full, withoutExif } = sampleJpeg();
    // SOI の直後にもう1つ APP1(XMP) を挿入
    const xmp = [0xff, 0xe1, 0x00, 0x06, 1, 2, 3, 4];
    const two = new Uint8Array([0xff, 0xd8, ...xmp, ...full.slice(2)]);
    assert.deepEqual([...stripExif(two)], [...withoutExif]);
  });
  test("JPEG でなければ変更しない", () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    assert.deepEqual([...stripExif(png)], [...png]);
  });
  test("壊れた JPEG は変更しない", () => {
    const broken = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff]);
    assert.deepEqual([...stripExif(broken)], [...broken]);
  });
});

// ---------------------------------------------------------------- HTTP API
describe("HTTP API", () => {
  const req = (path, init) => new Request("https://w.example" + path, init);

  async function seed(env) {
    await insertPost(env, { message_id: "10", posted_at: 1, day: "2026-12-01", status: "done", key_hash: await sha256("aaaa-bbbb-cccc") });
    await insertPost(env, { message_id: "20", posted_at: 2, day: "2026-12-02", status: "pending", key_hash: await sha256("dddd-eeee-ffff") });
    for (const [id, msg] of [["10-0", "10"], ["10-1", "10"], ["20-0", "20"]]) {
      await env.DB.prepare("INSERT INTO images (id,message_id,content_type,width,height) VALUES (?,?,?,?,?)").bind(id, msg, "image/webp", 100, 80).run();
      await env.IMAGES.put(id, new Uint8Array([1, 2, 3]), { metadata: { type: "image/webp" } });
    }
  }

  test("/api/data は待機中の画像を返さない", async () => {
    const env = makeEnv();
    await seed(env);
    const res = await handleFetch(req("/api/data"), env);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("Cache-Control"), "no-store");
    assert.equal(res.headers.get("Access-Control-Allow-Origin"), "*");
    const d = await res.json();
    assert.equal(d.today, dayOf(Date.now()));
    assert.equal(d.dayStartHour, 4);
    const done = d.posts.find((p) => p.id === "10");
    const pend = d.posts.find((p) => p.id === "20");
    assert.equal(done.images.length, 2);
    assert.deepEqual(done.images[0], { src: "https://w.example/img/10-0", thumb: "https://w.example/thumb/10-0", w: 100, h: 80 });
    assert.equal(pend.status, "pending");
    assert.deepEqual(pend.images, []);
  });

  test("/img/:id は KV から返し、不正な id は拒否する", async () => {
    const env = makeEnv({ ALLOWED_ORIGIN: "https://u.github.io" });
    await seed(env);
    const ok = await handleFetch(req("/img/10-0"), env);
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("Content-Type"), "image/webp");
    assert.equal(ok.headers.get("Cache-Control"), "public, max-age=86400");
    assert.equal(ok.headers.get("Access-Control-Allow-Origin"), "https://u.github.io");
    assert.deepEqual([...new Uint8Array(await ok.arrayBuffer())], [1, 2, 3]);
    assert.equal((await handleFetch(req("/img/99-0"), env)).status, 404);
    assert.equal((await handleFetch(req("/img/..%2Fx"), env)).status, 400);
    assert.equal((await handleFetch(req("/img/abc"), env)).status, 400);
  });

  test("/thumb/:id はサムネイルを返し、なければ本体を返す", async () => {
    const env = makeEnv();
    await seed(env);
    await env.IMAGES.put("thumb:10-0", new Uint8Array([9]), { metadata: { type: "image/webp" } });
    const t = await handleFetch(req("/thumb/10-0"), env);
    assert.equal(t.status, 200);
    assert.deepEqual([...new Uint8Array(await t.arrayBuffer())], [9]);
    const fb = await handleFetch(req("/thumb/10-1"), env);
    assert.equal(fb.status, 200);
    assert.ok((await fb.arrayBuffer()).byteLength > 0, "サムネイルがなければ本体");
    assert.equal((await handleFetch(req("/thumb/99-0"), env)).status, 404);
    assert.equal((await handleFetch(req("/thumb/abc"), env)).status, 400);
  });

  test("/api/delete で D1 と KV の両方から消える", async () => {
    const env = makeEnv();
    await seed(env);
    await env.IMAGES.put("thumb:10-0", new Uint8Array([9]));
    const res = await handleFetch(req("/api/delete", { method: "POST", body: JSON.stringify({ key: " AAAA-bbbb-cccc " }) }), env);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { deleted: "10", images: 2 });
    assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM posts WHERE message_id='10'").get().n, 0);
    assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM images WHERE message_id='10'").get().n, 0);
    assert.ok(!env.IMAGES.map.has("10-0") && !env.IMAGES.map.has("10-1"));
    assert.ok(!env.IMAGES.map.has("thumb:10-0"), "サムネイルも消える");
    assert.ok(env.IMAGES.map.has("20-0"), "ほかの投稿は残る");
  });

  test("/api/delete はキーが違えば 404、空なら 400", async () => {
    const env = makeEnv();
    await seed(env);
    const bad = await handleFetch(req("/api/delete", { method: "POST", body: JSON.stringify({ key: "zzzz-zzzz-zzzz" }) }), env);
    assert.equal(bad.status, 404);
    const empty = await handleFetch(req("/api/delete", { method: "POST", body: "not json" }), env);
    assert.equal(empty.status, 400);
    assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM posts").get().n, 2);
    assert.equal(env.IMAGES.map.size, 3);
  });

  test("OPTIONS にCORSで応答し、未知のパスは 404", async () => {
    const env = makeEnv();
    const pre = await handleFetch(req("/api/delete", { method: "OPTIONS" }), env);
    assert.equal(pre.status, 204);
    assert.match(pre.headers.get("Access-Control-Allow-Methods"), /POST/);
    assert.equal(pre.headers.get("Access-Control-Allow-Headers"), "Content-Type");
    assert.equal((await handleFetch(req("/nope"), env)).status, 404);
  });

  test("例外時はスタックトレースを返さず 500", async () => {
    const env = makeEnv();
    env.DB = { prepare() { throw new Error("secret detail"); } };
    const orig = console.error; console.error = () => {};
    try {
      const res = await handleFetch(req("/api/data"), env);
      assert.equal(res.status, 500);
      assert.deepEqual(await res.json(), { error: "internal_error" });
      assert.equal(res.headers.get("Access-Control-Allow-Origin"), "*");
    } finally { console.error = orig; }
  });
});
