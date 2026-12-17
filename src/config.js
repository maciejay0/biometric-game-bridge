// 集中管理版本号、模型地址和可调参数。
// 版本全部固定（pin），避免 CDN 上的新版本悄悄改变行为。

export const VERSIONS = {
  mediapipe: "1.4.0",       // @mediapipe/tasks-vision
  ort: "1.31.1",            // onnxruntime-web
};

export const URLS = {
  mediapipeBundle: `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VERSIONS.mediapipe}/vision_bundle.mjs`,
  mediapipeWasm: `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VERSIONS.mediapipe}/wasm`,
  faceLandmarkerModel:
    "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task",

  ortBundle: `https://cdn.jsdelivr.net/npm/onnxruntime-web@${VERSIONS.ort}/dist/ort.webgpu.bundle.min.mjs`,
  ortWasmDir: `https://cdn.jsdelivr.net/npm/onnxruntime-web@${VERSIONS.ort}/dist/`,

  // HSEmotion / EmotiEffLib (Apache-2.0)，EfficientNet-B0 多任务模型：8 类表情 + valence + arousal
  // 优先读本地 models/（npm run fetch-models 下载），失败再走固定 commit 的 CDN。
  emotionModelLocal: "./models/enet_b0_8_va_mtl.onnx",
  emotionModelCdn:
    "https://cdn.jsdelivr.net/gh/HSE-asavchenko/face-emotion-recognition@8de2d590c5d6174cd6c381848db64da54daff46f/models/affectnet_emotions/onnx/enet_b0_8_va_mtl.onnx",
};

// 同源部署时（node server.js 后打开 http://localhost:3000）自动连回本机中继。
export const WS_URL =
  new URLSearchParams(location.search).get("ws") ||
  `${location.protocol === "https:" ? "wss" : "ws"}://${location.hostname || "localhost"}:${location.port || 3000}/?role=sensor`;

export const PARAMS = {
  // --- 情绪模型 ---
  emotionHz: 10,              // 模型推理频率上限；游戏主循环不等它
  emotionCropMargin: 0.12,    // 人脸框外扩比例
  emotionTauMs: 250,          // 概率/VA 的指数平滑时间常数

  // --- FACS / 瞬态事件 ---
  oneEuro: { minCutoff: 1.0, beta: 1.5, dCutoff: 1.0 },
  transient: {
    baselineTauMs: 4000,      // 个人基线的慢速跟踪
    riseThreshold: 0.12,      // 相对基线的最小幅度
    maxDurationMs: 500,       // 超过 500ms 就不算"微"了
    minDurationMs: 40,        // 少于约 1 帧多的尖峰视为噪声
    refractoryMs: 300,
  },

  // --- 眨眼 ---
  blink: { closeThr: 0.5, openThr: 0.35, windowMs: 60000, perclosThr: 0.8 },

  // --- rPPG ---
  rppg: {
    fs: 30,                   // 重采样频率 (Hz)
    windowSec: 10,            // 心率估计窗口
    posWindowSec: 1.6,        // POS 局部窗口 (Wang et al., 2017)
    minBpm: 42,
    maxBpm: 180,
    updateEveryMs: 1000,
    sampleWidth: 256,         // ROI 采样画布宽度（越小越省）
    motionLimit: 0.02,        // 归一化人脸位移/帧，超过则判为运动伪影
    minSnrDb: -1,             // 低于此 SNR 判为不可信（经验值，纯噪声约 -4 dB）
  },

  sendHz: 60,                 // WebSocket 发送上限
};
