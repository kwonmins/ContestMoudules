/* NodeHelper for MMM-AIQuestionnaire */
const NodeHelper = require("node_helper");
const fetch = require("node-fetch");

module.exports = NodeHelper.create({
  async socketNotificationReceived(n, p) {
    try {
      if (n === "AIQ_GENERATE") {
        const res = await this._generate(p);
        this.sendSocketNotification("AIQ_READY", res);
      } else if (n === "AIQ_SAVE") {
        const saved = await this._save(p);
        this.sendSocketNotification("AIQ_SAVED", saved);
      }
    } catch (err) {
      this.sendSocketNotification("AIQ_ERROR", { message: err.message });
    }
  },

  async _generate(cfg) {
    const { userId, apiBase, diaryEndpoint, mantraEndpoint, sections, openai } = cfg;

    // 1) 오늘 일기 + 만트라 심리결과 가져오기
    const qs = `user_id=${encodeURIComponent(userId)}`;
    const [diary, mantra] = await Promise.all([
      this._getJSON(`${apiBase}${diaryEndpoint}?${qs}`),
      this._getJSON(`${apiBase}${mantraEndpoint}?${qs}`)
    ]);

    const date_ymd = (diary && diary.date) || this._todayYMD();
    const diaryText = (diary && (diary.text || diary.content || diary.summary)) || "";
    const mantraText = (mantra && (mantra.result || mantra.text || mantra.summary)) || "";

    // 2) OpenAI 프롬프트 (엄격한 JSON 스키마)
    const schema = {
      type: "object",
      properties: {
        ai_version: { type: "string" },
        date_ymd: { type: "string" },
        sections: {
          type: "array",
          items: {
            type: "object",
            properties: {
              key: { type: "string" },
              title: { type: "string" },
              questions: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    id: { type: "string" },
                    text: { type: "string" }
                  },
                  required: ["id","text"]
                }
              }
            },
            required: ["key","title","questions"]
          }
        },
        summary: { type: "string" },
        red_flags: { type: "array", items: { type: "string" } }
      },
      required: ["ai_version","date_ymd","sections","summary","red_flags"]
    };

    const sys = `You are a clinical screening assistant. Generate a SHORT, respectful questionnaire.
- Output Korean language.
- Use Likert 1~5 scale (1=매우 나쁨/전혀 아님, 5=매우 좋음/매우 자주).
- Provide 5 sections max from keys: mood, sleep, appetite, cognition, activity.
- 2~3 questions per section. Keep questions simple and senior-friendly.
- Summarize key concerns in <= 120 chars.
- red_flags should be brief bullet-like phrases.`;

    const usr = `오늘의 일기: """${diaryText}"""
만트라(심리결과): """${mantraText}"""
원하는 섹션 키: ${JSON.stringify(sections)}
날짜: ${date_ymd}
JSON 스키마에 맞춰 결과만 반환.`;

    const json = await this._callOpenAI(sys, usr, schema, openai);

    // 폼 구조 정리
    const form = {
      ai_version: json.ai_version || "v1",
      date_ymd: json.date_ymd || date_ymd,
      sections: (json.sections || []).map(sec => ({
        key: sec.key,
        title: sec.title,
        questions: (sec.questions || []).map((q, idx) => ({
          id: `${sec.key}_${idx+1}`,
          text: q.text
        }))
      }))
    };

    return { form, summary: json.summary || "", redflags: json.red_flags || [] };
  },

  async _save({ apiBase, saveEndpoint, payload }) {
    const r = await fetch(`${apiBase}${saveEndpoint}`, {
      method: "POST",
      headers: { "Content-Type":"application/json" },
      body: JSON.stringify(payload)
    });
    if (!r.ok) throw new Error(`save failed: ${r.status}`);
    const data = await r.json().catch(() => ({}));
    return { ok: true, form: payload.questionnaire, resp: data };
  },

  async _getJSON(url) {
    const r = await fetch(url);
    if (!r.ok) return null;
    return r.json().catch(() => null);
  },

  async _callOpenAI(systemPrompt, userPrompt, jsonSchema, openaiCfg) {
    // OPENAI_API_KEY는 환경변수에서 읽음
    const apiKey = process.env[openaiCfg.apiKeyEnv];
    if (!apiKey) throw new Error(`Missing API key env: ${openaiCfg.apiKeyEnv}`);

    // OpenAI Responses API 스타일 (JSON 모드)
    const r = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${apiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model: openaiCfg.model,
        input: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt }
        ],
        response_format: { type: "json_schema", json_schema: { name:"AIMedForm", schema: jsonSchema, strict: true } },
        temperature: 0.3
      })
    });

    if (!r.ok) {
      const txt = await r.text();
      throw new Error(`OpenAI error ${r.status}: ${txt}`);
    }
    const data = await r.json();
    const out = data.output && data.output[0] && data.output[0].content && data.output[0].content[0] && data.output[0].content[0].text;
    if (!out) throw new Error("Invalid OpenAI response");
    return JSON.parse(out);
  },

  _todayYMD() {
    const d = new Date();
    const mm = String(d.getMonth()+1).padStart(2,"0");
    const dd = String(d.getDate()).padStart(2,"0");
    return `${d.getFullYear()}-${mm}-${dd}`;
  }
});
