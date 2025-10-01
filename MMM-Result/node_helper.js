const NodeHelper = require("node_helper");
const mysql = require("mysql2/promise");
// Node 18+는 fetch 내장 (Node 16이면 아래 주석 해제 + npm i node-fetch@2)
// const fetch = require("node-fetch");

/** ★ 하드코딩 OpenAI 키 (개인 프로젝트 전용) */
const OPENAI_KEY = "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";

module.exports = NodeHelper.create({
  start() {
    this.config = null;
    this.cache = {
      lastHash: null,
      lastResult: null,
      lastImg: null,
      lastReadyTs: null   // 결과가 “준비 완료”된 시각(ISO)
    };
    console.log("[MMM-Result] node_helper started");
  },

  socketNotificationReceived(noti, payload) {
    if (noti === "RESULT_INIT") {
      // 설정 반영
      this.config = Object.assign({
        actioncoachMin: { clap: 5, head_tap: 6, head_turn: 6 }
      }, payload || {});

      // ✅ 최초 1회만 생성/전송 (반복 폴링 제거)
      this._tick().catch(e => {
        console.error("[MMM-Result] tick error:", e?.message || e);
        this.sendSocketNotification("RESULT_DATA", { ok: true, status: "pending" });
      });
    }
  },

  async _tick() {
    if (!this.config || !this.config.login_id) throw new Error("login_id 없음");

    // 오늘자 번들 읽기
    const bundle = await this._readTodayBundle();   // { mandala, headtap, diary }
    const hash = this._hashBundle(bundle);          // 최신 id/날짜 기반 해시

    let text, imgUrl, readyTs;

    if (hash !== this.cache.lastHash || !this.cache.lastResult) {
      // ★ 항상 '새로운' 종합 리포트 생성 (mandala.gpt_response는 참고만)
      const out = await this._genCombinedReport(bundle);
      text = out.text;
      imgUrl = out.img_url || bundle.mandala?.img_url || null;

      // DB 업서트
      await this._saveToHealthReports(this.config.login_id, text);

      // 캐시 갱신
      this.cache.lastHash     = hash;
      this.cache.lastResult   = text;
      this.cache.lastImg      = imgUrl;
      this.cache.lastReadyTs  = new Date().toISOString(); // ✅ 결과 준비 시각
      readyTs = this.cache.lastReadyTs;
    } else {
      // 생성된 결과가 이미 있다면 그걸 재사용(다시 GPT 호출하지 않음)
      text    = this.cache.lastResult || "";
      imgUrl  = this.cache.lastImg || bundle.mandala?.img_url || null;
      readyTs = this.cache.lastReadyTs || new Date().toISOString();
    }

    this.sendSocketNotification("RESULT_DATA", {
      ok: true,
      status: "done",
      created_at: new Date().toLocaleString("ko-KR"),
      is_html: !!this.config.outputHTML,
      body: text,
      img_url: imgUrl,
      result_ready_ts: readyTs // ✅ 프론트 카운트다운 기준시각
    });
  },

  /** 오늘자 번들 읽기 */
  async _readTodayBundle() {
    const {
      dbHost = "211.110.140.202",
      dbName = "cbnu2025",
      dbUser = "cbnu2025",
      dbPass = "cbnu2025@",
      login_id
    } = this.config;

    const conn = await mysql.createConnection({
      host: dbHost, user: dbUser, password: dbPass,
      database: dbName, charset: "utf8mb4"
    });

    // 만다라
    const [mandalaToday] = await conn.execute(
      `SELECT id, img_url, gpt_response, created_at
         FROM mandala
        WHERE login_id = ?
          AND DATE(created_at) = CURDATE()
        ORDER BY id DESC LIMIT 1`, [login_id]);
    let mandala = mandalaToday?.[0];
    if (!mandala) {
      const [mandalaAny] = await conn.execute(
        `SELECT id, img_url, gpt_response, created_at
           FROM mandala
          WHERE login_id = ?
          ORDER BY id DESC LIMIT 1`, [login_id]);
      mandala = mandalaAny?.[0] || null;
    }

    // 액션코치
    const [headToday] = await conn.execute(
      `SELECT id, clap_count, head_tap_count, head_turn_count, target_count, created_at, completed_at
         FROM headtap_missions
        WHERE login_id = ?
          AND DATE(created_at) = CURDATE()
        ORDER BY id DESC LIMIT 1`, [login_id]);
    let headtap = headToday?.[0];
    if (!headtap) {
      const [headAny] = await conn.execute(
        `SELECT id, clap_count, head_tap_count, head_turn_count, target_count, created_at, completed_at
           FROM headtap_missions
          WHERE login_id = ?
          ORDER BY id DESC LIMIT 1`, [login_id]);
      headtap = headAny?.[0] || null;
    }

    // 일기
    const [diaryRows] = await conn.execute(
      `SELECT id, input_text, diary_text, entry_date, created_at
         FROM diary_entries
        WHERE login_id = ?
          AND DATE(entry_date) = CURDATE()
        ORDER BY id DESC LIMIT 1`, [login_id]);
    const diary = diaryRows?.[0] || null;

    await conn.end();

    return { mandala, headtap, diary };
  },

  /** 종합 리포트 생성(GPT) */
  async _genCombinedReport(bundle) {
    const model = this.config.openaiModel || "gpt-4o-mini";
    const apiKey = OPENAI_KEY;
    if (!apiKey) throw new Error("하드코딩 OpenAI 키가 비어있음");

    const thresholds = Object.assign(
      { clap: 5, head_tap: 6, head_turn: 6 },
      this.config.actioncoachMin || {}
    );

    const mandala = bundle.mandala || {};
    const headtap = bundle.headtap || {};
    const diary   = bundle.diary   || {};

    const input = {
      mandala: {
        img_url: mandala?.img_url || null,
        mandala_gpt_hint: mandala?.gpt_response || null,  // 참고 설명(복붙 금지)
        created_at: mandala?.created_at || null
      },
      actioncoach: {
        clap_count: Number(headtap?.clap_count ?? 0),
        head_tap_count: Number(headtap?.head_tap_count ?? 0),
        head_turn_count: Number(headtap?.head_turn_count ?? 0),
        target_count: Number(headtap?.target_count ?? 0),
        created_at: headtap?.created_at || null,
        thresholds
      },
      diary: {
        input_text: diary?.input_text || null,
        diary_text: diary?.diary_text || null,
        entry_date: diary?.entry_date || null
      }
    };

    const prompt = `
당신은 한국어로 코칭하는 건강 라이프코치입니다.
아래 JSON의 세 데이터를 모두 반영하여 **새로운 종합 리포트**를 작성하세요. (어느 한 소스의 문장을 그대로 재사용/복붙하지 마세요.)
- mandala.mandala_gpt_hint 는 '참고 설명'일 뿐, 그대로 인용/복사 금지.
- actioncoach는 thresholds와 비교해 부족하면 해당 부위 중심의 짧고 명확한 생활 권고문을 포함.
- diary의 계획/식단/감정 등을 반영해 '오늘 주의/격려/실천' 3가지 항목을 만들어라.
- 톤: 차분, 구체, 의료진단/치료 표현 금지.
- 길이: 400~650자.
- 마지막 줄에 **오늘의 한 줄:** 로 1문장 요약(굵게) 마무리.
데이터(JSON):
${JSON.stringify(input, null, 2)}
`.trim();

    const body = {
      model,
      messages: [
        { role: "system", content: "한국어 건강 라이프코치. 과장 금지, 실천 가능한 조언 위주." },
        { role: "user", content: prompt }
      ],
      temperature: 0.35,
      max_tokens: 900
    };

    const resp = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${apiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(body)
    });
    if (!resp.ok) {
      const t = await resp.text().catch(() => "");
      throw new Error(`OpenAI API 실패 (${resp.status}) ${t}`);
    }
    const j = await resp.json();
    const text = j?.choices?.[0]?.message?.content || "";

    const img_url = input.mandala.img_url || null;
    return { text, img_url };
  },

  /** 오늘 health_reports 업서트 */
  async _saveToHealthReports(login_id, gptText) {
    const {
      dbHost = "211.110.140.202",
      dbName = "cbnu2025",
      dbUser = "cbnu2025",
      dbPass = "cbnu2025@"
    } = this.config;

    const conn = await mysql.createConnection({
      host: dbHost, user: dbUser, password: dbPass, database: dbName, charset: "utf8mb4"
    });

    const [exist] = await conn.execute(
      `SELECT id FROM health_reports WHERE login_id = ? AND report_date = CURDATE() LIMIT 1`,
      [login_id]
    );

    if (exist && exist.length > 0) {
      await conn.execute(
        `UPDATE health_reports
            SET gpt_response = ?, today_created_at = NOW()
          WHERE id = ?`,
        [gptText, exist[0].id]
      );
    } else {
      await conn.execute(
        `INSERT INTO health_reports (login_id, report_date, today_created_at, gpt_response)
         VALUES (?, CURDATE(), NOW(), ?)`,
        [login_id, gptText]
      );
    }
    await conn.end();
  },

  /** 번들의 최신 id/날짜를 기반으로 캐시 키 생성 */
  _hashBundle(b) {
    const key = JSON.stringify({
      m: b?.mandala ? { id: b.mandala.id, at: b.mandala.created_at } : null,
      h: b?.headtap ? { id: b.headtap.id, at: b.headtap.created_at, c: b.headtap.completed_at } : null,
      d: b?.diary   ? { id: b.diary.id, at: b.diary.created_at, de: b.diary.entry_date } : null,
      thr: this.config.actioncoachMin
    });
    // FNV-1a
    let h = 0x811c9dc5;
    for (let i = 0; i < key.length; i++) {
      h ^= key.charCodeAt(i);
      h = (h + ((h<<1)+(h<<4)+(h<<7)+(h<<8)+(h<<24))) >>> 0;
    }
    return h.toString(16);
  }
});
