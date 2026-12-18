// HUD：只负责显示，DOM 更新限频，避免拖慢主循环。
import { ROI_INDICES, convexHull } from "./rppg.js";

const $ = (id) => document.getElementById(id);
const LABEL_ZH = {
  anger: "愤怒", contempt: "轻蔑", disgust: "厌恶", fear: "恐惧",
  happiness: "开心", neutral: "中性", sadness: "悲伤", surprise: "惊讶",
};
const COLORS = {
  anger: "#ff3333", contempt: "#c080ff", disgust: "#88cc33", fear: "#00ff41",
  happiness: "#ffcc00", neutral: "#888888", sadness: "#33ccff", surprise: "#ff8800",
};

export class Hud {
  constructor() {
    this.lastDom = 0;
    this.bars = {};
    const box = $("emotion-bars");
    for (const k of Object.keys(LABEL_ZH)) {
      const row = document.createElement("div");
      row.className = "metric";
      row.innerHTML = `<div class="label"><span style="color:${COLORS[k]}">${k.toUpperCase()} ${LABEL_ZH[k]}</span><span class="val">0%</span></div>
        <div class="bar-bg"><div class="bar-fill" style="background:${COLORS[k]}"></div></div>`;
      box.appendChild(row);
      this.bars[k] = { row, val: row.querySelector(".val"), fill: row.querySelector(".bar-fill") };
    }
    this.va = $("va-canvas").getContext("2d");
    this.vaTrail = [];
    this.eventLog = [];
  }

  setStatus(key, text, ok = true) {
    const el = $(`st-${key}`);
    if (!el) return;
    el.textContent = text;
    el.style.color = ok ? "" : "#ff5555";
  }

  logEvent(text) {
    this.eventLog.unshift(text);
    this.eventLog.length = Math.min(this.eventLog.length, 4);
    $("event-log").innerHTML = this.eventLog.map((e) => `<div>${e}</div>`).join("");
  }

  flashMicro() {
    const el = $("micro-alert");
    el.style.display = "block";
    clearTimeout(this.microTimer);
    this.microTimer = setTimeout(() => (el.style.display = "none"), 500);
  }

  /** 每帧调用，内部限频到 ~15Hz */
  update(tMs, frame) {
    if (tMs - this.lastDom < 66) return;
    this.lastDom = tMs;

    const e = frame.emotion;
    if (e) {
      for (const [k, b] of Object.entries(this.bars)) {
        const v = e.probs[k];
        b.row.style.display = v === undefined ? "none" : "";
        if (v === undefined) continue;
        const pct = Math.round(v * 100);
        b.fill.style.width = `${pct}%`;
        b.val.textContent = `${pct}%`;
      }
      const dom = $("dominant-emotion");
      dom.textContent = `${e.dominant.toUpperCase()} ${LABEL_ZH[e.dominant] || ""}`;
      dom.style.color = COLORS[e.dominant] || "#fff";
      $("emotion-source").textContent =
        e.source === "model" ? `MODEL · ${e.backend} · ${e.inferMs?.toFixed(0)}ms · age ${e.ageMs}ms` : "RULES (模型未就绪)";
      if (e.valence !== undefined) this.drawVA(e.valence, e.arousal);
    }

    const hr = frame.hr;
    const hrEl = $("hr-value");
    if (!hr) hrEl.textContent = "--";
    else if (hr.reason === "warming_up") hrEl.textContent = `采集中 ${hr.bufferedSec}s`;
    else {
      hrEl.textContent = hr.bpmSmoothed ? `${hr.bpmSmoothed.toFixed(0)} BPM` : "--";
      hrEl.style.color = hr.valid ? "#ff4466" : "#666";
      $("hr-meta").textContent = `SNR ${hr.snrDb} dB${hr.valid ? "" : " · " + hr.reason}`;
    }

    if (frame.head) $("head-pose").textContent =
      `yaw ${frame.head.yaw.toFixed(0)}° pitch ${frame.head.pitch.toFixed(0)}° roll ${frame.head.roll.toFixed(0)}°`;
    if (frame.gaze) $("gaze").textContent = `x ${frame.gaze.x.toFixed(2)}  y ${frame.gaze.y.toFixed(2)}`;
    if (frame.eyes) $("blink").textContent =
      `rate ${frame.eyes.blinkRatePerMin ?? "--"}/min · PERCLOS ${frame.eyes.perclos ?? "--"}`;

    if (frame.au) {
      const top = Object.entries(frame.au).sort((a, b) => b[1] - a[1]).slice(0, 4);
      $("au-debug").innerHTML = top
        .map(([k, v]) => `<div class="facs-row"><span>${k}</span><span>${(v * 100).toFixed(0)}%</span></div>`)
        .join("");
    }
  }

  drawVA(v, a) {
    const ctx = this.va, W = ctx.canvas.width, H = ctx.canvas.height;
    ctx.clearRect(0, 0, W, H);
    ctx.strokeStyle = "#1f5f2f";
    ctx.beginPath();
    ctx.moveTo(W / 2, 0); ctx.lineTo(W / 2, H);
    ctx.moveTo(0, H / 2); ctx.lineTo(W, H / 2);
    ctx.stroke();
    ctx.fillStyle = "#3a8a4a";
    ctx.font = "9px monospace";
    ctx.fillText("+A", W / 2 + 3, 10);
    ctx.fillText("+V", W - 16, H / 2 - 3);
    this.vaTrail.push([v, a]);
    if (this.vaTrail.length > 30) this.vaTrail.shift();
    this.vaTrail.forEach(([tv, ta], i) => {
      ctx.fillStyle = `rgba(0,255,65,${(i + 1) / this.vaTrail.length})`;
      ctx.fillRect(W / 2 + (tv * W) / 2 - 1.5, H / 2 - (ta * H) / 2 - 1.5, 3, 3);
    });
  }

  drawOverlay(ctx, lm, FaceLandmarker, drawer) {
    const W = ctx.canvas.width, H = ctx.canvas.height;
    ctx.clearRect(0, 0, W, H);
    drawer.drawConnectors(lm, FaceLandmarker.FACE_LANDMARKS_RIGHT_EYE, { color: "#00FF41", lineWidth: 1 });
    drawer.drawConnectors(lm, FaceLandmarker.FACE_LANDMARKS_LEFT_EYE, { color: "#00FF41", lineWidth: 1 });
    drawer.drawConnectors(lm, FaceLandmarker.FACE_LANDMARKS_RIGHT_IRIS, { color: "#FFFFFF", lineWidth: 1 });
    drawer.drawConnectors(lm, FaceLandmarker.FACE_LANDMARKS_LEFT_IRIS, { color: "#FFFFFF", lineWidth: 1 });
    drawer.drawConnectors(lm, FaceLandmarker.FACE_LANDMARKS_RIGHT_EYEBROW, { color: "#FFCC00", lineWidth: 2 });
    drawer.drawConnectors(lm, FaceLandmarker.FACE_LANDMARKS_LEFT_EYEBROW, { color: "#FFCC00", lineWidth: 2 });
    drawer.drawConnectors(lm, FaceLandmarker.FACE_LANDMARKS_LIPS, { color: "#FF003C", lineWidth: 2 });
    // rPPG 取样区域
    ctx.strokeStyle = "rgba(255,68,102,0.8)";
    ctx.lineWidth = 1;
    for (const idx of Object.values(ROI_INDICES)) {
      const hull = convexHull(idx.map((i) => [lm[i].x * W, lm[i].y * H]));
      ctx.beginPath();
      hull.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
      ctx.stroke();
    }
  }
}
