// Bio-Feedback Game Bridge — 中继服务器 v4
// 一个端口同时提供：
//   1) HTTP 静态文件（前端用 ES module + Web Worker，必须走 http://，不能双击 file:// 打开）
//   2) WebSocket 中继（RFC 6455，Godot / Unity / Python / C++ 都能直连）
//
// 角色（连接时用 ?role= 指定）：
//   sensor  — 浏览器感知端，发 bio.frame；消息转发给所有非 sensor 客户端
//   其他    — 游戏 / 仪表盘；发 {"type":"cmd",...} 会转给 sensor，其余消息按 v3 行为广播给其他所有人
//
// 用法：node server.js [--port 3000] [--host 127.0.0.1] [--record]

const http = require("http");
const fs = require("fs");
const path = require("path");
const { WebSocketServer, WebSocket } = require("ws");

const args = process.argv.slice(2);
const arg = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : def;
};
const PORT = Number(arg("port", process.env.PORT || 3000));
// 默认只监听本机：数据来自人脸，不该默认暴露到局域网。需要跨机器时显式 --host 0.0.0.0
const HOST = arg("host", process.env.HOST || "127.0.0.1");
const RECORD = args.includes("--record");
const ROOT = path.resolve(__dirname, "..");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".css": "text/css",
  ".png": "image/png",
  ".onnx": "application/octet-stream",
  ".md": "text/markdown; charset=utf-8",
};
// 只开放前端需要的目录，服务器代码、录制数据等不对外
const PUBLIC = [/^\/index\.html$/, /^\/demo\.png$/, /^\/src\/[\w.-]+\.js$/, /^\/models\/[\w.-]+\.onnx$/];

function serveStatic(req, res) {
  let urlPath;
  try {
    urlPath = decodeURIComponent(new URL(req.url, "http://x").pathname);
  } catch {
    res.writeHead(400).end();
    return;
  }
  if (urlPath === "/") urlPath = "/index.html";
  if (!PUBLIC.some((re) => re.test(urlPath))) {
    res.writeHead(404, { "Content-Type": "text/plain" }).end("not found");
    return;
  }
  const file = path.join(ROOT, urlPath);
  if (!file.startsWith(ROOT + path.sep)) {
    res.writeHead(403).end();
    return;
  }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404, { "Content-Type": "text/plain" }).end("not found");
      return;
    }
    res.writeHead(200, {
      "Content-Type": MIME[path.extname(file)] || "application/octet-stream",
      "Content-Length": st.size,
      "Cache-Control": "no-cache",
    });
    fs.createReadStream(file).pipe(res);
  });
}

const server = http.createServer(serveStatic);
const wss = new WebSocketServer({ server, maxPayload: 1 << 20 });

let recorder = null;
if (RECORD) {
  const dir = path.join(ROOT, "recordings");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `session-${new Date().toISOString().replace(/[:.]/g, "-")}.jsonl`);
  recorder = fs.createWriteStream(file, { flags: "a" });
  console.log(`[record] 写入 ${file}`);
}

const stats = { frames: 0, last: Date.now() };

wss.on("connection", (ws, req) => {
  const role = new URL(req.url, "http://x").searchParams.get("role") || "client";
  ws.role = role;
  ws.isAlive = true;
  ws.on("pong", () => (ws.isAlive = true));
  console.log(`[+] ${role} 接入 (${req.socket.remoteAddress})，当前 ${wss.clients.size} 个连接`);

  ws.on("message", (data, isBinary) => {
    const msg = isBinary ? data : data.toString();
    let targets;
    if (role === "sensor") {
      stats.frames++;
      if (recorder) recorder.write(msg + "\n");
      targets = (c) => c.role !== "sensor";
    } else {
      let parsed = null;
      try {
        parsed = JSON.parse(msg);
      } catch { /* 非 JSON 也照样转发 */ }
      targets = parsed && parsed.type === "cmd" ? (c) => c.role === "sensor" : (c) => c !== ws;
    }
    for (const c of wss.clients) {
      // 背压：慢客户端积压超过 1MB 就丢帧，不拖累其他人
      if (c !== ws && c.readyState === WebSocket.OPEN && targets(c) && c.bufferedAmount < 1 << 20) {
        c.send(msg, { binary: isBinary });
      }
    }
  });

  ws.on("close", () => console.log(`[-] ${role} 断开，剩余 ${wss.clients.size} 个连接`));
  ws.on("error", (e) => console.warn(`[!] ${role}: ${e.message}`));
});

// 心跳：10 秒没回 pong 的连接直接断掉，避免僵尸连接
const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) {
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    ws.ping();
  }
  const now = Date.now();
  if (stats.frames) {
    console.log(`[stat] sensor ${(stats.frames / ((now - stats.last) / 1000)).toFixed(1)} msg/s`);
  }
  stats.frames = 0;
  stats.last = now;
}, 10000);

wss.on("close", () => clearInterval(heartbeat));

function shutdown() {
  clearInterval(heartbeat);
  if (recorder) recorder.end();
  wss.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 500).unref();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

server.listen(PORT, HOST, () => {
  console.log(`>>> Bio-Feedback Game Bridge v4`);
  console.log(`    前端:   http://${HOST === "0.0.0.0" ? "localhost" : HOST}:${PORT}/`);
  console.log(`    游戏端: ws://${HOST === "0.0.0.0" ? "localhost" : HOST}:${PORT}/?role=game`);
});

module.exports = { server, wss };
