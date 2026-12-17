// 中继服务器的端到端测试：起一个真实进程，用 ws 客户端连上去。
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const require = createRequire(join(dirname(fileURLToPath(import.meta.url)), "../emotion-server/package.json"));
const WebSocket = require("ws");
const SERVER = join(dirname(fileURLToPath(import.meta.url)), "../emotion-server/server.js");
const PORT = 31000 + Math.floor(Math.random() * 2000);

let proc;
test.before(async () => {
  proc = spawn(process.execPath, [SERVER, "--port", String(PORT)], { stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((resolve, reject) => {
    proc.stdout.on("data", (d) => d.toString().includes("前端") && resolve());
    proc.on("exit", (c) => reject(new Error(`server exited ${c}`)));
  });
});
test.after(() => proc.kill("SIGTERM"));

const open = (role) =>
  new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/?role=${role}`);
    ws.once("open", () => resolve(ws));
    ws.once("error", reject);
  });
const nextMsg = (ws, ms = 1000) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms);
    ws.once("message", (d) => {
      clearTimeout(timer);
      resolve(JSON.parse(d.toString()));
    });
  });

test("sensor → game 转发；game 的 cmd → sensor；sensor 之间互不转发", async () => {
  const sensor = await open("sensor");
  const sensor2 = await open("sensor");
  const game = await open("game");

  const frame = { type: "bio.frame", v: 2, t: 1, emotion: { dominant: "happiness" } };
  const got = nextMsg(game);
  sensor.send(JSON.stringify(frame));
  assert.deepEqual(await got, frame);
  await assert.rejects(nextMsg(sensor2, 200), /timeout/);

  const cmd = { type: "cmd", cmd: "calibrate" };
  const got2 = nextMsg(sensor);
  game.send(JSON.stringify(cmd));
  assert.deepEqual(await got2, cmd);

  for (const ws of [sensor, sensor2, game]) ws.close();
});

test("没带 role 的旧客户端：保持 v3 的广播行为", async () => {
  const a = await open("client"), b = await open("client");
  const got = nextMsg(b);
  a.send(JSON.stringify({ joy_value: 0.5 }));
  assert.deepEqual(await got, { joy_value: 0.5 });
  a.close(); b.close();
});

test("静态文件：只开放前端需要的文件", async () => {
  const base = `http://127.0.0.1:${PORT}`;
  const ok = await fetch(`${base}/`);
  assert.equal(ok.status, 200);
  assert.match(await ok.text(), /src\/main\.js/);
  const js = await fetch(`${base}/src/main.js`);
  assert.equal(js.status, 200);
  assert.match(js.headers.get("content-type"), /javascript/);
  for (const p of ["/emotion-server/server.js", "/../../etc/passwd", "/%2e%2e/%2e%2e/etc/passwd", "/README.md"]) {
    assert.equal((await fetch(base + p)).status, 404, p);
  }
});
