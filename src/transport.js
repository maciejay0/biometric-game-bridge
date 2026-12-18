// 断线自动重连的 WebSocket 发送端，带发送限频和序号。
export class Transport {
  constructor(url, { sendHz = 60, onCommand = () => {}, onStatus = () => {} } = {}) {
    this.url = url;
    this.minGap = 1000 / sendHz;
    this.onCommand = onCommand;
    this.onStatus = onStatus;
    this.seq = 0;
    this.lastSend = -Infinity;
    this.retry = 0;
    this.connect();
  }

  connect() {
    this.onStatus("connecting");
    let ws;
    try {
      ws = new WebSocket(this.url);
    } catch (e) {
      return this.scheduleReconnect();
    }
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      this.onStatus("open");
    };
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg && msg.type === "cmd") this.onCommand(msg);
      } catch { /* 忽略非 JSON */ }
    };
    ws.onclose = () => {
      this.onStatus("closed");
      this.scheduleReconnect();
    };
    ws.onerror = () => ws.close();
  }

  scheduleReconnect() {
    const delay = Math.min(5000, 250 * 2 ** this.retry++);
    setTimeout(() => this.connect(), delay);
  }

  get open() {
    return this.ws && this.ws.readyState === WebSocket.OPEN;
  }

  /** 超过限频或缓冲积压时直接丢帧（实时数据宁可丢，也不要排队变旧） */
  send(tMs, payload, { force = false } = {}) {
    if (!this.open) return false;
    if (!force && tMs - this.lastSend < this.minGap) return false;
    if (!force && this.ws.bufferedAmount > 64 * 1024) return false;
    this.lastSend = tMs;
    payload.seq = ++this.seq;
    this.ws.send(JSON.stringify(payload));
    return true;
  }
}
