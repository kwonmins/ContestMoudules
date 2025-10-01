/* MagicMirror Module: MMM-UserBadge */
Module.register("MMM-UserBadge", {
  defaults: {
    label: "·Î±×ÀÎ",
    showName: true
  },

  start() {
    this.user = null;
    try {
      const saved = localStorage.getItem("mm_user");
      if (saved) this.user = JSON.parse(saved);
    } catch(e){}
    this.updateDom();
  },

  getDom() {
    const root = document.createElement("div");
    root.className = "mmm-userbadge";
    if (!this.user) {
      root.innerHTML = `<span class="dimmed">${this.config.label}: (not logged in)</span>`;
      return root;
    }
    const id = this.user.id || "-";
    const name = this.user.name || "";
    root.innerHTML = this.config.showName
      ? `<span>${this.config.label}: <b>${id}</b> <span class="dimmed">(${name})</span></span>`
      : `<span>${this.config.label}: <b>${id}</b></span>`;
    return root;
  },

  notificationReceived(n, payload) {
    if (n === "MM_USER_CHANGED") {
      this.user = payload || null;
      try { localStorage.setItem("mm_user", JSON.stringify(this.user || {})); } catch(e){}
      this.updateDom(300);
    }
  },

  getStyles(){ return []; }
});
