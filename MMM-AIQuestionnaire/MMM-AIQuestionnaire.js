/* MagicMirror Module: MMM-AIQuestionnaire */
Module.register("MMM-AIQuestionnaire", {
  defaults: {
    userId: null,
    apiBase: "",
    diaryEndpoint: "/diary_today",
    mantraEndpoint: "/mantra_today",
    saveEndpoint: "/save_checkup",
    openai: { model: "gpt-4o-mini", apiKeyEnv: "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" },
    sections: ["mood","sleep","appetite","cognition","activity"],
    pollMinutes: 120,
    autoGenerateAtStart: true,
    showSummaryFirst: true
  },

  getStyles() { return [this.file("MMM-AIQuestionnaire.css")]; },

  start() {
    this.state = { loading: true, error: null, form: null, summary: null, redflags: [] };
    if (this.config.autoGenerateAtStart) this.generate();
    this.schedule();
  },

  schedule() {
    clearInterval(this._tmr);
    this._tmr = setInterval(() => this.generate(), this.config.pollMinutes * 60 * 1000);
  },

  getDom() {
    const root = document.createElement("div");
    root.className = "mmm-aiq";

    if (this.state.loading) {
      root.innerHTML = `<div class="aiq-card dimmed">문진표를 준비 중...</div>`;
      return root;
    }
    if (this.state.error) {
      root.innerHTML = `<div class="aiq-card error">오류: ${this.state.error}</div>`;
      return root;
    }
    if (!this.state.form) {
      root.innerHTML = `<div class="aiq-card dimmed">문진표가 없습니다.</div>`;
      return root;
    }

    // 요약/레드플래그 박스
    if (this.config.showSummaryFirst) {
      root.appendChild(this._summaryBox());
    }

    // 문진표 렌더링
    const formEl = document.createElement("form");
    formEl.className = "aiq-form";
    formEl.addEventListener("submit", (e) => this._onSubmit(e));

    // 섹션별 카드
    this.state.form.sections.forEach((sec) => {
      const card = document.createElement("div");
      card.className = "aiq-card";

      const title = document.createElement("div");
      title.className = "aiq-sec-title";
      title.textContent = sec.title;
      card.appendChild(title);

      sec.questions.forEach((q) => {
        const row = document.createElement("div");
        row.className = "aiq-qrow";
        const label = document.createElement("label");
        label.className = "aiq-qlabel";
        label.textContent = q.text;
        row.appendChild(label);

        const opts = document.createElement("div");
        opts.className = "aiq-opts";
        ["1","2","3","4","5"].forEach((v) => {
          const id = `q_${q.id}_${v}`;
          const wrap = document.createElement("div");
          wrap.className = "aiq-opt";
          const input = document.createElement("input");
          input.type = "radio";
          input.name = `q_${q.id}`;
          input.id = id;
          input.value = v;
          input.required = true;
          const lab = document.createElement("label");
          lab.setAttribute("for", id);
          lab.textContent = v;
          wrap.appendChild(input);
          wrap.appendChild(lab);
          opts.appendChild(wrap);
        });
        row.appendChild(opts);
        card.appendChild(row);
      });

      formEl.appendChild(card);
    });

    // 제출 버튼
    const actions = document.createElement("div");
    actions.className = "aiq-actions";
    const btn = document.createElement("button");
    btn.type = "submit";
    btn.className = "aiq-btn";
    btn.textContent = "제출하기";
    actions.appendChild(btn);
    formEl.appendChild(actions);

    root.appendChild(formEl);

    // 요약/레드플래그를 아래에도 표시하고 싶다면:
    // if (!this.config.showSummaryFirst) root.appendChild(this._summaryBox());

    return root;
  },

  _summaryBox() {
    const box = document.createElement("div");
    box.className = "aiq-card aiq-summary";
    const h = document.createElement("div");
    h.className = "aiq-sec-title";
    h.textContent = "AI 요약 & 주의 신호";
    box.appendChild(h);

    const sum = document.createElement("div");
    sum.className = "aiq-summary-text";
    sum.textContent = this.state.summary || "요약 정보 없음";
    box.appendChild(sum);

    if (this.state.redflags && this.state.redflags.length) {
      const rfTitle = document.createElement("div");
      rfTitle.className = "aiq-red-title";
      rfTitle.textContent = "?? 주의 신호";
      box.appendChild(rfTitle);

      const ul = document.createElement("ul");
      ul.className = "aiq-red-list";
      this.state.redflags.forEach((r) => {
        const li = document.createElement("li");
        li.textContent = r;
        ul.appendChild(li);
      });
      box.appendChild(ul);
    }
    return box;
  },

  _onSubmit(e) {
    e.preventDefault();
    const fd = new FormData(e.target);
    const responses = {};
    for (const [k,v] of fd.entries()) responses[k] = Number(v);

    const payload = {
      userId: this.config.userId,
      date_ymd: this.state.form.date_ymd,
      ai_version: this.state.form.ai_version,
      ai_summary: this.state.summary,
      ai_redflags: this.state.redflags,
      questionnaire: this.state.form, // 백업 저장
      responses
    };
    this.sendSocketNotification("AIQ_SAVE", {
      apiBase: this.config.apiBase,
      saveEndpoint: this.config.saveEndpoint,
      payload
    });

    // 즉시 UX 피드백
    this.state.loading = true;
    this.updateDom();
  },

  generate() {
    this.state.loading = true;
    this.state.error = null;
    this.updateDom();

    this.sendSocketNotification("AIQ_GENERATE", {
      userId: this.config.userId,
      apiBase: this.config.apiBase,
      diaryEndpoint: this.config.diaryEndpoint,
      mantraEndpoint: this.config.mantraEndpoint,
      sections: this.config.sections,
      openai: this.config.openai
    });
  },

  socketNotificationReceived(n, p) {
    if (n === "AIQ_READY") {
      this.state.loading = false;
      this.state.error = null;
      this.state.form = p.form;
      this.state.summary = p.summary;
      this.state.redflags = p.redflags || [];
      this.updateDom();
    } else if (n === "AIQ_ERROR") {
      this.state.loading = false;
      this.state.error = p.message || "알 수 없는 오류";
      this.updateDom();
    } else if (n === "AIQ_SAVED") {
      this.state.loading = false;
      this.state.error = null;
      // 간단한 완료 메시지
      this.state.form = p.form || this.state.form;
      this.updateDom();
    }
  }
});
