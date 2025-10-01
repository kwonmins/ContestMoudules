/* node_helper.js — MMM-Mantara
 * - login_id 세션별로 statusUrl?uid=... 폴링
 * - done이면 이미지/텍스트를 프론트로 전달
 */

const NodeHelper = require("node_helper");
const { URL } = require("url");

module.exports = NodeHelper.create({
  start() {
    this.sessions = new Map(); // login_id -> { timer, lastId }
    console.log("[MMM-Mantara] node_helper started");
  },

  stop() {
    for (const s of this.sessions.values()) {
      clearInterval(s.timer);
    }
    this.sessions.clear();
  },

  socketNotificationReceived(noti, payload) {
    if (noti !== "MANTARA_INIT") return;

    const { statusUrl, login_id, pollInterval = 5000 } = payload || {};
    if (!statusUrl || !login_id) return;

    // 기존 세션 정리
    const old = this.sessions.get(login_id);
    if (old && old.timer) clearInterval(old.timer);

    const tick = async () => {
      try {
        const u = new URL(statusUrl);
        u.searchParams.set("uid", login_id);
        u.searchParams.set("ts", Date.now().toString()); // cache buster

        const res = await fetch(u.toString(), { method: "GET" });
        const txt = await res.text();

        let j = null;
        try { j = JSON.parse(txt); } catch (e) {
          console.error("[MMM-Mantara] JSON parse failed:", e);
          this.sendSocketNotification("MANTARA_DATA", { ok: false });
          return;
        }

        if (!j || j.ok === false) {
          this.sendSocketNotification("MANTARA_DATA", { ok: false });
          return;
        }

        const status = j.status || "pending";
        if (status !== "done") {
          this.sendSocketNotification("MANTARA_DATA", { ok: true, status: "pending" });
          return;
        }

        const newId = j.id || j.entryId || j.createdAt || `${login_id}-${j.imageUrl || ""}`;
        const s = this.sessions.get(login_id);
        if (s && s.lastId === newId) {
          // 같은 결과는 중복 전송하지 않음
          return;
        }

        // ★ 프론트 폴백용으로 imageBinUrl도 함께 전달
        this.sendSocketNotification("MANTARA_DATA", {
          ok: true,
          status: "done",
          id: newId,
          login_id,
          created_at: j.createdAt || null,
          img_url: j.imageUrl || j.imageBinUrl || null,
          imageBinUrl: j.imageBinUrl || null,
          gpt_response: j.text || null
        });

        if (s) s.lastId = newId;

      } catch (e) {
        console.error("[MMM-Mantara] fetch error:", e);
        this.sendSocketNotification("MANTARA_DATA", { ok: false });
      }
    };

    // 새 세션 시작
    const timer = setInterval(tick, Math.max(1000, Number(pollInterval)));
    this.sessions.set(login_id, { timer, lastId: null });
    // 즉시 1회 실행
    tick();
  }
});
