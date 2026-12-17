// 下载情绪模型到 models/，并校验 SHA-256。
// 模型来自 HSEmotion / EmotiEffLib（Andrey Savchenko, Apache-2.0），固定到某个 commit。
import { createHash } from "node:crypto";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const COMMIT = "8de2d590c5d6174cd6c381848db64da54daff46f";
const MODELS = [
  {
    file: "enet_b0_8_va_mtl.onnx",
    url: `https://github.com/HSE-asavchenko/face-emotion-recognition/raw/${COMMIT}/models/affectnet_emotions/onnx/enet_b0_8_va_mtl.onnx`,
    sha256: "c43e056ad388d4a8dc911832b8291435b2af537f967e5870ebd731574ec7e812",
  },
];

const sha = (buf) => createHash("sha256").update(buf).digest("hex");

await mkdir(join(ROOT, "models"), { recursive: true });
for (const m of MODELS) {
  const dest = join(ROOT, "models", m.file);
  if (existsSync(dest) && sha(await readFile(dest)) === m.sha256) {
    console.log(`✓ ${m.file} 已存在且校验通过`);
    continue;
  }
  console.log(`↓ ${m.file} …`);
  const res = await fetch(m.url);
  if (!res.ok) throw new Error(`下载失败 HTTP ${res.status}: ${m.url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const got = sha(buf);
  if (got !== m.sha256) throw new Error(`${m.file} 校验失败：期望 ${m.sha256}，实际 ${got}`);
  await writeFile(dest, buf);
  console.log(`✓ ${m.file} (${(buf.length / 1e6).toFixed(1)} MB)`);
}
