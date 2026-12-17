// 纯信号处理部分的单元测试：node --test tests/
import test from "node:test";
import assert from "node:assert/strict";
import { RppgEstimator, convexHull } from "../src/rppg.js";
import { OneEuroFilter } from "../src/one-euro.js";
import { TransientDetector } from "../src/facs.js";
import { BlinkTracker, headPoseFromMatrix } from "../src/ocular.js";

// 确定性伪随机数，保证测试可复现
function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}
const gauss = (r) => Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r());

// 噪声 0.15：相当于 ROI 内几百个像素平均后的传感器噪声；脉搏幅度 0.3% 属于真实 rPPG 的常见量级
const RPPG = { fs: 30, windowSec: 10, posWindowSec: 1.6, minBpm: 42, maxBpm: 180, motionLimit: 0.02, minSnrDb: -1 };

/** 合成"摄像头肤色"信号：脉搏按血液吸收的颜色特征调制 + 光照漂移 + 传感器噪声 + 帧时间抖动 */
function synth(bpm, { seconds = 14, amp = 0.003, noise = 0.15, drift = 0.03, seed = 1 } = {}) {
  const r = rng(seed);
  const est = new RppgEstimator(RPPG);
  let t = 0;
  const pulseSig = [0.33, 0.77, 0.53]; // 脉搏在 R/G/B 上的相对强度（绿色最强）
  const base = [170, 120, 100];
  while (t < seconds * 1000) {
    const s = t / 1000;
    const pulse = Math.sin(2 * Math.PI * (bpm / 60) * s) + 0.3 * Math.sin(4 * Math.PI * (bpm / 60) * s + 1);
    const illum = drift * Math.sin(2 * Math.PI * 0.07 * s) + 0.01 * Math.sin(2 * Math.PI * 0.3 * s);
    const rgb = base.map((b, c) => b * (1 + illum) * (1 + amp * pulseSig[c] * pulse) + noise * gauss(r));
    est.push(t, rgb, 0.001);
    t += 1000 / 30 + (r() - 0.5) * 8; // ±4ms 抖动
  }
  return est.estimate();
}

test("rPPG：不同心率下 POS 估计误差 < 3 BPM", () => {
  for (const [bpm, seed] of [[55, 1], [72, 2], [96, 3], [128, 4]]) {
    const r = synth(bpm, { seed });
    assert.ok(r.valid, `bpm=${bpm} 应判为有效，SNR=${r.snrDb}`);
    assert.ok(Math.abs(r.bpm - bpm) < 3, `期望 ${bpm}，得到 ${r.bpm}`);
  }
});

test("rPPG：纯噪声时 SNR 显著低于有脉搏时", () => {
  const noiseOnly = synth(72, { amp: 0, seed: 9 });
  const withPulse = synth(72, { seed: 9 });
  assert.equal(noiseOnly.valid, false);
  assert.ok(noiseOnly.snrDb < withPulse.snrDb - 5, `${noiseOnly.snrDb} vs ${withPulse.snrDb}`);
});

test("rPPG：数据不足 10 秒时返回 warming_up", () => {
  const r = synth(72, { seconds: 5 });
  assert.equal(r.valid, false);
  assert.equal(r.reason, "warming_up");
});

test("rPPG：大幅运动时判为无效", () => {
  const est = new RppgEstimator(RPPG);
  for (let t = 0; t < 12000; t += 33) est.push(t, [170, 120, 100], 0.05);
  const r = est.estimate();
  assert.equal(r.valid, false);
  assert.equal(r.reason, "motion");
});

test("凸包：点的顺序不影响结果", () => {
  const pts = [[0, 0], [1, 1], [2, 0], [1, 0.3], [2, 2], [0, 2]];
  const a = convexHull(pts), b = convexHull([...pts].reverse());
  assert.equal(a.length, 4);
  assert.deepEqual(new Set(a.map(String)), new Set(b.map(String)));
});

test("One Euro：静止时去抖，阶跃时快速跟上", () => {
  const f = new OneEuroFilter(1.0, 1.5);
  const r = rng(3);
  let out = 0, varIn = 0, varOut = 0;
  for (let i = 0; i < 300; i++) {
    const x = 0.5 + 0.02 * gauss(r);
    out = f.filter(i * 16.7, x);
    if (i > 100) { varIn += (x - 0.5) ** 2; varOut += (out - 0.5) ** 2; }
  }
  assert.ok(varOut < varIn / 4, "静止段方差应明显降低");
  let i = 300;
  for (; i < 360; i++) out = f.filter(i * 16.7, 1.0);
  assert.ok(out > 0.95, `阶跃 1 秒后应接近 1，实际 ${out}`);
  assert.equal(f.filter((i - 1) * 16.7, 0), out, "时间戳不前进时不应更新");
});

const TRANSIENT = { baselineTauMs: 4000, riseThreshold: 0.12, maxDurationMs: 500, minDurationMs: 40, refractoryMs: 300 };

function runTransient(shape) {
  const det = new TransientDetector(TRANSIENT);
  const r = rng(5);
  const events = [];
  for (let t = 0; t < 6000; t += 33) {
    const AU12 = 0.1 + 0.01 * gauss(r) + shape(t);
    events.push(...det.update(t, { AU12, AU4: 0.05 }));
  }
  return events;
}

test("瞬态 AU：200ms 的快速上升被检出", () => {
  const ev = runTransient((t) => (t > 3000 && t < 3200 ? 0.3 : 0));
  assert.equal(ev.length, 1);
  assert.equal(ev[0].au, "AU12");
  assert.ok(ev[0].durationMs >= 150 && ev[0].durationMs <= 260, `duration=${ev[0].durationMs}`);
});

test("瞬态 AU：持续 2 秒的表情不算微表情", () => {
  const ev = runTransient((t) => (t > 2000 && t < 4000 ? 0.3 : 0));
  assert.equal(ev.length, 0);
});

test("眨眼：滞回检测 + 眨眼率", () => {
  const bt = new BlinkTracker({ closeThr: 0.5, openThr: 0.35, windowMs: 60000, perclosThr: 0.8 });
  let n = 0, last;
  for (let t = 0; t < 40000; t += 33) {
    const inBlink = t % 4000 < 150; // 每 4 秒眨一次，每次 150ms
    last = bt.update(t, inBlink ? 0.9 : 0.1);
    if (last.event) n++;
  }
  assert.equal(n, 10);
  assert.ok(Math.abs(last.ratePerMin - 15) < 1.5, `rate=${last.ratePerMin}`);
  assert.ok(last.perclos > 0.02 && last.perclos < 0.06, `perclos=${last.perclos}`);
});

test("头姿：从列主序矩阵还原 YXZ 欧拉角", () => {
  const d2r = Math.PI / 180;
  const [yaw, pitch, roll] = [20 * d2r, -10 * d2r, 5 * d2r];
  const Ry = [[Math.cos(yaw), 0, Math.sin(yaw)], [0, 1, 0], [-Math.sin(yaw), 0, Math.cos(yaw)]];
  const Rx = [[1, 0, 0], [0, Math.cos(pitch), -Math.sin(pitch)], [0, Math.sin(pitch), Math.cos(pitch)]];
  const Rz = [[Math.cos(roll), -Math.sin(roll), 0], [Math.sin(roll), Math.cos(roll), 0], [0, 0, 1]];
  const mul = (A, B) => A.map((row, i) => B[0].map((_, j) => row.reduce((s, _, k) => s + A[i][k] * B[k][j], 0)));
  const R = mul(mul(Ry, Rx), Rz);
  const data = new Array(16).fill(0);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) data[c * 4 + r] = R[r][c];
  data[15] = 1;
  data[14] = -50;
  const p = headPoseFromMatrix(data);
  assert.ok(Math.abs(p.yaw - 20) < 1e-6 && Math.abs(p.pitch + 10) < 1e-6 && Math.abs(p.roll - 5) < 1e-6, JSON.stringify(p));
  assert.equal(p.tz, -50);
});
