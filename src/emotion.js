// 主线程侧：裁剪人脸 → 交给 Worker 推理 → 对结果做时间平滑。
// 推理是异步、限频的；每帧都能读到"最近一次"的平滑结果及其年龄。
import { URLS, PARAMS } from "./config.js";
import { TimeEMA } from "./one-euro.js";

const LABELS = ["anger", "contempt", "disgust", "fear", "happiness", "neutral", "sadness", "surprise"];

/** 由归一化 landmarks 计算正方形人脸框（像素坐标） */
export function faceBox(landmarks, vw, vh, margin) {
  let x0 = 1, y0 = 1, x1 = 0, y1 = 0;
  for (const p of landmarks) {
    if (p.x < x0) x0 = p.x;
    if (p.x > x1) x1 = p.x;
    if (p.y < y0) y0 = p.y;
    if (p.y > y1) y1 = p.y;
  }
  const cx = ((x0 + x1) / 2) * vw;
  const cy = ((y0 + y1) / 2) * vh;
  let side = Math.max((x1 - x0) * vw, (y1 - y0) * vh) * (1 + 2 * margin);
  side = Math.min(side, vw, vh);
  const sx = Math.min(Math.max(0, cx - side / 2), vw - side);
  const sy = Math.min(Math.max(0, cy - side / 2), vh - side);
  return { sx: Math.round(sx), sy: Math.round(sy), side: Math.round(side) };
}

export class EmotionEngine {
  constructor() {
    this.status = "loading"; // loading | ready | error
    this.backend = null;
    this.busy = false;
    this.lastSubmit = -Infinity;
    this.lastResultT = null;
    this.inferMs = null;
    this.seq = 0;
    this.ema = {};
    for (const k of [...LABELS, "valence", "arousal"]) this.ema[k] = new TimeEMA(PARAMS.emotionTauMs);
    this.latest = null;

    this.worker = new Worker(new URL("./emotion-worker.js", import.meta.url), { type: "module" });
    this.worker.onmessage = (ev) => this.onMessage(ev.data);
    this.worker.onerror = (e) => {
      this.status = "error";
      this.error = e.message;
    };
    this.worker.postMessage({
      type: "init",
      ortUrl: URLS.ortBundle,
      wasmDir: URLS.ortWasmDir,
      modelUrls: [new URL(URLS.emotionModelLocal, location.href).href, URLS.emotionModelCdn],
      size: 224,
    });
  }

  onMessage(m) {
    if (m.type === "ready") {
      this.status = "ready";
      this.backend = m.backend;
      console.log(`[emotion] 模型就绪 backend=${m.backend} url=${m.modelUrl}`);
    } else if (m.type === "result") {
      this.busy = false;
      this.inferMs = m.inferMs;
      const t = m.t;
      const probs = {};
      for (const k of LABELS) probs[k] = this.ema[k].update(t, m.probs[k]);
      const s = Object.values(probs).reduce((a, b) => a + b, 0);
      for (const k of LABELS) probs[k] /= s;
      const valence = this.ema.valence.update(t, m.valence);
      const arousal = this.ema.arousal.update(t, m.arousal);
      const dominant = LABELS.reduce((a, b) => (probs[a] >= probs[b] ? a : b));
      this.latest = { probs, valence, arousal, dominant };
      this.lastResultT = t;
    } else if (m.type === "error") {
      this.busy = false;
      if (this.status === "loading") {
        this.status = "error";
        this.error = m.message;
        console.warn("[emotion] 模型加载失败，改用规则后备：", m.message);
      }
    }
  }

  /** 每帧调用；内部决定是否真的提交一帧 */
  async maybeSubmit(video, landmarks, tMs) {
    if (this.status !== "ready" || this.busy) return;
    if (tMs - this.lastSubmit < 1000 / PARAMS.emotionHz) return;
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || !vh) return;
    const { sx, sy, side } = faceBox(landmarks, vw, vh, PARAMS.emotionCropMargin);
    if (side < 32) return;
    this.busy = true;
    this.lastSubmit = tMs;
    try {
      const bitmap = await createImageBitmap(video, sx, sy, side, side, {
        resizeWidth: 224,
        resizeHeight: 224,
        resizeQuality: "medium",
      });
      this.worker.postMessage({ type: "frame", id: ++this.seq, t: tMs, bitmap }, [bitmap]);
    } catch (e) {
      this.busy = false;
    }
  }

  /** 当前结果；ageMs 让游戏端自己决定旧结果还能不能用 */
  read(tMs) {
    if (!this.latest) return null;
    return { ...this.latest, ageMs: Math.round(tMs - this.lastResultT), backend: this.backend, inferMs: this.inferMs };
  }
}
