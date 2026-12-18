# 消息协议 v2

所有消息都是 UTF-8 JSON 文本帧，走 WebSocket（RFC 6455）。

## 连接

| 角色 | 地址 | 说明 |
|---|---|---|
| 感知端（浏览器） | `ws://HOST:3000/?role=sensor` | 前端自动使用 |
| 游戏 / 仪表盘 | `ws://HOST:3000/?role=game` | 任意非 `sensor` 的角色名都可以 |
| 旧版客户端 | `ws://HOST:3000` | 不带 role：保持 v3 的"广播给其他所有人"行为 |

服务器默认只监听 `127.0.0.1`。跨机器使用时加 `--host 0.0.0.0`（数据来自人脸，请只在可信网络里这样做）。

## 感知端 → 游戏：`bio.frame`

每个摄像头帧最多一条，发送上限 60 Hz（`PARAMS.sendHz`）。积压时直接丢帧；**含事件的帧不会因限频被丢**。

```jsonc
{
  "type": "bio.frame",
  "v": 2,
  "seq": 1234,                 // 递增序号，可用来检测丢帧
  "t": 29244.7,                // 感知端单调时钟（ms），用于计算间隔
  "wall": 1797522105550,       // Unix 毫秒，用于和其他设备对齐
  "face": { "present": true }, // 没检测到人脸时只有这一项

  "emotion": {
    "source": "model",         // "model" = HSEmotion 网络；"rules" = 模型未就绪时的规则后备
    "dominant": "happiness",
    "probs": {                 // model：AffectNet 8 类，和为 1；rules：只有 4 类、各自 0..1
      "anger": 0.02, "contempt": 0.01, "disgust": 0.01, "fear": 0.03,
      "happiness": 0.81, "neutral": 0.09, "sadness": 0.02, "surprise": 0.01
    },
    "valence": 0.62,           // -1..1，愉悦度（仅 model）
    "arousal": 0.31,           // -1..1，唤醒度（仅 model）
    "ageMs": 80                // 这份结果距今多久；模型约 10 Hz 更新
  },

  "au": { "AU1": 0.02, "AU2": 0.0, "AU4": 0.0, "AU6": 0.41, "AU12": 0.66, "...": 0 },

  "head": { "yaw": 4.2, "pitch": -3.1, "roll": 0.8, "tz": -45.0 },  // 度；tz 厘米
  "gaze": { "x": 0.12, "y": -0.05 },                                 // 眼内视线，约 -1..1
  "eyes": { "closure": 0.05, "closed": false, "blinkRatePerMin": 14.2, "perclos": 0.03 },

  "hr": {                      // 前 10 秒为 {"valid":false,"reason":"warming_up",...}
    "valid": true,
    "bpm": 72.4,               // 当前 10 秒窗口的估计
    "bpmSmoothed": 72.0,       // 最近 5 次有效估计的中位数（给游戏用这个）
    "snrDb": 3.1,
    "motionFrac": 0.0,
    "reason": null             // 无效时："low_snr" | "motion"
  },

  "events": [
    { "type": "au_transient", "au": "AU12", "durationMs": 233, "peak": 0.31, "endT": 29240.1 },
    { "type": "blink", "durationMs": 133 }
  ],

  // v3 兼容字段
  "joy_value": 0.81,
  "anger_value": 0.02,
  "is_micro_expression": false
}
```

### 字段说明与可信度

- **emotion**：单帧外观模型的输出，经过 250 ms 时间常数平滑。AffectNet 训练数据多为"摆拍/明显"表情，对日常细微表情偏向 `neutral`，这是模型特性，不是故障。
- **au**：MediaPipe blendshape 的平滑值，命名借用 FACS，但只是近似代理，没有经过 FACS 编码员验证。按 `C` 校准后为"相对中性基线"的增量。
- **au_transient**：某个 AU 相对个人基线快速上升、并在 500 ms 内回落。对应微表情"持续 < 1/2 秒"的操作性定义，是**候选事件**；30 fps 摄像头的时间分辨率约 33 ms。
- **head**：由 MediaPipe 的面部变换矩阵求 YXZ 欧拉角。不同摄像头/镜像设置下正负方向可能不同，接入游戏前请转头实测一次。
- **gaze**：虹膜中心相对眼角/眼睑的位置，是"眼睛在眼眶里往哪看"，不含头部朝向，也不是屏幕坐标。x 为正 = 虹膜偏向原始（未镜像）图像的右侧，y 为正 = 偏下。
- **eyes.perclos**：60 秒内眼睛闭合度 > 0.8 的帧比例，常用的疲劳指标。
- **hr**：POS 算法。需要人基本静止、光照稳定、正脸。对有周期性闪烁的光源（部分 LED/显示器）或周期性画面会给出错误但"看起来很自信"的读数。不是医疗设备。

## 游戏 → 感知端：命令

```json
{ "type": "cmd", "cmd": "calibrate" }   // 开始 3 秒中性基线校准（同按 C 键）
{ "type": "cmd", "cmd": "reset_hr" }    // 清空 rPPG 缓冲，重新采集
```

## Godot 4 接收示例（未在 Godot 中实测）

```gdscript
extends Node

var ws := WebSocketPeer.new()
var frame := {}

func _ready() -> void:
    ws.connect_to_url("ws://127.0.0.1:3000/?role=game")

func _process(_delta: float) -> void:
    ws.poll()
    if ws.get_ready_state() != WebSocketPeer.STATE_OPEN:
        return
    while ws.get_available_packet_count() > 0:
        var msg = JSON.parse_string(ws.get_packet().get_string_from_utf8())
        if msg is Dictionary and msg.get("type") == "bio.frame" and msg.get("face", {}).get("present", false):
            frame = msg
            for ev in msg.get("events", []):
                if ev.type == "au_transient":
                    print("transient ", ev.au)

func calibrate() -> void:
    ws.send_text(JSON.stringify({"type": "cmd", "cmd": "calibrate"}))
```
