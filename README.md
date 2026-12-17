# Bio-Feedback Game Bridge (v4)

![License](https://img.shields.io/badge/license-MIT-blue.svg)
![Backend](https://img.shields.io/badge/Backend-Node.js%20%7C%20WebSocket-green)
![Frontend](https://img.shields.io/badge/Frontend-MediaPipe%20%7C%20ONNX%20Runtime%20Web%20(WebGPU)-orange)
![Signals](https://img.shields.io/badge/Signals-Emotion%20%7C%20V%2FA%20%7C%20rPPG%20%7C%20Gaze%20%7C%20Blink-red)

**[中文](#中文) | [English](#english)**

![Demo Screenshot](./demo.png)

---

<div id="中文"></div>

## 简介

浏览器只用一个普通摄像头，实时提取玩家的**情绪、愉悦度/唤醒度、心率、头部姿态、视线和眨眼**，通过 WebSocket 推给 Godot / Unity / Unreal 等游戏引擎，用于情绪驱动的玩法。所有推理都在本机浏览器里完成，视频不出本机。

### v4 新增

| 信号 | 方法 | 说明 |
|---|---|---|
| 情绪 8 类 + valence/arousal | HSEmotion `enet_b0_8_va_mtl`（EfficientNet-B0 多任务，AffectNet 训练）| ONNX Runtime Web，优先 **WebGPU**，不支持时回退 WASM；在 **Web Worker** 里跑，约 10 Hz，不阻塞主循环 |
| 心率 | **POS** rPPG（Wang et al., 2017）+ 零相位带通 + 频谱峰值 + SNR 质量判定 | 额头、两颊三块 ROI；带运动伪影判别 |
| 头部姿态 | MediaPipe 面部变换矩阵 → yaw/pitch/roll | |
| 视线 | 虹膜中心相对眼角/眼睑的位置 | 眼内视线，不是屏幕注视点 |
| 眨眼 | blendshape 滞回检测 → 眨眼率、PERCLOS | |
| 瞬态 AU 事件 | 相对个人基线的上升 + 持续时间 < 500 ms | 替代 v3 的"逐帧变化 > 0.15"规则 |

其他改动：

- MediaPipe Tasks Vision 升级到 1.4.0；用 `requestVideoFrameCallback` 按真实摄像头帧处理（rPPG 需要准确时间戳）。
- **中性基线校准**：按 `C` 键或游戏端发命令，3 秒内采集个人的中性 AU、头姿、视线作为零点。
- 服务器同时托管前端（ES module 和 Worker 不能用 `file://` 打开），区分 `sensor` / `game` 角色，游戏端可以反向发命令；带心跳、背压丢帧、`--record` 录制 JSONL。
- 协议 v2 见 [docs/PROTOCOL.md](docs/PROTOCOL.md)，保留了 v3 的 `joy_value` / `anger_value` / `is_micro_expression` 字段。
- 加了单元测试和服务器端到端测试（`npm test`）。

## 架构

```mermaid
graph LR
    CAM[Webcam] --> MP[MediaPipe FaceLandmarker<br/>478 点 + 52 blendshapes + 变换矩阵]
    MP --> AU[AU 代理 + One Euro + 瞬态事件]
    MP --> OC[头姿 / 视线 / 眨眼]
    MP --> ROI[ROI 取色] --> RPPG[POS rPPG → 心率]
    MP --> CROP[人脸裁剪] --> W[Web Worker<br/>ONNX Runtime WebGPU<br/>HSEmotion] --> EMO[8 类 + V/A]
    AU & OC & RPPG & EMO --> TX[WebSocket ?role=sensor]
    TX --> S[Node.js 中继]
    S --> G[Godot / Unity ?role=game]
    G -. cmd: calibrate .-> S
```

## 快速开始

需要 Node.js 18+、摄像头、Chrome 或 Edge（WebGPU 需 Chrome 113+）。

```bash
cd emotion-server
npm install
npm run fetch-models   # 下载情绪模型（约 16 MB）到 models/，带 SHA-256 校验；不下载会从 CDN 加载
npm start              # 或 npm run record：同时把数据录成 JSONL
```

然后用浏览器打开 **http://localhost:3000/**（不要双击 index.html）。

游戏端连接 `ws://127.0.0.1:3000/?role=game`，消息格式和 Godot 示例见 [docs/PROTOCOL.md](docs/PROTOCOL.md)。

使用建议：正脸、光照均匀、不要逆光；开始后按 `C` 做一次中性校准；心率需要保持基本静止约 10 秒才出读数。

## 目录结构

```
index.html               HUD 页面
src/
  main.js                主循环：每个摄像头帧 → 各模块 → 发送
  config.js              版本号、模型地址、所有可调参数
  emotion.js             人脸裁剪、限频提交、结果平滑
  emotion-worker.js      Worker 内的 ONNX 推理（预处理与 EmotiEffLib 一致）
  rppg.js                POS、带通、FFT 心率、ROI 取色
  ocular.js              头姿、视线、眨眼、运动量
  facs.js                AU 代理、规则后备、瞬态事件检测
  one-euro.js            One Euro Filter、时间常数 EMA
  transport.js           自动重连、限频、丢帧策略
  hud.js                 显示
emotion-server/server.js 静态托管 + WebSocket 中继
scripts/fetch-models.mjs 模型下载与校验
tests/                   node:test 测试
docs/PROTOCOL.md         消息协议
```

## 测试

```bash
cd emotion-server && npm test
```

覆盖：合成信号下的 rPPG 精度（55–128 BPM 误差 < 3 BPM）、噪声/运动拒识、One Euro、瞬态事件、眨眼率、欧拉角还原、服务器路由与静态文件访问控制。另外手动验证过：Worker 里的 JS 预处理 + 推理和 Python 参考实现输出一致；整条前端在无头 Chrome + 假摄像头下能跑通（MediaPipe 用替身）。

## 局限（请务必读）

- **没有在真实人脸 + 真实 MediaPipe 上做过精度评估**。rPPG 只在合成信号上测过；真实场景下的心率误差取决于光照、肤色、压缩和运动，需要用接触式心率带对照测一次。
- rPPG 对周期性的画面或光源闪烁会给出错误但 SNR 很高的读数（在测试用的假摄像头上就出现过）。
- 情绪模型是单帧外观分类，AffectNet 偏"明显"表情；"情绪概率"≠ 玩家真实感受。
- 瞬态 AU 事件是候选微表情，不是经过标注验证的微表情检测。
- 头姿正负方向、ROI 位置、视线在不同摄像头上需要实测确认。
- 不是医疗设备。

## 致谢与许可

- 本项目：MIT
- 情绪模型：[HSEmotion / EmotiEffLib](https://github.com/HSE-asavchenko/face-emotion-recognition)，Andrey Savchenko，Apache-2.0（模型不随仓库分发，由脚本下载）
- [MediaPipe](https://github.com/google-ai-edge/mediapipe)：Apache-2.0
- [ONNX Runtime Web](https://github.com/microsoft/onnxruntime)：MIT

### 参考文献

- Wang, W., den Brinker, A. C., Stuijk, S., & de Haan, G. (2017). Algorithmic principles of remote PPG. *IEEE TBME*, 64(7).
- de Haan, G., & Jeanne, V. (2013). Robust pulse rate from chrominance-based rPPG. *IEEE TBME*, 60(10).
- Savchenko, A. V. (2023). Facial expression recognition with adaptive frame rate based on multiple testing correction. *ICML*.
- Casiez, G., Roussel, N., & Vogel, D. (2012). 1€ Filter. *CHI*.
- Ekman, P., & Friesen, W. V. (1978). *Facial Action Coding System*.

---

<div id="english"></div>

## English

**Bio-Feedback Game Bridge** turns an ordinary webcam into a real-time affective sensor for games. Everything runs locally in the browser; frames never leave the machine.

**v4 signals:** 8-class emotion + valence/arousal (HSEmotion EfficientNet-B0 via ONNX Runtime Web, WebGPU with WASM fallback, inside a Web Worker), heart rate via the POS rPPG algorithm, head pose from MediaPipe's facial transformation matrix, iris-based eye-in-head gaze, blink rate and PERCLOS, and transient AU events (< 500 ms rise-and-return relative to a personal baseline).

**Run:** `cd emotion-server && npm install && npm run fetch-models && npm start`, then open http://localhost:3000/. Game clients connect to `ws://127.0.0.1:3000/?role=game`. See [docs/PROTOCOL.md](docs/PROTOCOL.md) for the message format (v3 fields are kept for backward compatibility).

**Limitations:** rPPG has only been validated on synthetic signals; accuracy on real faces still needs a reference (e.g., a chest strap). Emotion probabilities are frame-level appearance estimates, not felt emotion. Not a medical device.

---
Created by Qiheng Yan
