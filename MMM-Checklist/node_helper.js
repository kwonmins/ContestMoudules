const NodeHelper = require("node_helper");

module.exports = NodeHelper.create({
  start() {
    this.timer = null;
    this.config = null;
  },

  socketNotificationReceived(noti, payload) {
    if (noti === "CK_INIT") {
      if (!payload || !payload.login_id) {
        clearInterval(this.timer); this.timer = null; this.config = null; return;
      }
      this.config = payload;
      clearInterval(this.timer);
      this._tick(); // 즉시 1회
      this.timer = setInterval(() => this._tick(), this.config.pollInterval || 5000);
    }
  },

  async _tick() {
    try {
      const ts  = Date.now();
      const url = `${this.config.statusUrl}?login_id=${encodeURIComponent(this.config.login_id)}&ts=${ts}`;
      const r   = await fetch(url, { timeout: 7000 });
      const j   = await r.json();
      this.sendSocketNotification("CK_DATA", j);
    } catch (e) {
      // 실패 시에도 모듈은 "오늘 비어있음"처럼 보여주게 한다
      this.sendSocketNotification("CK_DATA", { ok:true, status:"empty", items:[] });
    }
  }
});
