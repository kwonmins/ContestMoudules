/* MagicMirror Module: MMM-UserTable
 * - /mmapi/get_table.php?table=...&user_id=... 호출
 */
Module.register("MMM-UserTable", {
  defaults: {
    apiBase: "http://노인거울.kro.kr/mmapi",
    table: "diary_entries",  // checklist_items/mandala 등으로 변경 가능
    pollSeconds: 60
  },

  start() {
    this.user = null;
    this.rows = [];
    try {
      const saved = localStorage.getItem("mm_user");
      if (saved) this.user = JSON.parse(saved);
    } catch(e){}

    if (this.user) this.fetchNow();
    this.schedule();
  },

  schedule() {
    clearInterval(this._tmr);
    this._tmr = setInterval(() => this.fetchNow(), this.config.pollSeconds * 1000);
  },

  getDom() {
    const root = document.createElement("div");
    root.className = "mmm-usertable";
    if (!this.user) { root.innerHTML = "<span class='dimmed'>로그인 필요</span>"; return root; }
    if (!this.rows.length) { root.innerHTML = "<span class='dimmed'>데이터 없음</span>"; return root; }

    const table = document.createElement("table");
    table.className = "small";
    const columns = Object.keys(this.rows[0] || {}).slice(0, 6);

    const thead = document.createElement("thead");
    const trh = document.createElement("tr");
    columns.forEach(k => {
      const th = document.createElement("th");
      th.textContent = k;
      trh.appendChild(th);
    });
    thead.appendChild(trh);
    table.appendChild(thead);

    const tb = document.createElement("tbody");
    this.rows.forEach(r => {
      const tr = document.createElement("tr");
      columns.forEach(k => {
        const td = document.createElement("td");
        td.textContent = r[k] == null ? "" : String(r[k]);
        tr.appendChild(td);
      });
      tb.appendChild(tr);
    });
    table.appendChild(tb);
    root.appendChild(table);
    return root;
  },

  async fetchNow() {
    if (!this.user) return;
    try {
      const base = this.config.apiBase.replace(/\/$/, "");
      const url = `${base}/get_table.php?table=${encodeURIComponent(this.config.table)}&user_id=${encodeURIComponent(this.user.id)}`;
      const res = await fetch(url, { cache: "no-store" });
      const j = await res.json();
      if (j && j.ok) {
        this.rows = j.rows || [];
      } else {
        this.rows = [];
      }
      this.updateDom(300);
    } catch (e) {
      // 네트워크 에러 시 조용히 실패
    }
  },

  notificationReceived(n, payload) {
    if (n === "MM_USER_CHANGED") {
      this.user = payload || null;
      this.fetchNow();
    }
  }
});
