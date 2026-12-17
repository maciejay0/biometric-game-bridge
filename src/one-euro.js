// One Euro Filter (Casiez, Roussel & Vogel, CHI 2012)
// 静止时强平滑去抖，快速变化时降低平滑以减少延迟。
export class OneEuroFilter {
  constructor(minCutoff = 1.0, beta = 0.0, dCutoff = 1.0) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
    this.reset();
  }

  reset() {
    this.xPrev = null;
    this.dxPrev = 0;
    this.tPrev = null;
  }

  static alpha(dt, cutoff) {
    const r = 2 * Math.PI * cutoff * dt;
    return r / (r + 1);
  }

  /** @param {number} tMs 时间戳（毫秒） @param {number} x 原始值 */
  filter(tMs, x) {
    if (this.tPrev === null) {
      this.xPrev = x;
      this.tPrev = tMs;
      return x;
    }
    const dt = (tMs - this.tPrev) / 1000;
    if (!(dt > 0)) return this.xPrev; // 同一时间戳或时间倒退：不更新
    this.tPrev = tMs;

    const dx = (x - this.xPrev) / dt;
    const dxHat = this.dxPrev + OneEuroFilter.alpha(dt, this.dCutoff) * (dx - this.dxPrev);
    const cutoff = this.minCutoff + this.beta * Math.abs(dxHat);
    const xHat = this.xPrev + OneEuroFilter.alpha(dt, cutoff) * (x - this.xPrev);

    this.xPrev = xHat;
    this.dxPrev = dxHat;
    return xHat;
  }
}

/** 按时间常数做指数平滑，帧率变化时行为一致 */
export class TimeEMA {
  constructor(tauMs) {
    this.tau = tauMs;
    this.value = null;
    this.t = null;
  }
  update(tMs, x) {
    if (this.value === null) {
      this.value = x;
      this.t = tMs;
      return x;
    }
    const dt = Math.max(0, tMs - this.t);
    this.t = tMs;
    const a = 1 - Math.exp(-dt / this.tau);
    this.value += a * (x - this.value);
    return this.value;
  }
}
