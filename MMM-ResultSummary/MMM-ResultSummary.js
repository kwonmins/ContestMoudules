/* MMM-ResultSummary
 * - 다른 모듈(=MMM-Result)이 브로드캐스트하는 RESULT_DATA의 gpt_response를 받아
 * - 한 줄 요약(주의/습관/응원/일정)을 순환 표시한다.
 * - OpenAI 재호출은 선택(useOpenAI). 기본은 로컬 규칙 요약(키 불필요).
 */
Module.register("MMM-ResultSummary", {
  defaults: {
    storageKey: "MM_USER_ID",
    rotateInterval: 7000,   // 문구 전환
    fadeSpeed: 750,
    maxItems: 8,
    maxLen: 52,
    accentColor: "#ffebcd",
    showCategoryEmoji: true,

    // 선택: OpenAI 재요약 (원치 않으면 false)
    useOpenAI: false,
    openaiApiKey: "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",         // 하드코딩 가능. (개인 프로젝트면 여기에 넣어도 됨)
    openaiModel: "gpt-4o-mini"
  },

  start() {
    this.lines = ["결과 요약을 기다리는 중…"];
    this.idx = 0;
    this._rot = setInterval(() => {
      if (!this.lines.length) return;
      this.idx = (this.idx + 1) % this.lines.length;
      this.updateDom(this.config.fadeSpeed);
    }, this.config.rotateInterval);
  },

  getDom() {
    const wrap = document.createElement("div");
    wrap.style.textAlign = "center";
    wrap.style.fontSize = "28px";
    wrap.style.fontWeight = "800";
    wrap.style.color = this.config.accentColor;

    const text = this.lines[this.idx] || "데이터 없음";
    wrap.innerText = text;
    return wrap;
  },

  notificationReceived(notification, payload) {
    if (notification !== "RESULT_DATA") return;
    // RESULT_DATA: { ok, status, body, img_url, created_at, is_html }
    if (!payload || payload.status !== "done" || !payload.body) return;

    if (this.config.useOpenAI && this.config.openaiApiKey) {
      this._summarizeWithOpenAI(payload.body).then(lines => {
        this._setLines(lines);
      }).catch(err => {
        console.error("[MMM-ResultSummary] OpenAI summarize error:", err?.message||err);
        this._setLines(this._heuristicSummaries(payload.body));
      });
    } else {
      this._setLines(this._heuristicSummaries(payload.body));
    }
  },

  _setLines(items) {
    const clip = (s) => {
      s = (s || "").toString().trim();
      return s.length > this.config.maxLen ? s.slice(0, this.config.maxLen - 1) + "…" : s;
    };
    const emoji = (c) => {
      if (!this.config.showCategoryEmoji) return "";
      return ({ warning:"⚠️ ", habit:"💡 ", cheer:"💬 ", schedule:"🗓️ " }[c] || "");
    };
    // 우선순위: warning → habit → cheer → schedule
    const order = { warning:0, habit:1, cheer:2, schedule:3 };
    const sorted = (items||[]).slice().sort((a,b)=> (order[a.cat]??9)-(order[b.cat]??9));
    const lines  = sorted.slice(0, this.config.maxItems).map(x => emoji(x.cat) + clip(x.text));
    this.lines = lines.length ? lines : ["오늘 표시할 요약이 없습니다."];

    this.idx = 0;
    this.updateDom(this.config.fadeSpeed);
  },

  /* 간단 규칙(휴리스틱) 요약: 키 없이 동작 */
  _heuristicSummaries(text) {
    const s = (text||"").replace(/\*\*.+?\*\*/g,"").replace(/\n+/g," ").trim();

    const items = [];

    // 1) warning
    const warnHits = [];
    const warnDict = [
      [/감기|기침|열|콧물/, "몸살 조심, 충분히 쉬기"],
      [/혈압|고혈압|나트륨|염분/, "염분 줄이기, 물 충분히"],
      [/두통|어지럼|피로/, "무리 금지, 수분 보충"],
      [/스트레스|불안|긴장/, "호흡 고르고 마음 진정"],
    ];
    warnDict.forEach(([re, out]) => { if (re.test(s)) warnHits.push(out); });
    if (warnHits.length) items.push({cat:"warning", text: warnHits[0]});

    // 2) habit (명령형/권유 표현 추출)
    const habit = [];
    const habitRules = [
      [/운동|걷기|스트레칭/, "가벼운 걷기 20분"],
      [/수면|잠|피곤/, "오늘은 7시간 숙면 목표"],
      [/물|수분/, "물 한 컵 더 마시기"],
      [/식단|식사|나트륨|짠|기름/, "담백한 한끼 선택"],
      [/명상|호흡/, "3분 심호흡으로 진정"]
    ];
    habitRules.forEach(([re, out]) => { if (re.test(s)) habit.push(out); });
    if (!habit.length) habit.push("오늘 한 가지 실천 정하기");
    items.push({cat:"habit", text: habit[0]});

    // 3) cheer
    const cheer = (/잘하고|성장|진전|응원|괜찮아/.test(s))
      ? "잘하고 있어요, 오늘도 차분히!"
      : "작게라도 해내면 충분해요!";
    items.push({cat:"cheer", text: cheer});

    // 4) schedule
    const sched = (/오늘|계획|약속|미팅|운동/.test(s))
      ? "오늘 계획, 한 줄로 적어보기"
      : "저녁 전 5분, 하루 정리";
    items.push({cat:"schedule", text: sched});

    return items;
  },

  /* 선택: OpenAI로 한 줄 권고문 생성 */
  async _summarizeWithOpenAI(text) {
    const body = {
      model: this.config.openaiModel,
      messages: [
        { role: "system", content: "한국어 코치. 경고/습관/응원/일정 한 줄 요약." },
        { role: "user", content:
`다음 리포트에서 오늘 보여줄 '한 줄 메시지'를 만들어 주세요.
카테고리:
- warning: 경고/주의 1문장
- habit: 오늘 실천 1문장
- cheer: 응원 1문장
- schedule: 일정/계획 1문장(있으면)
각 문장 6~18자, 친근하고 간결하게. JSON 배열만 반환.
형식: [{"cat":"warning","text":"..."}, ...]
본문:
${text}`
        }
      ],
      temperature: 0.4,
      max_tokens: 400
    };

    const resp = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${this.config.openaiApiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(body)
    });
    if (!resp.ok) {
      const t = await resp.text().catch(()=> "");
      throw new Error(`OpenAI API 실패 (${resp.status}) ${t}`);
    }
    const j = await resp.json();
    let arr;
    try {
      arr = JSON.parse(j?.choices?.[0]?.message?.content || "[]");
    } catch { arr = []; }
    // 안전 필터링
    const allow = new Set(["warning","habit","cheer","schedule"]);
    return (Array.isArray(arr) ? arr : []).filter(x => allow.has((x.cat||"").toLowerCase()) && x.text);
  }
});
