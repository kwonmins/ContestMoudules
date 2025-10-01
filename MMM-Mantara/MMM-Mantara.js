/* MMM-Mantara — 이미지 가운데 → 안내박스 → 설명박스 */
Module.register("MMM-Mantara", {
  defaults: {
    statusUrl: "http://xn--v69ak9glzv5va.kro.kr/mandala_status.php",
    storageKey: "MM_USER_ID",
    pollInterval: 5000,
    advanceAfterDoneMs: 15000,
    advanceAction: "increment",
    pageAfterDone: 4,
    enableTypewriter: false,
    typewriterSpeed: 18,
    autoScroll: true
  },

  start() {
    this.state = { status: "pending" };
    this._currentLoginId = null;
    this._lsTimer = null;
    this._advanceTimer = null;
    this._countTimer = null;
    this._countLeftMs = 0;
    this._activateScrollTimer = null;
    this._twTimer = null;
    this._watchLocalStorage();
  },

  stop() {
    this._clearAdvance();
    if (this._lsTimer) clearInterval(this._lsTimer);
    if (this._activateScrollTimer) clearTimeout(this._activateScrollTimer);
    if (this._twTimer) clearInterval(this._twTimer);
  },

  suspend() { this._clearAdvance(); },
  resume()  {},

  /* ===== helpers ===== */
  _clearAdvance() {
    if (this._advanceTimer) { clearTimeout(this._advanceTimer); this._advanceTimer = null; }
    if (this._countTimer)   { clearInterval(this._countTimer); this._countTimer = null; }
    this._countLeftMs = 0;
  },

  _scheduleAdvance(payload) {
    const hasImg = !!(payload && (payload.img_url || payload.imageBinUrl));
    if (!hasImg) return;
    if (this._advanceTimer) return;

    const delay = Math.max(0, Number(this.config.advanceAfterDoneMs || 15000));
    const endAt = Date.now() + delay;
    this._countLeftMs = delay;

    // ✅ 카운트다운 숫자만 갱신 (전체 re-render 금지)
    this._countTimer = setInterval(() => {
      this._countLeftMs = Math.max(0, endAt - Date.now());
      const root = document.getElementById(`mantara-${this.identifier}`);
      if (root) {
        const span = root.querySelector(".mantara-count");
        if (span) span.textContent = String(Math.ceil(this._countLeftMs / 1000));
      }
      if (this._countLeftMs <= 0) {
        clearInterval(this._countTimer);
        this._countTimer = null;
      }
    }, 250);

    // 실제 페이지 전환 예약
    this._advanceTimer = setTimeout(() => {
      this._advanceTimer = null;
      if (this.config.advanceAction === "page") {
        this.sendNotification("PAGE_CHANGED", Number(this.config.pageAfterDone || 0));
      } else {
        this.sendNotification("PAGE_INCREMENT");
      }
    }, delay);
  },

  _watchLocalStorage() {
    const check = () => {
      let id = null;
      try { id = window.localStorage.getItem(this.config.storageKey); } catch (e) {}
      if (!id) return;
      if (id !== this._currentLoginId) {
        this._currentLoginId = id;
        this._clearAdvance();
        this.state = { status: "pending" };
        this.updateDom(0);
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

  /* ===== view ===== */
  getStyles() { return [this.file("MMM-Mantara.css")]; },

  getDom() {
    const wrap = document.createElement("div");
    wrap.className = "mantara-wrap";
    wrap.id = `mantara-${this.identifier}`;            // ✅ 카운트 텍스트만 잡아 업데이트할 루트 id

    const card = document.createElement("div");
    card.className = "mantara-card animate-fadein";
    wrap.appendChild(card);

    const head = document.createElement("div");
    head.className = "mantara-header";
    head.innerText =
      this.state.status === "done"
        ? `완료: ${this.state.login_id || ""} · ${this.state.created_at || ""}`
        : "만다라를 그리는 중입니다…";
    card.appendChild(head);

    if (this.state.status !== "done") {
      const hint = document.createElement("div");
      hint.className = "mantara-hint";
      hint.innerText = "웹에서 전송하면 자동으로 결과가 표시되고, 잠시 후 다음 화면으로 넘어갑니다.";
      card.appendChild(hint);
      return wrap;
    }

    /* === 이미지 (가운데) === */
    if (this.state.img_url || this.state.imageBinUrl) {
      const img = document.createElement("img");
      img.className = "mantara-img animate-pop";
      img.setAttribute("referrerpolicy", "no-referrer");

      const abs = (u) => { if (!u) return null; try { return new URL(u, this.config.statusUrl).toString(); } catch { return u; } };
      const primary = abs(this.state.img_url);
      const bin     = abs(this.state.imageBinUrl);
      let tries = 0, triedBin = false;

      const load = (useBin=false) => {
        const src = useBin ? bin : primary;
        if (!src) return;
        const bust = (src.includes("?") ? "&" : "?") + "ts=" + Date.now();
        img.src = src + bust;
      };
      img.onerror = () => {
        tries++;
        if (tries <= 3) { setTimeout(() => load(false), 700); return; }
        if (!triedBin && bin) { triedBin = true; setTimeout(() => load(true), 0); return; }
        if (tries < 8) { setTimeout(() => load(false), 1200); return; }
        img.replaceWith(document.createTextNode("이미지를 불러오지 못했습니다."));
      };
      load(false);

      const imgWrap = document.createElement("div");
      imgWrap.className = "mantara-img-wrap";
      imgWrap.appendChild(img);
      card.appendChild(imgWrap);
    }

    /* === 안내박스 === */
    const notice = document.createElement("div");
    notice.className = "mantara-notice animate-fadein";
    const secs = Math.ceil(this._countLeftMs / 1000);
    notice.innerHTML = `
      <div class="notice-title">오늘 미션을 모두 완료하셨습니다. 좋은하루 보내세요^_^</div>
      <div class="notice-body">분석 결과가 표시되었어요. 웹에서 만타라결과를 다시볼 수 있습니다. <span class="mantara-count animate-pulse">${isFinite(secs) ? secs : 15}</span>초 후 종료됨.</div>
    `;
    card.appendChild(notice);

    /* === 설명박스 === */
    const box = document.createElement("div");
    box.className = "mantara-textbox animate-fadein-late";
    card.appendChild(box);

    const scroll = document.createElement("div");
    scroll.className = "mantara-scroll";
    box.appendChild(scroll);

    const inner = document.createElement("div");
    inner.className = "mantara-scroll-inner animate-fadein-later";
    scroll.appendChild(inner);

    const fullTextRaw = this.state.gpt_response || "(설명 없음)";
    const fullText = String(fullTextRaw).replace(/\\n/g, "\n");

    // 타이핑 효과(선택)
    if (this._twTimer) clearInterval(this._twTimer);
    if (this.config.enableTypewriter) {
      inner.textContent = "";
      let i = 0;
      const step = Math.max(1, Number(this.config.typewriterSpeed) || 18);
      this._twTimer = setInterval(() => {
        inner.textContent += fullText.charAt(i++);
        if (i >= fullText.length) {
          clearInterval(this._twTimer);
          this._twTimer = null;
          if (this.config.autoScroll) {
            if (this._activateScrollTimer) clearTimeout(this._activateScrollTimer);
            this._activateScrollTimer = setTimeout(() => this._activateAutoScroll(scroll), 300);
          }
        }
      }, step);
    } else {
      inner.textContent = fullText;
      if (this.config.autoScroll) {
        if (this._activateScrollTimer) clearTimeout(this._activateScrollTimer);
        this._activateScrollTimer = setTimeout(() => this._activateAutoScroll(scroll), 80);
      }
    }

    return wrap;
  },

  /* 긴 글 자동 슬라이드 */
  _activateAutoScroll(scrollEl) {
    if (!scrollEl) return;
    const step = 1, interval = 30, hold = 1200;
    const max = scrollEl.scrollHeight - scrollEl.clientHeight;
    if (max <= 0) return;

    let dir = 1, timer = null;
    const tick = () => {
      scrollEl.scrollTop += dir * step;
      const top = scrollEl.scrollTop;
      if (top <= 0) { dir = 1; clearInterval(timer); setTimeout(() => (timer = setInterval(tick, interval)), hold); }
      else if (top >= max) { dir = -1; clearInterval(timer); setTimeout(() => (timer = setInterval(tick, interval)), hold); }
    };
    timer = setInterval(tick, interval);
  },

  /* ===== socket ===== */
  socketNotificationReceived(noti, payload) {
    if (noti !== "MANTARA_DATA") return;

    if (!payload || payload.ok === false) {
      this._clearAdvance();
      this.state = { status: "pending" };
    } else if (payload.status === "done") {
      this.state = Object.assign({}, payload, { status: "done" });
      this._scheduleAdvance(payload);  // 15초 뒤 이동 예약
    } else {
      this._clearAdvance();
      this.state = { status: "pending" };
    }
    // 👍 상태 바뀔 때만 전체 렌더 (카운트다운 동안엔 안 함)
    this.updateDom(0);
  }
});
