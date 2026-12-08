// docs/index.html を偽データで表示してスクリーンショットを撮る（Playwright）
// 使い方: npm run shots   → ../screenshots/*.png に保存
import { chromium } from "playwright";
import { mkdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const outDir = root + "screenshots/";
mkdirSync(outDir, { recursive: true });
// API の URL だけテスト用に差し替えたHTMLを、偽のオリジンから配信する
const html = readFileSync(root + "docs/index.html", "utf8").replace(/const API = ".*?";/, 'const API = "https://api.example";');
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
        images: Array.from({ length: n }, (_, k) => ({ src: `https://api.example/img/${id}-${k}`, w: 1200, h: 1600 })),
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
  await page.route("**/api/data", (r) =>
    c.fail ? r.abort("connectionrefused") : r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(fakeData()) }));
  await page.route("**/img/*", (r) => r.fulfill({ status: 200, contentType: "image/svg+xml", body: svg(r.request().url().split("/").pop()) }));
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
  await page.screenshot({ path: `${outDir}${c.name}.png`, fullPage: true });
  // 削除フォームを開いた状態も撮る（デスクトップのみ）
  if (c.name === "desktop") {
    await page.click("details summary");
    await page.screenshot({ path: `${outDir}desktop-delete-open.png`, fullPage: true });
  }
  results.push({ case: c.name, ...info, consoleErrors: errors.filter((e) => !(c.fail && /Failed to load resource|ERR_CONNECTION_REFUSED/.test(e))) });
  await ctx.close();
}
await browser.close();
console.log(JSON.stringify(results, null, 2));
const bad = results.filter((r) => r.docOverflow > 0 || r.consoleErrors.length || !r.heatAtRight);
process.exit(bad.length ? 1 : 0);
