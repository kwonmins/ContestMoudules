/* MagicMirror Module: MMM-Mantara (poll via node_helper, with logs) */
Module.register("MMM-Mantara", {
  defaults: {
    statusUrl: "http://xn--v69ak9glzv5va.kro.kr/mandala_status.php",
    storageKey: "MM_USER_ID",
    pollInterval: 5000,
    maxWidth: "720px"
  },

  start() {
    this.state = { status: "pending", loading: true };
    this._currentLoginId = null;
    console.log("[MMM-Mantara] start");
    this._watchLocalStorage();
  },

  _watchLocalStorage() {
    const check = () => {
      let id = null;
      try { id = window.localStorage.getItem(this.config.storageKey); } catch (e) {
        console.error("[MMM-Mantara] localStorage error:", e);
      }
      if (!id) return;

      if (id !== this._currentLoginId) {
        console.log("[MMM-Mantara] Detected login_id change:", id);
        this._currentLoginId = id;
        this.state = { status: "pending", loading: true };
        this.updateDom(0);

        // node_helper에 폴링 시작 지시
        this.sendSocketNotification("MANTARA_INIT", {
          statusUrl: this.config.statusUrl,
          login_id: id,
          pollInterval: this.config.pollInterval
        });
      }
    };
    check();
    this._lsTimer = setInterval(check, 1000);
  },

  getDom() {
    const wrap = document.createElement("div");
    wrap.style.width = "100%";
    wrap.style.textAlign = "center";
    wrap.style.color = "#fff";

    const card = document.createElement("div");
    card.style.margin = "20px auto";
    card.style.maxWidth = this.config.maxWidth;
    card.style.background = "rgba(0,0,0,0.7)";
    card.style.borderRadius = "16px";
    card.style.padding = "16px";
    card.style.boxShadow = "0 10px 28px rgba(0,0,0,0.35)";

    if (this.state.status === "pending") {
      const title = document.createElement("div");
      title.style.fontSize = "20px";
      title.style.fontWeight = "700";
      title.style.marginBottom = "8px";
      title.innerText = "만다라를 그리는 중입니다…";
      card.appendChild(title);

      const hint = document.createElement("div");
      hint.style.opacity = "0.85";
      hint.style.fontSize = "14px";
      hint.innerText = "웹에서 전송하면 자동으로 결과가 표시됩니다.";
      card.appendChild(hint);

    } else if (this.state.status === "done") {
      const title = document.createElement("div");
      title.style.fontSize = "18px";
      title.style.fontWeight = "700";
      title.style.marginBottom = "10px";
      title.innerText = `완료: ${this.state.login_id} · ${this.state.created_at || ""}`;
      card.appendChild(title);

      // --- 이미지 (재시도 + 캐시버스터 + 바이너리 폴백) ---
      if (this.state.img_url) {
        const img = document.createElement("img");
        img.style.maxWidth = "100%";
        img.style.borderRadius = "12px";
        img.style.border = "1px solid rgba(255,255,255,0.15)";
        img.style.marginBottom = "10px";
        img.setAttribute("referrerpolicy", "no-referrer");

        // 상대경로면 절대경로로
        const abs = (u) => {
          if (!u) return null;
          try { return new URL(u, this.config.statusUrl).toString(); } catch { return u; }
        };
        const primary = abs(this.state.img_url);
        const bin = abs(this.state.imageBinUrl);

        let tries = 0;
        let triedBin = false;

        const load = (useBin = false) => {
          const src = useBin ? bin : primary;
          if (!src) return;
          const bust = (src.includes("?") ? "&" : "?") + "ts=" + Date.now(); // 캐시버스터
          const finalSrc = src + bust;
          console.log("[MMM-Mantara] image load try", tries + 1, useBin ? "(bin)" : "(primary)", finalSrc);
          img.src = finalSrc;
        };

        img.onerror = () => {
          tries++;
          // 1~3회: 정적 파일 다시 시도 (파일 쓰기/배포 지연 대비)
          if (tries <= 3) { setTimeout(() => load(false), 800); return; }
          // 그 다음: DB 바이너리 URL로 1회 폴백
          if (!triedBin && bin) { triedBin = true; setTimeout(() => load(true), 0); return; }
          // 추가 재시도(최대 8회까지)
          if (tries < 8) { setTimeout(() => load(false), 1200); return; }

          console.error("[MMM-Mantara] image load failed after retries:", primary, bin);
          const alt = document.createElement("div");
          alt.style.fontSize = "13px";
          alt.style.opacity = "0.8";
          alt.innerText = "이미지를 불러오지 못했습니다.";
          img.replaceWith(alt);
        };

        // 첫 시도
        load(false);
        card.appendChild(img);
      }

      if (this.state.gpt_response) {
        const txt = document.createElement("div");
        txt.style.textAlign = "left";
        txt.style.whiteSpace = "pre-wrap";
        txt.style.lineHeight = "1.45";
        txt.innerText = this.state.gpt_response;
        card.appendChild(txt);
      }
    }

    wrap.appendChild(card);
    return wrap;
  },

  socketNotificationReceived(noti, payload) {
    if (noti !== "MANTARA_DATA") return;

    // 수신 로그
    console.log("[MMM-Mantara] socket data:", payload);

    if (!payload || payload.ok === false) {
      this.state = { status: "pending" };
      console.log("[MMM-Mantara] => pending (server returned ok:false or empty)");
    } else if (payload.status === "done") {
      this.state = Object.assign({}, payload, { status: "done" });
      console.log("[MMM-Mantara] => done, id =", payload.id);
    } else {
      this.state = { status: "pending" };
      console.log("[MMM-Mantara] => pending (status not done)");
    }
    console.log("[MMM-Mantara] updateDom()");
    this.updateDom(0);
  }
});
