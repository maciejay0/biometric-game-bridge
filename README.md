# Bio-Feedback Game Bridge (v4.0)

![License](https://img.shields.io/badge/license-MIT-blue.svg)
![Backend](https://img.shields.io/badge/Backend-Node.js%20%7C%20WebSocket-green)
![Frontend](https://img.shields.io/badge/Frontend-MediaPipe%20%7C%20ONNX%20Runtime%20Web%20(WebGPU)-orange)
![Algorithm](https://img.shields.io/badge/Algorithm-HSEmotion%20%7C%20POS%20rPPG%20%7C%20One%20Euro%20Filter-red)

**[English](#english-introduction) | [中文说明](#中文介绍)**

![Demo Screenshot](./demo.png)

<sub>v4 HUD preview rendered with a simulated face input (synthetic face mesh and a test video with a 72 BPM colour pulse; the heart rate shown was computed by the actual rPPG pipeline). 界面预览使用模拟人脸输入生成（合成面部网格 + 带 72 BPM 颜色脉动的测试视频，图中心率由实际 rPPG 流程计算得出）。</sub>

---

<div id="english-introduction"></div>

## 📖 Introduction

**Bio-Feedback Game Bridge** is a real-time **Multimodal Affective Computing Architecture** that turns an ordinary webcam into a game controller for emotion, physiology and attention, bridging Web-based computer vision with game engines (Godot/Unity/Unreal).

The browser acts as an edge sensor, keeping all inference off the game loop and on the player's machine (video never leaves it). Each camera frame goes through **MediaPipe**; a learned **HSEmotion** network estimates 8 emotions plus **valence/arousal** on the GPU via **WebGPU**; the **POS rPPG** algorithm reads **heart rate** from subtle skin-colour changes; head pose, gaze and blinks come from the face mesh. All signals are streamed to the game through a low-latency **WebSocket Relay Server**, and the game can send commands back.

> **Core Value:** Enables "Emotion-driven Gameplay" where the game reacts to how the player looks *and* how their body responds — expression, valence/arousal, heart rate, gaze and fatigue.

## 🏗 Architecture

```mermaid
graph LR
    A[Webcam] -->|478 landmarks & 52 blendshapes| B(MediaPipe FaceLandmarker)
    B -->|Face crop| C[Web Worker: HSEmotion on WebGPU]
    B -->|Skin ROI colour| D[POS rPPG: Heart Rate]
    B -->|Mesh & matrix| E[Head Pose / Gaze / Blink / AUs]
    C & D & E --> F{JSON Payload v2}
    F -->|WebSocket ?role=sensor| G[Node.js Relay Server]
    G -->|Broadcast| H[Godot / Unity Client]
    G -->|Broadcast| I[Data Dashboard / Recorder]
    H -.->|cmd: calibrate| G
```

* **Sensing Layer (Frontend):** MediaPipe Tasks Vision 1.4 extracts 478 landmarks, 52 blendshapes and a facial transformation matrix per camera frame, driven by `requestVideoFrameCallback` for accurate timestamps.
* **Processing Layer (Algorithm):**
    * **Learned Emotion Model:** HSEmotion `enet_b0_8_va_mtl` (EfficientNet-B0, AffectNet) via ONNX Runtime Web — WebGPU first, WASM fallback — in a Web Worker at ~10 Hz, outputting 8 emotion classes plus continuous valence and arousal.
    * **rPPG Heart Rate:** POS algorithm (Wang et al., 2017) on forehead and cheek regions, zero-phase band-pass, FFT peak picking, and SNR/motion gating so unreliable readings are flagged instead of reported.
    * **Head Pose / Gaze / Blink:** yaw-pitch-roll from the transformation matrix, iris-based eye-in-head gaze, blink rate and PERCLOS (a common fatigue indicator).
    * **Transient AU Events:** an AU rising above the player's own baseline and returning within 500 ms — the operational definition of a micro-expression — replacing v3's per-frame velocity threshold.
    * **One Euro Filter & Calibration:** jitter-free AU signals and a 3-second neutral-face calibration (press `C`, or send a command from the game).
* **Transport Layer (Backend):** raw `ws` (RFC 6455) for C++, Python and GDScript clients; `sensor` / `game` roles, game-to-sensor commands, heartbeat, back-pressure frame dropping and optional JSONL recording. The same server also hosts the frontend.

## 🚀 Technical Highlights

* **GPU Inference in the Browser:** A deep emotion network runs on WebGPU inside a Web Worker, so the game loop never waits for inference. Preprocessing was verified to match the official Python implementation output-for-output.
* **Contactless Physiology:** Heart rate from a plain webcam with an explicit quality signal (SNR, motion fraction) — the game knows when *not* to trust the number.
* **Psychological Modeling:** FACS-based AU proxies (e.g. Duchenne smile = AU6 + AU12), personal-baseline micro-expression candidates, and valence/arousal from Russell's circumplex model.
* **Game-Ready Protocol:** Versioned JSON protocol v2 with sequence numbers and timestamps, events never dropped by rate limiting, and v3 fields (`joy_value`, `anger_value`, `is_micro_expression`) kept for backward compatibility. See [docs/PROTOCOL.md](docs/PROTOCOL.md).
* **Tested:** Unit tests for rPPG (synthetic signals, 55–128 BPM within 3 BPM), filters, blink and event detection, plus end-to-end relay tests (`npm test`).

## 🛠️ Quick Start

### Prerequisites
* Node.js (v18+)
* Webcam
* Chrome / Edge (WebGPU needs Chrome 113+; otherwise it falls back to WASM automatically)

### 1. Start the Backend Relay

```bash
cd emotion-server
npm install
npm run fetch-models   # download the emotion model (~16 MB, SHA-256 checked); optional, otherwise loaded from CDN
npm start              # or `npm run record` to also save data as JSONL
# Server starts at http://localhost:3000 (frontend) and ws://localhost:3000 (relay)
```

### 2. Start the Sensing Client

Open **http://localhost:3000/** in Chrome/Edge and allow camera access. Press `C` once while keeping a neutral face to calibrate. Heart rate appears after ~10 seconds of sitting still.

> **Note:** Do not double-click `index.html` — ES modules and Web Workers require the page to be served over HTTP.

### 3. Connect Your Game

Connect to `ws://127.0.0.1:3000/?role=game`. The message format and a Godot 4 example are in [docs/PROTOCOL.md](docs/PROTOCOL.md).

### ⚠️ Limitations

* rPPG has been validated on synthetic signals only; real-world accuracy depends on lighting, skin tone, compression and motion. Periodic flicker or periodic on-screen content can produce confident but wrong readings.
* Emotion probabilities are frame-level appearance estimates, not felt emotion. Transient AU events are micro-expression *candidates*, not validated detections.
* Not a medical device.

---

<div id="中文介绍"></div>

## 📖 中文介绍

**Bio-Feedback Game Bridge** 是一个实时的**多模态情感计算架构**，把普通摄像头变成能感知玩家情绪、生理状态和注意力的"控制器"，打通 Web 端计算机视觉与主流游戏引擎（Godot/Unity/Unreal）之间的通信壁垒。

浏览器作为边缘计算传感器，所有推理都不占用游戏主循环，也不离开玩家本机（视频不上传）。每个摄像头帧经过 **MediaPipe** 处理后：学习型 **HSEmotion** 网络通过 **WebGPU** 在显卡上估计 8 类情绪和**愉悦度/唤醒度（Valence/Arousal）**；**POS rPPG** 算法从皮肤的细微颜色变化中读出**心率**；头部姿态、视线和眨眼由面部网格计算。全部信号通过低延迟的 **WebSocket 中继服务器** 推送给游戏，游戏也可以反向发送命令。

> **核心价值：** 实现"情绪驱动游戏（Emotion-driven Gameplay）"，让游戏不仅根据玩家的表情，还根据身体反应做出动态变化——表情、愉悦/唤醒、心率、视线与疲劳。

## 🏗 系统架构

```mermaid
graph LR
    A[Webcam] -->|478 landmarks & 52 blendshapes| B(MediaPipe FaceLandmarker)
    B -->|Face crop| C[Web Worker: HSEmotion on WebGPU]
    B -->|Skin ROI colour| D[POS rPPG: Heart Rate]
    B -->|Mesh & matrix| E[Head Pose / Gaze / Blink / AUs]
    C & D & E --> F{JSON Payload v2}
    F -->|WebSocket ?role=sensor| G[Node.js Relay Server]
    G -->|Broadcast| H[Godot / Unity Client]
    G -->|Broadcast| I[Data Dashboard / Recorder]
    H -.->|cmd: calibrate| G
```

* **感知层 (前端):** 基于 MediaPipe Tasks Vision 1.4，每个摄像头帧提取 478 个面部特征点、52 个 Blendshapes 系数和面部变换矩阵；用 `requestVideoFrameCallback` 按真实帧驱动，时间戳更准确。
* **处理层 (算法):**
    * **学习型情绪模型:** HSEmotion `enet_b0_8_va_mtl`（EfficientNet-B0，AffectNet 训练），通过 ONNX Runtime Web 运行——优先 WebGPU，不支持时回退 WASM——放在 Web Worker 中约 10 Hz 推理，输出 8 类情绪与连续的愉悦度、唤醒度。
    * **rPPG 心率:** 在额头和两颊区域运行 POS 算法（Wang et al., 2017），经零相位带通、FFT 峰值检测，并用 SNR 和头动判别信号质量——不可靠时标记为无效，而不是给出假读数。
    * **头姿 / 视线 / 眨眼:** 由变换矩阵求 yaw/pitch/roll，基于虹膜位置估计眼内视线，计算眨眼率和 PERCLOS（常用疲劳指标）。
    * **瞬态 AU 事件:** 某个 AU 相对玩家个人基线快速上升、并在 500ms 内回落——即微表情的操作性定义——取代 v3 的逐帧速度阈值。
    * **一欧元滤波与校准:** 手动实现的 One Euro Filter 消除抖动；3 秒中性表情校准（按 `C` 键，或由游戏发送命令）。
* **传输层 (后端):** 基于原生 `ws` 协议 (RFC 6455)，兼容 C++、Python、GDScript 客户端；区分 `sensor` / `game` 角色，支持游戏向感知端发命令、心跳检测、背压丢帧和 JSONL 数据录制；同一服务器同时托管前端页面。

## 🚀 技术亮点 (Key Features)

* **浏览器内 GPU 推理:** 深度情绪网络在 Web Worker 中通过 WebGPU 运行，游戏循环无需等待推理；预处理流程与官方 Python 实现逐值比对一致。
* **非接触式生理信号:** 仅用普通摄像头测心率，并附带明确的质量指标（SNR、运动比例）——让游戏知道什么时候*不该*相信这个数。
* **计算心理学应用:** 基于 FACS 的 AU 代理指标（如杜兴式微笑 = AU6 + AU12）、基于个人基线的候选微表情，以及来自 Russell 环形模型的愉悦/唤醒维度。
* **面向游戏的协议:** 带版本号的 JSON 协议 v2，含序号和时间戳；事件帧不会被限频丢弃；保留 v3 字段（`joy_value`、`anger_value`、`is_micro_expression`），旧游戏脚本无需修改。详见 [docs/PROTOCOL.md](docs/PROTOCOL.md)。
* **自动化测试:** rPPG 合成信号测试（55–128 BPM 误差 < 3 BPM）、滤波、眨眼与事件检测单元测试，以及中继服务器端到端测试（`npm test`）。

## 🛠️ 快速开始

### 环境要求
* Node.js (v18 或更高版本)
* 摄像头设备
* Chrome / Edge 浏览器（WebGPU 需 Chrome 113+，否则自动回退 WASM）

### 1. 启动后端中继

```bash
cd emotion-server
npm install
npm run fetch-models   # 下载情绪模型（约 16 MB，带 SHA-256 校验）；可选，不下载则从 CDN 加载
npm start              # 或 npm run record：同时把数据录制成 JSONL
# 前端：http://localhost:3000   中继：ws://localhost:3000
```

### 2. 启动感知客户端

在 Chrome/Edge 中打开 **http://localhost:3000/** 并允许使用摄像头。保持自然表情按一次 `C` 进行校准。心率需要基本静止约 10 秒后才会显示。

> **注意：** 不要直接双击打开 `index.html`——ES 模块和 Web Worker 必须通过 HTTP 访问。

### 3. 接入游戏

连接 `ws://127.0.0.1:3000/?role=game`。消息格式和 Godot 4 示例见 [docs/PROTOCOL.md](docs/PROTOCOL.md)。

### ⚠️ 局限

* rPPG 目前只在合成信号上验证过；真实精度受光照、肤色、视频压缩和头动影响。周期性闪烁的光源或周期性的画面可能产生"看起来可信"的错误读数。
* 情绪概率是单帧外观估计，不等于玩家的真实感受；瞬态 AU 事件是候选微表情，不是经过验证的检测结果。
* 本项目不是医疗设备。

## 📂 目录结构

* `/emotion-server`: Node.js 中继服务器（WebSocket 广播 + 前端静态托管 + 数据录制）。
* `index.html`: HUD 界面入口。
* `/src`: 前端模块——`main.js`（主循环）、`emotion.js` / `emotion-worker.js`（情绪模型）、`rppg.js`（心率）、`ocular.js`（头姿/视线/眨眼）、`facs.js`（AU 与瞬态事件）、`one-euro.js`（滤波）、`transport.js`（通信）、`hud.js`（显示）、`config.js`（参数）。
* `/scripts`: 模型下载与校验脚本。
* `/tests`: 单元测试与端到端测试。
* `/docs`: 消息协议文档。

## 🙏 致谢 (Acknowledgements)

* 情绪模型：[HSEmotion / EmotiEffLib](https://github.com/HSE-asavchenko/face-emotion-recognition)（Andrey Savchenko，Apache-2.0，模型不随仓库分发）
* [MediaPipe](https://github.com/google-ai-edge/mediapipe)（Apache-2.0）、[ONNX Runtime Web](https://github.com/microsoft/onnxruntime)（MIT）
* Wang et al. (2017) *Algorithmic Principles of Remote PPG*, IEEE TBME; de Haan & Jeanne (2013), IEEE TBME; Casiez et al. (2012) *1€ Filter*, CHI; Ekman & Friesen (1978) *FACS*.

---
Created by Qiheng Yan
