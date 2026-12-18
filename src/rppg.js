// 远程光电容积脉搏波 (rPPG)：从普通摄像头的人脸肤色微小变化估计心率。
// 算法：POS — Wang, den Brinker, Stuijk & de Haan, "Algorithmic Principles of Remote PPG",
//       IEEE TBME 2017。无需训练、对光照/肤色较稳健，是 rPPG-Toolbox 等基准里的常用强基线。
// 心率：Hann 窗 + 补零 FFT 取 [minBpm, maxBpm] 内的峰值；质量用 de Haan & Jeanne (2013) 式 SNR。

// ---------- 纯信号处理（无浏览器依赖，可在 Node 里单测） ----------

/** 原地迭代 radix-2 FFT；re/im 长度须为 2 的幂 */
export function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
}

const mean = (a, s = 0, e = a.length) => {
  let m = 0;
  for (let i = s; i < e; i++) m += a[i];
  return m / (e - s);
};
const std = (a) => {
  const m = mean(a);
  let v = 0;
  for (const x of a) v += (x - m) * (x - m);
  return Math.sqrt(v / a.length);
};

/** 按时间戳线性插值重采样到等间隔网格 */
export function resample(ts, vals, t0, fs, n) {
  const out = new Float64Array(n);
  let j = 0;
  for (let i = 0; i < n; i++) {
    const t = t0 + (i * 1000) / fs;
    while (j < ts.length - 2 && ts[j + 1] < t) j++;
    const ta = ts[j], tb = ts[j + 1];
    const w = tb > ta ? Math.min(1, Math.max(0, (t - ta) / (tb - ta))) : 0;
    out[i] = vals[j] * (1 - w) + vals[j + 1] * w;
  }
  return out;
}

/** POS 投影 + 重叠相加，返回脉搏信号 */
export function pos(r, g, b, fs, winSec = 1.6) {
  const n = r.length;
  const l = Math.max(2, Math.round(winSec * fs));
  const H = new Float64Array(n);
  for (let s = 0; s + l <= n; s++) {
    const e = s + l;
    const mr = mean(r, s, e), mg = mean(g, s, e), mb = mean(b, s, e);
    if (mr <= 0 || mg <= 0 || mb <= 0) continue;
    const S1 = new Float64Array(l), S2 = new Float64Array(l);
    for (let k = 0; k < l; k++) {
      const cr = r[s + k] / mr, cg = g[s + k] / mg, cb = b[s + k] / mb;
      S1[k] = cg - cb;
      S2[k] = cg + cb - 2 * cr;
    }
    const sd2 = std(S2);
    const alpha = sd2 > 1e-12 ? std(S1) / sd2 : 0;
    const h = new Float64Array(l);
    for (let k = 0; k < l; k++) h[k] = S1[k] + alpha * S2[k];
    const mh = mean(h);
    for (let k = 0; k < l; k++) H[s + k] += h[k] - mh;
  }
  return H;
}

/** RBJ 二阶 biquad 系数 */
function biquad(type, f0, fs, q = Math.SQRT1_2) {
  const w = (2 * Math.PI * f0) / fs, c = Math.cos(w), a = Math.sin(w) / (2 * q);
  const b = type === "lp" ? [(1 - c) / 2, 1 - c, (1 - c) / 2] : [(1 + c) / 2, -(1 + c), (1 + c) / 2];
  const a0 = 1 + a;
  return { b: b.map((x) => x / a0), a: [1, (-2 * c) / a0, (1 - a) / a0] };
}
function lfilter({ b, a }, x) {
  const y = new Float64Array(x.length);
  let x1 = x[0], x2 = x[0], y1 = 0, y2 = 0;
  // 用首样本初始化稳态，减少起始瞬态
  if (b[0] + b[1] + b[2] !== 0) y1 = y2 = (x[0] * (b[0] + b[1] + b[2])) / (1 + a[1] + a[2]);
  for (let i = 0; i < x.length; i++) {
    const v = b[0] * x[i] + b[1] * x1 + b[2] * x2 - a[1] * y1 - a[2] * y2;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v;
  }
  return y;
}
/** 零相位带通（前向+反向各一遍） */
export function bandpass(x, fs, lo, hi) {
  const run = (sig) => lfilter(biquad("lp", hi, fs), lfilter(biquad("hp", lo, fs), sig));
  const fwd = run(x);
  return run(fwd.reverse()).reverse();
}

/** 由脉搏信号估计心率及 SNR(dB) */
export function spectralHr(x, fs, minBpm, maxBpm) {
  const n = x.length;
  const m = mean(x);
  let nfft = 1;
  while (nfft < Math.max(n, 2048)) nfft <<= 1;
  nfft <<= 1; // 再补零一倍，频率分辨率更细
  const re = new Float64Array(nfft), im = new Float64Array(nfft);
  for (let i = 0; i < n; i++) re[i] = (x[i] - m) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1)));
  fft(re, im);
  const df = fs / nfft;
  const lo = Math.ceil(minBpm / 60 / df), hi = Math.floor(maxBpm / 60 / df);
  const P = new Float64Array(nfft / 2);
  for (let k = 0; k < nfft / 2; k++) P[k] = re[k] * re[k] + im[k] * im[k];

  let kMax = lo;
  for (let k = lo; k <= hi; k++) if (P[k] > P[kMax]) kMax = k;
  // 抛物线插值细化峰位置
  let delta = 0;
  if (kMax > lo && kMax < hi) {
    const a = P[kMax - 1], b = P[kMax], c = P[kMax + 1];
    const den = a - 2 * b + c;
    if (den !== 0) delta = (0.5 * (a - c)) / den;
  }
  const f0 = (kMax + delta) * df;

  // SNR：基频 ±0.1Hz 与二次谐波 ±0.2Hz 内为信号，其余 0.7–4Hz 为噪声
  let sig = 0, noise = 0;
  const kLo = Math.ceil(0.7 / df), kHi = Math.min(nfft / 2 - 1, Math.floor(4.0 / df));
  for (let k = kLo; k <= kHi; k++) {
    const f = k * df;
    if (Math.abs(f - f0) <= 0.1 || Math.abs(f - 2 * f0) <= 0.2) sig += P[k];
    else noise += P[k];
  }
  const snrDb = 10 * Math.log10((sig + 1e-12) / (noise + 1e-12));
  return { bpm: f0 * 60, snrDb };
}

/**
 * 在线估计器：每帧 push 一次 ROI 平均 RGB，定期 estimate()。
 */
export class RppgEstimator {
  constructor(p) {
    this.p = p;
    this.t = [];
    this.rgb = [[], [], []];
    this.motion = [];
    this.history = [];
    this.last = null;
  }

  reset() {
    this.t = [];
    this.rgb = [[], [], []];
    this.motion = [];
    this.history = [];
    this.last = null;
  }

  push(tMs, rgb, motion = 0) {
    this.t.push(tMs);
    for (let c = 0; c < 3; c++) this.rgb[c].push(rgb[c]);
    this.motion.push(motion);
    const keepFrom = tMs - (this.p.windowSec + 2) * 1000;
    let drop = 0;
    while (drop < this.t.length && this.t[drop] < keepFrom) drop++;
    if (drop) {
      this.t.splice(0, drop);
      for (let c = 0; c < 3; c++) this.rgb[c].splice(0, drop);
      this.motion.splice(0, drop);
    }
  }

  /** 已有多少秒数据（UI 用来显示"采集中 x/10s"） */
  bufferedSec() {
    return this.t.length > 1 ? (this.t[this.t.length - 1] - this.t[0]) / 1000 : 0;
  }

  estimate() {
    const p = this.p;
    const t = this.t;
    if (t.length < 2) return null;
    const tEnd = t[t.length - 1];
    const t0 = tEnd - p.windowSec * 1000;
    if (t[0] > t0) return { valid: false, reason: "warming_up", bufferedSec: +this.bufferedSec().toFixed(1) };

    const n = Math.round(p.windowSec * p.fs);
    const [r, g, b] = this.rgb.map((ch) => resample(t, ch, t0, p.fs, n));
    const h = bandpass(pos(r, g, b, p.fs, p.posWindowSec), p.fs, (p.minBpm / 60) * 0.9, (p.maxBpm / 60) * 1.1);
    const { bpm, snrDb } = spectralHr(h, p.fs, p.minBpm, p.maxBpm);

    let moving = 0, cnt = 0;
    for (let i = 0; i < t.length; i++) {
      if (t[i] >= t0) {
        cnt++;
        if (this.motion[i] > p.motionLimit) moving++;
      }
    }
    const motionFrac = cnt ? moving / cnt : 0;

    // 经验阈值（需按实际摄像头/光照调）：SNR 过低或超过 20% 的帧在明显运动时，判为不可用
    const valid = snrDb > (p.minSnrDb ?? -1) && motionFrac < 0.2;
    if (valid) {
      this.history.push(bpm);
      if (this.history.length > 5) this.history.shift();
    }
    const sorted = [...this.history].sort((a, b) => a - b);
    const smooth = sorted.length ? sorted[Math.floor(sorted.length / 2)] : null;

    this.last = {
      valid,
      bpm: +bpm.toFixed(1),
      bpmSmoothed: smooth === null ? null : +smooth.toFixed(1),
      snrDb: +snrDb.toFixed(2),
      motionFrac: +motionFrac.toFixed(2),
      reason: valid ? null : motionFrac >= 0.2 ? "motion" : "low_snr",
    };
    return this.last;
  }
}

// ---------- 浏览器侧：从视频帧取 ROI 平均颜色 ----------

// 额头 + 两颊（MediaPipe 468 点网格的索引，左右对称）。每帧取凸包，所以点的顺序无关紧要。
export const ROI_INDICES = {
  forehead: [151, 108, 69, 67, 337, 299, 297, 9, 107, 336],
  cheekR: [116, 117, 118, 119, 100, 142, 203, 206, 207, 187, 147, 123],
  cheekL: [345, 346, 347, 348, 329, 371, 423, 426, 427, 411, 376, 352],
};

/** Andrew 单调链凸包 */
export function convexHull(pts) {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [], upper = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  upper.pop();
  lower.pop();
  return lower.concat(upper);
}

function inPoly(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export class RoiSampler {
  constructor(width) {
    this.w = width;
    this.canvas = new OffscreenCanvas(width, width);
    this.ctx = this.canvas.getContext("2d", { willReadFrequently: true });
    this.hulls = {};
  }

  /** @returns {[number, number, number] | null} 所有 ROI 内肤色像素的平均 RGB */
  sample(video, landmarks) {
    const vw = video.videoWidth, vh = video.videoHeight;
    const W = this.w, H = Math.round((W * vh) / vw);
    if (this.canvas.height !== H) this.canvas.height = H;
    this.ctx.drawImage(video, 0, 0, W, H);

    let x0 = W, y0 = H, x1 = 0, y1 = 0;
    for (const [name, idx] of Object.entries(ROI_INDICES)) {
      const hull = convexHull(idx.map((i) => [landmarks[i].x * W, landmarks[i].y * H]));
      this.hulls[name] = hull;
      for (const [x, y] of hull) {
        x0 = Math.min(x0, x); y0 = Math.min(y0, y);
        x1 = Math.max(x1, x); y1 = Math.max(y1, y);
      }
    }
    x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0));
    x1 = Math.min(W, Math.ceil(x1)); y1 = Math.min(H, Math.ceil(y1));
    const bw = x1 - x0, bh = y1 - y0;
    if (bw < 4 || bh < 4) return null;
    const px = this.ctx.getImageData(x0, y0, bw, bh).data;

    let sr = 0, sg = 0, sb = 0, n = 0;
    const hulls = Object.values(this.hulls);
    for (let y = 0; y < bh; y++) {
      for (let x = 0; x < bw; x++) {
        const X = x + x0 + 0.5, Y = y + y0 + 0.5;
        if (!hulls.some((h) => inPoly(X, Y, h))) continue;
        const k = (y * bw + x) * 4;
        const R = px[k], G = px[k + 1], B = px[k + 2];
        const lum = 0.299 * R + 0.587 * G + 0.114 * B;
        if (lum < 25 || lum > 235) continue; // 去掉阴影和高光
        sr += R; sg += G; sb += B; n++;
      }
    }
    return n > 20 ? [sr / n, sg / n, sb / n] : null;
  }
}
