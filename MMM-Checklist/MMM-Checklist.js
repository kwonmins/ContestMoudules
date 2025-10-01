Module.register("MMM-Checklist", {
  defaults: {
    statusUrl: "http://xn--v69ak9glzv5va.kro.kr/checklist_status.php",
    storageKey: "MM_USER_ID",  // 로그인 모듈이 저장한 키
    pollInterval: 5000,
    maxWidth: "700px",
    title: "오늘의 체크리스트"
  },

  start() {
    this.state = { status: "empty", items: [], date: "" };
    this._currentLoginId = null;
    this._watchLocalStorage();
  },

  _watchLocalStorage() {
    const check = () => {
      let id = null;
      try { id = window.localStorage.getItem(this.config.storageKey); } catch (_) {}
      if (!id) return;
      if (id !== this._currentLoginId) {
        this._currentLoginId = id;
        this.state = { status:"empty", items:[], date:"" };
        this.updateDom(0);
        this.sendSocketNotification("CK_INIT", {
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
    wrap.appendChild(card);

    const title = document.createElement("div");
    title.style.fontSize = "20px";
    title.style.fontWeight = "800";
    title.style.marginBottom = "10px";
    title.innerText = `${this.config.title}${this.state.date ? " · " + this.state.date : ""}`;
    card.appendChild(title);

    if (!this.state.items || this.state.items.length === 0) {
      const empty = document.createElement("div");
      empty.style.opacity = "0.85";
      empty.innerText = "오늘 체크리스트를 작성해 주세요.";
      card.appendChild(empty);
      return wrap;
    }

    const list = document.createElement("div");
    list.style.display = "flex";
    list.style.flexDirection = "column";
    list.style.gap = "8px";
    card.appendChild(list);

    this.state.items.forEach(it => {
      const row = document.createElement("div");
      row.style.display = "flex";
      row.style.alignItems = "center";
      row.style.justifyContent = "space-between";
      row.style.border = "1px solid rgba(255,255,255,0.15)";
      row.style.borderRadius = "12px";
      row.style.padding = "10px 12px";

      const label = document.createElement("div");
      label.style.textAlign = "left";
      label.style.flex = "1";
      label.style.whiteSpace = "pre-wrap";
      label.innerText = it.label;
      if (it.is_checked) {
        label.style.opacity = "0.8";
        label.style.textDecoration = "line-through";
      }

      const badge = document.createElement("div");
      badge.innerText = it.is_checked ? "완료" : "대기";
      badge.style.fontSize = "12px";
      badge.style.fontWeight = "800";
      badge.style.padding = "4px 8px";
      badge.style.borderRadius = "999px";
      badge.style.border = "1px solid rgba(255,255,255,0.2)";
      badge.style.background = it.is_checked ? "rgba(46,204,113,.15)" : "rgba(255,255,255,.06)";

      row.appendChild(label);
      row.appendChild(badge);
      list.appendChild(row);
    });

    return wrap;
  },

  socketNotificationReceived(noti, payload) {
    if (noti !== "CK_DATA") return;
    if (!payload || payload.ok === false) {
      this.state = { status: "empty", items: [], date: "" };
    } else if (payload.status === "ok") {
      this.state = { status: "ok", items: payload.items || [], date: payload.date || "" };
    } else {
      // empty
      this.state = { status: "empty", items: [], date: payload.date || "" };
    }
    this.updateDom(0);
  }
});
