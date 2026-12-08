import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { snowflakeAt, renderTemplate, readVars, parseWorkerUrl, extractJson, validate, withoutImagesBinding } from "../tools/deploy-lib.mjs";

const ok = { CHANNEL_ID: "1548342236750549033", ALLOWED_ORIGIN: "https://someone.github.io", GRACE_MINUTES: "5", DAY_START_HOUR: "4" };

test("時刻から Snowflake を作れる（既知のIDと一致）", () => {
  // 1578417507780272179 は 2026-12-04T14:27:39.434Z の投稿
  const ms = Date.parse("2026-12-04T14:27:39.434Z");
  assert.equal(BigInt(snowflakeAt(ms)) >> 22n, 1578417507780272179n >> 22n);
  assert.ok(BigInt(snowflakeAt(ms + 1)) > BigInt(snowflakeAt(ms)));
});

test("テンプレートを埋めると、読み直して同じ値になる", () => {
  const tpl = readFileSync(new URL("../wrangler.template.toml", import.meta.url), "utf8");
  const toml = renderTemplate(tpl, { ...ok, D1_ID: "20972485-11eb-4862-a210-f332422b9eb8", KV_ID: "8e4b32e7469e4a7f96c96caf3f4463c8" });
  assert.doesNotMatch(toml, /\{\{/);
  assert.match(toml, /database_id = "20972485-11eb-4862-a210-f332422b9eb8"/);
  assert.deepEqual(readVars(toml), ok);
});

test("値がない・不正な文字があるとテンプレートはエラー", () => {
  assert.throws(() => renderTemplate('a = "{{X}}"', {}), /X/);
  assert.throws(() => renderTemplate('a = "{{X}}"', { X: 'a"b' }), /使えない/);
});

test("設定値の検証", () => {
  assert.deepEqual(validate(ok), []);
  assert.deepEqual(validate({ ...ok, ALLOWED_ORIGIN: "*" }), []);
  assert.equal(validate({ ...ok, CHANNEL_ID: "" }).length, 1);
  assert.equal(validate({ ...ok, CHANNEL_ID: "abc" }).length, 1);
  assert.equal(validate({ ...ok, ALLOWED_ORIGIN: "https://x.github.io/repo/" }).length, 1, "パス付きは不可");
  assert.equal(validate({ ...ok, DAY_START_HOUR: "24" }).length, 1);
});

test("deploy の出力から URL、list の出力から JSON を取り出す", () => {
  const out = "\x1b[32mUploaded croquis-tracker\x1b[0m\n  https://croquis-tracker.my-sub.workers.dev\n  schedule: * * * * *";
  assert.equal(parseWorkerUrl(out), "https://croquis-tracker.my-sub.workers.dev");
  assert.equal(parseWorkerUrl("nothing"), null);
  assert.deepEqual(extractJson(' ⛅️ wrangler\n[{"name":"croquis","uuid":"u"}]\n'), [{ name: "croquis", uuid: "u" }]);
});

test("withoutImagesBinding は [images] の節だけを取り除く", () => {
  const t = readFileSync(new URL("../wrangler.template.toml", import.meta.url), "utf8");
  const out = withoutImagesBinding(t);
  assert.ok(!out.includes("[images]") && !out.includes('binding = "RESIZE"'));
  assert.ok(out.includes("[[kv_namespaces]]") && out.includes("# DISCORD_TOKEN"));
  assert.equal(out.split("\n").length, t.split("\n").length - 4);
});
