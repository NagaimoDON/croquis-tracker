// docs/index.html を偽データで表示してスクリーンショットを撮る（Playwright）
// 使い方: npm run shots   → ../screenshots/*.png に保存
import { chromium } from "playwright";
import { mkdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const outDir = root + "screenshots/";
mkdirSync(outDir, { recursive: true });
// API の URL だけテスト用に差し替えたHTMLを、偽のオリジンから配信する
const html = readFileSync(root + "docs/index.html", "utf8");
// config.js はテスト用の API を指すものに差し替える
const fakeConfig = 'window.CROQUIS_API = "https://api.example";';
const page_url = "https://site.example/";

const dayOf = (ms) => new Date(ms + 5 * 3600_000).toISOString().slice(0, 10);
const today = dayOf(Date.now());
const addDays = (s, n) => { const d = new Date(s + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

// 偽データ: 過去1年にまばらな記録、直近は連続、今日は待機中
function fakeData() {
  const posts = [];
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  let id = 1;
  for (let i = 400; i >= 1; i--) {
    const d = addDays(today, -i);
    if (i <= 9 || rnd() < 0.45) {
      const n = 1 + Math.floor(rnd() * 3);
      posts.push({
        id: String(id), day: d, status: "done", postedAt: Date.parse(d + "T12:00:00Z"),
        images: Array.from({ length: n }, (_, k) => ({ src: `https://api.example/img/${id}-${k}`, thumb: `https://api.example/thumb/${id}-${k}`, w: 1200, h: 1600 })),
      });
      id++;
    }
  }
  posts.push({ id: String(id), day: today, status: "pending", postedAt: Date.now(), images: [] });
  return { today, dayStartHour: 4, posts };
}

function svg(label) {
  const hue = [...label].reduce((a, c) => a + c.charCodeAt(0), 0) % 360;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="400"><rect width="100%" height="100%" fill="hsl(${hue} 30% 85%)"/><path d="M80 320 Q150 60 220 320" stroke="#333" stroke-width="4" fill="none"/><circle cx="150" cy="110" r="36" stroke="#333" stroke-width="4" fill="none"/><text x="12" y="388" font-size="16" fill="#555">${label}</text></svg>`;
}

const browser = await chromium.launch();
const results = [];
const cases = [
  { name: "desktop", width: 1100, height: 900, scheme: "light" },
  { name: "mobile", width: 390, height: 844, scheme: "light" },
  { name: "desktop-dark", width: 1100, height: 900, scheme: "dark" },
  { name: "mobile-dark", width: 390, height: 844, scheme: "dark" },
  { name: "mobile-error", width: 390, height: 844, scheme: "light", fail: true },
];
for (const c of cases) {
  const ctx = await browser.newContext({ viewport: { width: c.width, height: c.height }, colorScheme: c.scheme, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errors = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route(page_url, (r) => r.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html }));
  await page.route("**/config.js", (r) => r.fulfill({ contentType: "text/javascript", body: fakeConfig }));
  await page.route("**/api/data", (r) =>
    c.fail ? r.abort("connectionrefused") : r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(fakeData()) }));
  const imgRequests = { img: 0, thumb: 0 };
  await page.route("**/img/*", (r) => { imgRequests.img++; return r.fulfill({ status: 200, contentType: "image/svg+xml", body: svg(r.request().url().split("/").pop()) }); });
  await page.route("**/thumb/*", (r) => { imgRequests.thumb++; return r.fulfill({ status: 200, contentType: "image/svg+xml", body: svg("t" + r.request().url().split("/").pop()) }); });
  await page.goto(page_url);
  await page.waitForFunction(() => document.getElementById("updated").textContent !== "読み込み中…");
  await page.waitForTimeout(300);
  const info = await page.evaluate(() => {
    const sc = document.getElementById("heatScroll");
    return {
      docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      heatAtRight: Math.abs(sc.scrollLeft + sc.clientWidth - sc.scrollWidth) <= 1,
      cells: document.querySelectorAll(".cell:not(.future)").length,
      futureCells: document.querySelectorAll(".cell.future").length,
      streak: document.getElementById("streak").textContent,
      total: document.getElementById("total").textContent,
      today: document.getElementById("todayStatus").textContent,
      dayTitle: document.getElementById("dayTitle").textContent,
      gallery: document.querySelectorAll(".gallery img").length,
      banner: !document.getElementById("banner").hidden,
    };
  });
  // ページ下部の一覧：最初は30枚だけ。読み込み時点では画面外のサムネイルは読まない（lazy）
  info.history = await page.evaluate(() => ({
    hidden: document.getElementById("history").hidden,
    count: document.getElementById("historyCount").textContent,
    shown: document.querySelectorAll("#historyGrid a").length,
    moreShown: !document.getElementById("historyMore").hidden,
  }));
  info.history.thumbRequestsBeforeScroll = imgRequests.thumb;
  await page.screenshot({ path: `${outDir}${c.name}.png`, fullPage: true });
  if (!c.fail) {
    await page.locator("#historyMore").scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    info.history.thumbRequestsAfterScroll = imgRequests.thumb;
    await page.click("#historyMore");
    info.history.shownAfterMore = await page.locator("#historyGrid a").count();
    // 一覧の画像をクリックするとプレビューが開き、その画像の日付が出る
    await page.locator("#historyGrid a").nth(22).click();
    await page.waitForTimeout(150);
    info.history.viewerCap = await page.evaluate(() => document.getElementById("viewer").open && document.getElementById("viewerCap").textContent);
    await page.keyboard.press("Escape");
    // 60秒ごとの再取得と同じ処理で一覧を作り直さないこと（同じデータなら DOM を保つ）
    info.history.keptAfterReload = await page.evaluate(async () => { const first = document.querySelector("#historyGrid a"); await load(); return document.querySelector("#historyGrid a") === first && document.querySelectorAll("#historyGrid a").length; });
    await page.evaluate(() => window.scrollTo(0, 0));
  }
  // トップページに削除ページへのリンクや削除フォームがないこと
  info.deleteLinkOnTop = await page.evaluate(() => !!document.querySelector('a[href*="delete"], form'));
  // 画像をクリックするとページ内でプレビューが開き、矢印キーで切り替わり、Esc で閉じること
  if (!c.fail) {
    // 画像が2枚以上ある日を選ぶ
    const doneCount = await page.locator(".cell.done").count();
    for (let i = doneCount - 1; i >= 0; i--) { // クリックで描き直されるので、毎回探し直す
      await page.locator(".cell.done").nth(i).click();
      if ((await page.$$(".gallery a")).length >= 2) break;
    }
    const urlBefore = page.url();
    await page.click(".gallery a");
    await page.waitForTimeout(200);
    const v = await page.evaluate(() => ({
      open: document.getElementById("viewer").open,
      src: document.getElementById("viewerImg").src.split("/").pop(),
      cap: document.getElementById("viewerCap").textContent,
      nextShown: !document.getElementById("viewerNext").hidden,
    }));
    await page.screenshot({ path: `${outDir}${c.name}-viewer.png` });
    await page.keyboard.press("ArrowRight");
    const srcAfterRight = await page.evaluate(() => document.getElementById("viewerImg").src.split("/").pop());
    await page.keyboard.press("Escape");
    await page.waitForTimeout(100);
    info.viewer = {
      ...v, srcAfterRight, stayedOnPage: page.url() === urlBefore,
      closedByEsc: await page.evaluate(() => !document.getElementById("viewer").open && !document.documentElement.classList.contains("viewer-open")),
    };
    // 背景クリックでも閉じる
    await page.click(".gallery a");
    await page.mouse.click(5, c.height / 2);
    info.viewer.closedByBackdrop = await page.evaluate(() => !document.getElementById("viewer").open);
  }
  results.push({ case: c.name, ...info, consoleErrors: errors.filter((e) => !(c.fail && /Failed to load resource|ERR_CONNECTION_REFUSED/.test(e))) });
  await ctx.close();
}
// 削除ページ（docs/delete/index.html）
const delHtml = readFileSync(root + "docs/delete/index.html", "utf8");
const delResults = [];
for (const c of [
  { name: "delete-desktop", width: 1100, height: 700, scheme: "light", key: "abcd-efgh-jkmn", status: 200 },
  { name: "delete-mobile", width: 390, height: 700, scheme: "light", key: "zzzz-zzzz-zzzz", status: 404 },
  { name: "delete-mobile-dark", width: 390, height: 700, scheme: "dark", key: "abc", status: 0 },
]) {
  const ctx = await browser.newContext({ viewport: { width: c.width, height: c.height }, colorScheme: c.scheme, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errors = [];
  page.on("console", (m) => { if (m.type() === "error" && !/status of 404/.test(m.text())) errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", (d) => d.accept());
  let sent = null;
  await page.route("https://site.example/delete/", (r) => r.fulfill({ contentType: "text/html; charset=utf-8", body: delHtml }));
  await page.route("**/config.js", (r) => r.fulfill({ contentType: "text/javascript", body: fakeConfig }));
  await page.route("**/api/delete", (r) => {
    sent = JSON.parse(r.request().postData());
    return r.fulfill({ status: c.status, contentType: "application/json", body: c.status === 200 ? '{"deleted":"1","images":2}' : '{"error":"invalid_key"}' });
  });
  await page.goto("https://site.example/delete/");
  await page.fill("#delKey", c.key);
  await page.click("#delBtn");
  await page.waitForFunction(() => { const t = document.getElementById("delMsg").textContent; return t && t !== "削除中…"; });
  delResults.push({
    case: c.name,
    msg: await page.textContent("#delMsg"),
    sent,
    docOverflow: await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
    noindex: await page.evaluate(() => document.querySelector('meta[name="robots"]')?.content),
    consoleErrors: errors,
  });
  await page.screenshot({ path: `${outDir}${c.name}.png`, fullPage: true });
  await ctx.close();
}
await browser.close();
console.log(JSON.stringify([...results, ...delResults], null, 2));
const bad = [
  ...results.filter((r) => r.docOverflow > 0 || r.consoleErrors.length || !r.heatAtRight || r.deleteLinkOnTop),
  ...delResults.filter((r) => r.docOverflow > 0 || r.consoleErrors.length),
];
process.exit(bad.length ? 1 : 0);
