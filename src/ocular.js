// 头部姿态、视线、眨眼——非语言行为里最常用、也最便宜的几个信号。

const RAD2DEG = 180 / Math.PI;

/**
 * 从 MediaPipe 的 facialTransformationMatrix（4x4，列主序，与 three.js Matrix4.fromArray 一致）
 * 求欧拉角（YXZ 顺序），单位：度。
 * 符号约定在 README 里说明；不同摄像头/镜像设置下请先用 calibrate() 归零并实测确认方向。
 */
export function headPoseFromMatrix(data) {
  const m = (r, c) => data[c * 4 + r];
  const m12 = Math.max(-1, Math.min(1, m(1, 2)));
  const pitch = Math.asin(-m12);
  let yaw, roll;
  if (Math.abs(m12) < 0.9999) {
    yaw = Math.atan2(m(0, 2), m(2, 2));
    roll = Math.atan2(m(1, 0), m(1, 1));
  } else {
    yaw = Math.atan2(-m(2, 0), m(0, 0));
    roll = 0;
  }
  return {
    yaw: yaw * RAD2DEG,
    pitch: pitch * RAD2DEG,
    roll: roll * RAD2DEG,
    tx: m(0, 3), ty: m(1, 3), tz: m(2, 3), // 厘米，相对相机
  };
}

// 眼角与眼睑的网格索引；虹膜中心 468 / 473（需要 478 点模型，FaceLandmarker 默认就是）
const EYES = [
  { corners: [33, 133], lids: [159, 145] },
  { corners: [362, 263], lids: [386, 374] },
];
const IRIS_CENTERS = [468, 473];

/**
 * 眼内视线（相对头部）：x、y 约在 [-1, 1]，0 为正视。
 * 用图像坐标算：x 为正表示虹膜偏向图像右侧（未镜像画面里是用户的左侧）。
 * 虹膜和眼睛的配对按距离决定，不依赖左右编号的约定。
 */
export function eyeGaze(lm) {
  if (lm.length < 478) return null;
  let sx = 0, sy = 0;
  for (const eye of EYES) {
    const a = lm[eye.corners[0]], b = lm[eye.corners[1]];
    const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
    const iris = IRIS_CENTERS.map((i) => lm[i]).reduce((p, q) =>
      Math.hypot(p.x - cx, p.y - cy) <= Math.hypot(q.x - cx, q.y - cy) ? p : q
    );
    // 以眼角连线为轴投影，消除头部滚转的影响
    const ux = b.x - a.x, uy = b.y - a.y;
    const L = Math.hypot(ux, uy) || 1e-6;
    const ex = ux / L, ey = uy / L;
    const dx = iris.x - cx, dy = iris.y - cy;
    let along = (dx * ex + dy * ey) / (L / 2);
    if (ex < 0) along = -along; // 统一为图像 x 正方向
    const top = lm[eye.lids[0]], bot = lm[eye.lids[1]];
    const open = Math.hypot(top.x - bot.x, top.y - bot.y) || 1e-6;
    const perp = (-dx * ey + dy * ex) / (open / 2);
    sx += along;
    sy += ex < 0 ? -perp : perp;
  }
  const clamp = (v) => Math.max(-1.5, Math.min(1.5, v));
  return { x: clamp(sx / 2), y: clamp(sy / 2) };
}

/** 眨眼检测（滞回阈值）+ 眨眼率 + PERCLOS */
export class BlinkTracker {
  constructor(p) {
    this.p = p;
    this.closed = false;
    this.tClose = 0;
    this.blinks = []; // 结束时间
    this.closure = []; // [t, closure]
  }

  reset() {
    this.closed = false;
    this.blinks = [];
    this.closure = [];
  }

  /**
   * @param {number} closure 0..1，取 eyeBlinkLeft/Right 的平均
   * @returns {{event: null | {durationMs:number}, ratePerMin:number|null, perclos:number|null}}
   */
  update(tMs, closure) {
    const p = this.p;
    let event = null;
    if (!this.closed && closure > p.closeThr) {
      this.closed = true;
      this.tClose = tMs;
    } else if (this.closed && closure < p.openThr) {
      this.closed = false;
      const dur = tMs - this.tClose;
      // 正常眨眼约 100–400ms；超过 1s 视为闭眼而非眨眼
      if (dur >= 40 && dur <= 1000) {
        event = { durationMs: Math.round(dur) };
        this.blinks.push(tMs);
      }
    }
    this.closure.push([tMs, closure]);
    const from = tMs - p.windowMs;
    while (this.blinks.length && this.blinks[0] < from) this.blinks.shift();
    while (this.closure.length && this.closure[0][0] < from) this.closure.shift();

    const span = this.closure.length > 1 ? tMs - this.closure[0][0] : 0;
    const enough = span > 0.5 * p.windowMs;
    let closedN = 0;
    for (const [, c] of this.closure) if (c > p.perclosThr) closedN++;
    return {
      event,
      closed: this.closed,
      ratePerMin: enough ? +((this.blinks.length * 60000) / span).toFixed(1) : null,
      perclos: enough ? +(closedN / this.closure.length).toFixed(3) : null,
    };
  }
}

/** 头部平移速度（相对脸宽归一化），给 rPPG 做运动判别 */
export class MotionMeter {
  constructor() {
    this.prev = null;
  }
  /** @returns 鼻尖位移 / 脸宽（每帧） */
  update(lm) {
    const nose = lm[1];
    const w = Math.hypot(lm[234].x - lm[454].x, lm[234].y - lm[454].y) || 1e-6;
    const v = this.prev ? Math.hypot(nose.x - this.prev.x, nose.y - this.prev.y) / w : 0;
    this.prev = { x: nose.x, y: nose.y };
    return v;
  }
}
