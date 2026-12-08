// Botを一度だけDiscord Gatewayに接続して切断するスクリプト。
// 一度も接続したことのないBotはメッセージ送信を拒否されることがあるため、初回セットアップ時に1回だけ実行する。
// 使い方（Node.js 22以上）: DISCORD_TOKEN=xxxxx node tools/connect-once.mjs
//   PowerShellの場合: $env:DISCORD_TOKEN="xxxxx"; node tools/connect-once.mjs

const token = process.env.DISCORD_TOKEN;
if (!token) {
  console.error("DISCORD_TOKEN が設定されていません");
  process.exit(1);
}

const ws = new WebSocket("wss://gateway.discord.gg/?v=10&encoding=json");
const timer = setTimeout(() => { console.error("タイムアウトしました"); process.exit(1); }, 20000);

ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.op === 10) {
    ws.send(JSON.stringify({
      op: 2,
      d: { token, intents: 0, properties: { os: "linux", browser: "croquis", device: "croquis" } },
    }));
  } else if (msg.op === 0 && msg.t === "READY") {
    console.log(`接続成功: ${msg.d.user.username}`);
    clearTimeout(timer);
    ws.close();
    process.exit(0);
  } else if (msg.op === 9) {
    console.error("認証に失敗しました（トークンを確認してください）");
    process.exit(1);
  }
};
ws.onclose = (ev) => {
  if (ev.code === 4004) { console.error("トークンが無効です"); process.exit(1); }
};
