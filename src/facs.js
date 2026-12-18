// Blendshape → AU 代理量，以及"瞬态 AU 事件"检测。
// 注意：MediaPipe 的 52 个 blendshape 来自 ARKit 命名体系，和 FACS AU 只是近似对应，
// 这里的 AU 值是"代理指标"，不是经过认证的 FACS 编码。
import { OneEuroFilter } from "./one-euro.js";

const pair = (base) => [base + "Left", base + "Right"];

// AU 编号 → 对应的 blendshape（多个取平均）
export const AU_MAP = {
  AU1: ["browInnerUp"],
  AU2: pair("browOuterUp"),
  AU4: pair("browDown"),
  AU5: pair("eyeWide"),
  AU6: pair("cheekSquint"),
  AU7: pair("eyeSquint"),
  AU9: pair("noseSneer"),
  AU12: pair("mouthSmile"),
  AU14: pair("mouthDimple"),
  AU15: pair("mouthFrown"),
  AU17: ["mouthShrugLower"],
  AU20: pair("mouthStretch"),
  AU24: pair("mouthPress"),
  AU26: ["jawOpen"],
};

// 用于检测瞬态事件的 AU（与表情相关、对头动不太敏感的那些）
const TRANSIENT_AUS = ["AU1", "AU2", "AU4", "AU6", "AU9", "AU12", "AU14", "AU15", "AU20", "AU24"];

/** 把 MediaPipe 的 categories 数组转成 {name: score} */
export function blendshapesToDict(categories) {
  const d = {};
  for (const c of categories) d[c.categoryName] = c.score;
  return d;
}

export class FacsExtractor {
  constructor(oneEuro) {
    this.filters = {};
    for (const au of Object.keys(AU_MAP)) {
      this.filters[au] = new OneEuroFilter(oneEuro.minCutoff, oneEuro.beta, oneEuro.dCutoff);
    }
  }

  reset() {
    for (const f of Object.values(this.filters)) f.reset();
  }

  /** @returns {Record<string, number>} 0..1 的平滑 AU 代理值 */
  update(tMs, bs) {
    const out = {};
    for (const [au, names] of Object.entries(AU_MAP)) {
      let s = 0;
      for (const n of names) s += bs[n] ?? 0;
      out[au] = this.filters[au].filter(tMs, s / names.length);
    }
    return out;
  }
}

/**
 * 旧版的规则情绪（v3 的加权公式），只在学习型模型还没加载好时作为后备。
 */
export function ruleEmotions(au) {
  const clamp = (x) => Math.max(0, Math.min(1, x));
  return {
    happiness: clamp(1.4 * (0.6 * au.AU12 + 0.4 * au.AU6)),
    anger: clamp(1.6 * (0.5 * au.AU4 + 0.3 * au.AU7 + 0.2 * au.AU24)),
    sadness: clamp(1.5 * (0.5 * au.AU1 + 0.5 * au.AU15)),
    fear: clamp(1.4 * (0.5 * au.AU5 + 0.5 * (au.AU1 + au.AU2))),
  };
}

/**
 * 瞬态 AU 事件检测：某个 AU 相对个人基线快速上升、并在 maxDurationMs 内回落。
 * 对应微表情文献里"持续时间 < 1/2 秒"的操作性定义；这是候选事件，
 * 不等于经过人工标注验证的微表情。
 */
export class TransientDetector {
  constructor(p) {
    this.p = p;
    this.state = {};
    for (const au of TRANSIENT_AUS) {
      this.state[au] = { base: null, active: false, t0: 0, peak: 0, lastEvent: -Infinity, tLast: null };
    }
  }

  reset() {
    for (const s of Object.values(this.state)) {
      s.base = null;
      s.active = false;
      s.tLast = null;
    }
  }

  /** @returns {Array<{au:string, durationMs:number, peak:number, endT:number}>} 本帧结束的事件 */
  update(tMs, au) {
    const p = this.p;
    const events = [];
    for (const [name, s] of Object.entries(this.state)) {
      const x = au[name];
      if (x === undefined) continue;
      if (s.base === null) {
        s.base = x;
        s.tLast = tMs;
        continue;
      }
      const dt = Math.max(0, tMs - s.tLast);
      s.tLast = tMs;
      const d = x - s.base;

      if (!s.active) {
        // 不在事件中才更新基线，避免事件把基线拉高
        s.base += (1 - Math.exp(-dt / p.baselineTauMs)) * (x - s.base);
        if (d > p.riseThreshold && tMs - s.lastEvent > p.refractoryMs) {
          s.active = true;
          s.t0 = tMs;
          s.peak = d;
        }
      } else {
        s.peak = Math.max(s.peak, d);
        const dur = tMs - s.t0;
        if (d < p.riseThreshold * 0.5) {
          s.active = false;
          if (dur >= p.minDurationMs && dur <= p.maxDurationMs) {
            events.push({ au: name, durationMs: Math.round(dur), peak: +s.peak.toFixed(3), endT: tMs });
            s.lastEvent = tMs;
          }
        } else if (dur > 4 * p.maxDurationMs) {
          // 持续很久的表情（宏表情）：吸收进基线，重新开始
          s.active = false;
          s.base = x;
        }
      }
    }
    return events;
  }
}
