// Web Worker：在主线程之外跑情绪模型，游戏/渲染循环不会被推理阻塞。
// 模型：HSEmotion enet_b0_8_va_mtl（Savchenko, EmotiEffLib, Apache-2.0）
// 输入 1x3x224x224 RGB，ImageNet 归一化；输出 10 维 = 8 类 logits + valence + arousal。

export const LABELS = ["anger", "contempt", "disgust", "fear", "happiness", "neutral", "sadness", "surprise"];
const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

let ort = null;
let session = null;
let size = 224;
let canvas = null;
let ctx = null;

/** RGBA 像素 → NCHW float32（与 EmotiEffLib 的 preprocess 一致：/255 后按通道归一化） */
export function toTensorData(rgba, w, h) {
  const n = w * h;
  const out = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) {
    const j = i * 4;
    out[i] = (rgba[j] / 255 - MEAN[0]) / STD[0];
    out[n + i] = (rgba[j + 1] / 255 - MEAN[1]) / STD[1];
    out[2 * n + i] = (rgba[j + 2] / 255 - MEAN[2]) / STD[2];
  }
  return out;
}

/** 模型 10 维输出 → 概率 + valence/arousal */
export function decodeOutput(raw) {
  const logits = Array.from(raw.slice(0, 8));
  const m = Math.max(...logits);
  const e = logits.map((x) => Math.exp(x - m));
  const s = e.reduce((a, b) => a + b, 0);
  const probs = {};
  LABELS.forEach((k, i) => (probs[k] = e[i] / s));
  const clamp = (x) => Math.max(-1, Math.min(1, x));
  return { probs, valence: clamp(raw[8]), arousal: clamp(raw[9]) };
}

async function loadModel(urls) {
  let lastErr;
  for (const url of urls) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
      return { buf: await res.arrayBuffer(), url };
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}

async function init(msg) {
  ort = await import(msg.ortUrl);
  ort.env.wasm.wasmPaths = msg.wasmDir;
  size = msg.size || 224;
  const { buf, url } = await loadModel(msg.modelUrls);

  let backend = null;
  const eps = typeof navigator !== "undefined" && navigator.gpu ? ["webgpu", "wasm"] : ["wasm"];
  for (const ep of eps) {
    try {
      session = await ort.InferenceSession.create(buf, { executionProviders: [ep], graphOptimizationLevel: "all" });
      backend = ep;
      break;
    } catch (e) {
      console.warn(`[emotion-worker] ${ep} 不可用:`, e?.message || e);
    }
  }
  if (!session) throw new Error("没有可用的推理后端");

  canvas = new OffscreenCanvas(size, size);
  ctx = canvas.getContext("2d", { willReadFrequently: true });

  // 预热一次，避免第一帧卡顿（WebGPU 首次编译着色器较慢）
  await run(new Float32Array(3 * size * size));
  postMessage({ type: "ready", backend, modelUrl: url });
}

async function run(data) {
  const input = new ort.Tensor("float32", data, [1, 3, size, size]);
  const out = await session.run({ [session.inputNames[0]]: input });
  return out[session.outputNames[0]].data;
}

async function onFrame(msg) {
  const t0 = performance.now();
  ctx.drawImage(msg.bitmap, 0, 0, size, size);
  msg.bitmap.close();
  const { data } = ctx.getImageData(0, 0, size, size);
  const raw = await run(toTensorData(data, size, size));
  const res = decodeOutput(raw);
  postMessage({ type: "result", id: msg.id, t: msg.t, inferMs: performance.now() - t0, ...res });
}

if (typeof self !== "undefined" && typeof window === "undefined" && typeof self.postMessage === "function") {
  self.onmessage = async (ev) => {
    const msg = ev.data;
    try {
      if (msg.type === "init") await init(msg);
      else if (msg.type === "frame") await onFrame(msg);
    } catch (e) {
      postMessage({ type: "error", id: msg.id, message: String(e?.message || e) });
    }
  };
}
