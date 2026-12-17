// 主循环：摄像头帧 → MediaPipe → (AU / 情绪模型 / rPPG / 头姿视线眨眼) → WebSocket
import { URLS, PARAMS, WS_URL } from "./config.js";
import { FacsExtractor, TransientDetector, blendshapesToDict, ruleEmotions } from "./facs.js";
import { EmotionEngine } from "./emotion.js";
import { RppgEstimator, RoiSampler } from "./rppg.js";
import { headPoseFromMatrix, eyeGaze, BlinkTracker, MotionMeter } from "./ocular.js";
import { Transport } from "./transport.js";
import { Hud } from "./hud.js";

const video = document.getElementById("webcam");
const canvas = document.getElementById("output_canvas");
const ctx = canvas.getContext("2d");
const hud = new Hud();

const facs = new FacsExtractor(PARAMS.oneEuro);
const transients = new TransientDetector(PARAMS.transient);
const blink = new BlinkTracker(PARAMS.blink);
const motion = new MotionMeter();
const rppg = new RppgEstimator(PARAMS.rppg);
const sampler = new RoiSampler(PARAMS.rppg.sampleWidth);
const emotion = new EmotionEngine();

const r3 = (x) => Math.round(x * 1000) / 1000;
const r1 = (x) => Math.round(x * 10) / 10;
const mapObj = (o, f) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, f(v)]));

// ---------- 中性基线校准（按 C 键，或游戏端发 {"type":"cmd","cmd":"calibrate"}） ----------
const calib = { active: false, until: 0, samples: [], au: null, head: null, gaze: null };

function startCalibration(tMs) {
  calib.active = true;
  calib.until = tMs + 3000;
  calib.samples = [];
  hud.logEvent("校准中：保持自然表情、正视屏幕 3 秒…");
}

function finishCalibration() {
  calib.active = false;
  const n = calib.samples.length;
  if (n < 10) return hud.logEvent("校准失败：没检测到稳定的人脸");
  const avg = (get) => {
    const xs = calib.samples.map(get).filter(Boolean);
    if (!xs.length) return null;
    return Object.fromEntries(Object.keys(xs[0]).map((k) => [k, xs.reduce((s, x) => s + x[k], 0) / xs.length]));
  };
  calib.au = avg((s) => s.au);
  calib.head = avg((s) => s.head);
  calib.gaze = avg((s) => s.gaze);
  transients.reset();
  hud.logEvent(`校准完成（${n} 帧）`);
}

const transport = new Transport(WS_URL, {
  sendHz: PARAMS.sendHz,
  onStatus: (s) => hud.setStatus("ws", s.toUpperCase(), s === "open"),
  onCommand: (m) => {
    if (m.cmd === "calibrate") startCalibration(performance.now());
    if (m.cmd === "reset_hr") rppg.reset();
  },
});
window.addEventListener("keydown", (e) => {
  if (e.key === "c" || e.key === "C") startCalibration(performance.now());
});

// ---------- MediaPipe ----------
let landmarker, FaceLandmarker, drawer;

async function initMediaPipe() {
  const mp = await import(URLS.mediapipeBundle);
  FaceLandmarker = mp.FaceLandmarker;
  const files = await mp.FilesetResolver.forVisionTasks(URLS.mediapipeWasm);
  const opts = (delegate) => ({
    baseOptions: { modelAssetPath: URLS.faceLandmarkerModel, delegate },
    runningMode: "VIDEO",
    numFaces: 1,
    outputFaceBlendshapes: true,
    outputFacialTransformationMatrixes: true,
  });
  try {
    landmarker = await FaceLandmarker.createFromOptions(files, opts("GPU"));
    hud.setStatus("mp", "GPU");
  } catch (e) {
    console.warn("GPU delegate 失败，改用 CPU", e);
    landmarker = await FaceLandmarker.createFromOptions(files, opts("CPU"));
    hud.setStatus("mp", "CPU");
  }
  drawer = new mp.DrawingUtils(ctx);
}

async function initCamera() {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 60 } },
    audio: false,
  });
  video.srcObject = stream;
  await new Promise((r) => (video.onloadeddata = r));
  await video.play();
  const s = stream.getVideoTracks()[0].getSettings();
  hud.setStatus("cam", `${s.width}x${s.height}@${Math.round(s.frameRate || 0)}`);
}

// ---------- 每帧处理 ----------
let lastHrT = 0, hr = null, lastFaceT = -Infinity, lastFrameT = 0, fps = 0;

function processFrame(t) {
  if (canvas.width !== video.videoWidth) {
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
  }
  const res = landmarker.detectForVideo(video, t);
  fps = fps * 0.9 + (1000 / Math.max(1, t - lastFrameT)) * 0.1;
  lastFrameT = t;

  if (!res.faceLandmarks.length) {
    if (t - lastFaceT > 1000) {
      rppg.reset();
      motion.prev = null;
      hr = null;
    }
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    transport.send(t, { type: "bio.frame", v: 2, t: r1(t), wall: Date.now(), face: { present: false } });
    return;
  }
  lastFaceT = t;
  const lm = res.faceLandmarks[0];
  const bs = blendshapesToDict(res.faceBlendshapes[0].categories);

  // AU（扣除校准基线）
  const rawAu = facs.update(t, bs);
  const au = calib.au
    ? Object.fromEntries(Object.entries(rawAu).map(([k, v]) => [k, Math.max(0, v - calib.au[k])]))
    : rawAu;

  // 头姿 / 视线 / 眨眼
  let head = res.facialTransformationMatrixes?.[0] ? headPoseFromMatrix(res.facialTransformationMatrixes[0].data) : null;
  let gaze = eyeGaze(lm);
  if (calib.active && head) calib.samples.push({ au: rawAu, head: { yaw: head.yaw, pitch: head.pitch, roll: head.roll }, gaze });
  if (calib.active && t > calib.until) finishCalibration();
  if (head && calib.head) head = { ...head, yaw: head.yaw - calib.head.yaw, pitch: head.pitch - calib.head.pitch, roll: head.roll - calib.head.roll };
  if (gaze && calib.gaze) gaze = { x: gaze.x - calib.gaze.x, y: gaze.y - calib.gaze.y };

  const closure = ((bs.eyeBlinkLeft ?? 0) + (bs.eyeBlinkRight ?? 0)) / 2;
  const eyes = blink.update(t, closure);

  // rPPG
  const mv = motion.update(lm);
  const rgb = sampler.sample(video, lm);
  if (rgb) rppg.push(t, rgb, mv);
  if (t - lastHrT > PARAMS.rppg.updateEveryMs) {
    lastHrT = t;
    hr = rppg.estimate();
  }

  // 情绪：学习型模型（异步、限频），没就绪时用规则后备
  emotion.maybeSubmit(video, lm, t);
  const m = emotion.read(t);
  let emo;
  if (m) {
    emo = { source: "model", ...m };
  } else {
    const probs = ruleEmotions(au);
    const dominant = Object.keys(probs).reduce((a, b) => (probs[a] >= probs[b] ? a : b));
    emo = { source: "rules", probs, dominant: probs[dominant] > 0.2 ? dominant : "neutral" };
  }

  // 事件
  const events = [];
  for (const ev of transients.update(t, au)) {
    events.push({ type: "au_transient", ...ev });
    hud.flashMicro();
    hud.logEvent(`瞬态 ${ev.au} ${ev.durationMs}ms`);
  }
  if (eyes.event) events.push({ type: "blink", ...eyes.event });

  const payload = {
    type: "bio.frame",
    v: 2,
    t: r1(t),
    wall: Date.now(),
    face: { present: true },
    emotion: {
      source: emo.source,
      dominant: emo.dominant,
      probs: mapObj(emo.probs, r3),
      ...(emo.valence !== undefined && { valence: r3(emo.valence), arousal: r3(emo.arousal), ageMs: emo.ageMs }),
    },
    au: mapObj(au, r3),
    head: head && { yaw: r1(head.yaw), pitch: r1(head.pitch), roll: r1(head.roll), tz: r1(head.tz) },
    gaze: gaze && { x: r3(gaze.x), y: r3(gaze.y) },
    eyes: { closure: r3(closure), closed: eyes.closed, blinkRatePerMin: eyes.ratePerMin, perclos: eyes.perclos },
    hr,
    events,
    // v3 兼容字段（旧 Godot 脚本可以不改）
    joy_value: r3(emo.probs.happiness ?? 0),
    anger_value: r3(emo.probs.anger ?? 0),
    is_micro_expression: events.some((e) => e.type === "au_transient"),
  };
  transport.send(t, payload, { force: events.length > 0 });

  hud.drawOverlay(ctx, lm, FaceLandmarker, drawer);
  hud.update(t, { ...payload, emotion: { ...payload.emotion, backend: emo.backend, inferMs: emo.inferMs } });
  hud.setStatus("fps", fps.toFixed(0));
}

function loop() {
  const step = (now) => {
    try {
      processFrame(now);
    } catch (e) {
      console.error(e);
    }
    schedule();
  };
  // requestVideoFrameCallback：每个新摄像头帧恰好处理一次，时间戳更准，对 rPPG 很重要
  const schedule = () =>
    "requestVideoFrameCallback" in HTMLVideoElement.prototype
      ? video.requestVideoFrameCallback((now) => step(now))
      : requestAnimationFrame(step);
  schedule();
}

async function main() {
  try {
    await Promise.all([initMediaPipe(), initCamera()]);
  } catch (e) {
    document.querySelector("#loader p").textContent = `初始化失败：${e.message}`;
    throw e;
  }
  document.getElementById("loader").style.display = "none";
  setInterval(() => {
    hud.setStatus(
      "emo",
      emotion.status === "ready" ? `${emotion.backend}` : emotion.status === "error" ? "ERROR→RULES" : "LOADING",
      emotion.status !== "error"
    );
  }, 500);
  loop();
}

main();
