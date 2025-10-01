/* MMM-ActionCoach.js — 이벤트 추종 + 타임아웃 1회 자동전환 + 안전한 페이징 */
Module.register("MMM-ActionCoach", {
  defaults: {
    title: "Action Coach",
    python: "/usr/bin/python3",
    scriptPath: null,
    args: ["--no-window", "--fps", "24", "--flip"],
    showIcons: true,
    debug: false,
    gifs: {
      "CLAP": "gifs/clap.gif",
      "HEAD TAP": "gifs/headtap.gif",
      "HEAD TURN": "gifs/headturn.gif"
    },
    storageKey: "MM_USER_ID",
    phaseDurationMs: 15000
  },

  _PHASES: ["CLAP","HEAD TAP","HEAD TURN"],

  start() {
    this.state = {
      phase: 0,
      counts: { CLAP:0, "HEAD TAP":0, "HEAD TURN":0 },
      measuring: false,
      measureEndAt: null,
      phaseRemainMs: null,
      advancedThisPhase: false
    };

    this.refs = {
      statusFill:null, statusText:null,
      timerFill:null, timerText:null,
      gifImg:null,
      countVals:{ CLAP:null, "HEAD TAP":null, "HEAD TURN":null }
    };

    this._ticker=null;
    this._pageSent=false;

    const key=this.config.storageKey||"MM_USER_ID"; let loginId="";
    try { loginId=(localStorage.getItem(key)||"").trim(); } catch(_){}
    if (loginId) this._startPython(loginId);

    this._ensureTicker();
  },

  _startPython(loginId){
    if (!this.config.scriptPath) return;
    this.sendSocketNotification("AC_START", {
      python:this.config.python, scriptPath:this.config.scriptPath, args:this.config.args, loginId,
      dbHost:this.config.dbHost, dbUser:this.config.dbUser, dbPass:this.config.dbPass,
      dbName:this.config.dbName, dbCharset:this.config.dbCharset, dbPort:this.config.dbPort
    });
  },

  getStyles(){ return ["MMM-ActionCoach.css"]; },

  _norm(s){ return String(s||"").toUpperCase().replace(/_/g," "); },

  _enterPhase(idx){
    if (idx >= this._PHASES.length) { this._finalizeOnce("done"); return; }
    this.state.phase = idx;
    this.state.measuring = false;
    this.state.measureEndAt = null;
    this.state.phaseRemainMs = null;
    this.state.advancedThisPhase = false;
    this.updateDom(0);
    this._updateBars(); this._updateGif(true); this._updateTimer(); this._updateCountsUI();
  },

  _startMeasureCountdown(deadlineSec){
    const durMs = Number.isFinite(deadlineSec) ? deadlineSec*1000 : (this.config.phaseDurationMs||15000);
    this.state.measuring = true;
    this.state.measureEndAt = Date.now() + durMs;
    this.state.phaseRemainMs = durMs;
    this._updateTimer();
  },

  _reliablePageChange(){
    if (this.hidden) return; // 보이지 않으면 금지
    const bump = () => { if (!this.hidden) this.sendNotification("PAGE_INCREMENT"); };
    bump(); setTimeout(bump, 600); setTimeout(bump, 1400);
  },

  _finalizeOnce(reason=""){
    if (this._pageSent) return;
    this._pageSent=true;
    if (this.config.debug) console.log("[AC] finalize:", reason);
    this._reliablePageChange();
  },

  _tickCore(){
    if (!this.state.measuring || !this.state.measureEndAt) return;
    const now=Date.now();
    const remain=this.state.measureEndAt - now;

    if (remain <= 0) {
      this.state.phaseRemainMs = 0;
      this.state.measuring = false;

      // 타임아웃 — 결과가 오지 않아도 1회 자동 전환
      if (!this.state.advancedThisPhase) {
        this.state.advancedThisPhase = true;
        if (this.state.phase >= 2) this._finalizeOnce("timeout-last-phase");
        else this._enterPhase(this.state.phase + 1);
      }
      this._updateTimer();
      return;
    }
    this.state.phaseRemainMs = remain;
    this._updateTimer();
  },

  _ensureTicker(){ if (!this._ticker) this._ticker=setInterval(()=>this._tickCore(), 120); },
  _stopTicker(){ if (this._ticker){ clearInterval(this._ticker); this._ticker=null; } },

  getDom(){
    const root=document.createElement("div"); root.className="ac-wrap";

    const title=document.createElement("div"); title.className="ac-title";
    title.innerText=this.config.title||"Action Coach"; root.appendChild(title);

    const status=document.createElement("div"); status.className="ac-status";
    const sFill=document.createElement("div"); sFill.className="ac-status-fill"; status.appendChild(sFill);
    const sText=document.createElement("div"); sText.className="ac-status-text"; status.appendChild(sText);
    root.appendChild(status); this.refs.statusFill=sFill; this.refs.statusText=sText;

    const info=document.createElement("div"); info.className="ac-info";
    info.innerHTML=`<div class="ac-info-title">15초 챌린지 (순서형)</div>
      <div class="ac-info-sub">각 단계는 <b>첫 감지부터 15초</b> 동안 카운트 · 현재: <b>${["박수치기","머리두드리기","고개돌리기","완료"][this.state.phase]||"완료"}</b></div>`;
    root.appendChild(info);

    const anim=document.createElement("div"); anim.className="ac-anim";
    const gif=document.createElement("img"); gif.alt="action"; anim.appendChild(gif);
    root.appendChild(anim); this.refs.gifImg=gif; this._updateGif(true);

    const timer=document.createElement("div"); timer.className="ac-timer-wrap";
    const track=document.createElement("div"); track.className="ac-timer-track";
    const fill=document.createElement("div"); fill.className="ac-timer-fill"; track.appendChild(fill);
    const tText=document.createElement("div"); tText.className="ac-timer-text";
    timer.appendChild(track); timer.appendChild(tText); root.appendChild(timer);
    this.refs.timerFill=fill; this.refs.timerText=tText;

    const row=document.createElement("div"); row.className="ac-row";
    row.appendChild(this._makeCard("CLAP","clap"));
    row.appendChild(this._makeCard("HEAD TAP","headtap"));
    row.appendChild(this._makeCard("HEAD TURN","headturn"));
    root.appendChild(row);

    this._updateBars(); this._updateTimer(); this._updateCountsUI();
    return root;
  },

  _makeCard(label, icon){
    const card=document.createElement("div"); card.className="ac-card";
    const order={ "CLAP":0, "HEAD TAP":1, "HEAD TURN":2 }[label];
    const phase=this.state.phase; if (order>phase) card.classList.add("dim"); if (order===phase) card.classList.add("focus");

    const img=document.createElement("img"); img.className="ac-icon"; img.src=this.file(`icons/${icon}.svg`);
    const t=document.createElement("div"); t.className="ac-text";
    const l=document.createElement("div"); l.className="ac-label"; l.textContent=label;
    const c=document.createElement("div"); c.className="ac-count";
    const v=document.createElement("span"); v.className="ac-count-val"; v.textContent=String(this.state.counts[label]||0);
    c.appendChild(v); t.appendChild(l); t.appendChild(c); card.appendChild(img); card.appendChild(t);
    this.refs.countVals[label]=v; return card;
  },

  _currentGifPath(){
    const p=this.state.phase, map=this.config.gifs||{};
    if (p===0) return this.file(map["CLAP"]||"");
    if (p===1) return this.file(map["HEAD TAP"]||"");
    if (p===2) return this.file(map["HEAD TURN"]||"");
    return "";
  },
  _updateGif(force=false){
    if (!this.refs.gifImg) return;
    const src=this._currentGifPath(); if (!src) return;
    if (force || this.refs.gifImg.src!==src){ this.refs.gifImg.src=""; setTimeout(()=>{ this.refs.gifImg.src=src; },0); }
  },

  _updateBars(){
    if (this.refs.statusFill){ const pct=Math.round(100*Math.min(3,this.state.phase)/3); this.refs.statusFill.style.width=`${pct}%`; }
    if (this.refs.statusText) this.refs.statusText.textContent=`${Math.min(3,this.state.phase)}/3`;
  },
  _updateTimer(){
    const dur=this.config.phaseDurationMs||15000;
    const measuring=this.state.measuring===true;
    const remain=(typeof this.state.phaseRemainMs==="number")?this.state.phaseRemainMs:dur;
    if (this.refs.timerFill){ const pct=measuring?Math.max(0,Math.min(1,remain/dur)):1; this.refs.timerFill.style.width=`${pct*100}%`; }
    if (this.refs.timerText){ this.refs.timerText.textContent=measuring?`남은 시간: ${(remain/1000).toFixed(1)}s`:`첫 감지 시 15초 카운트 시작 (대기)`; }
  },
  _updateCountsUI(){ for (const k of this._PHASES){ const r=this.refs.countVals[k]; if (r) r.textContent=String(this.state.counts[k]||0); } },

  /* --- backend events --- */
  socketNotificationReceived(n, p){
    if (n==="AC_LOG"){ if (this.config.debug) console.log("[AC_LOG]", p); return; }
    if (n!=="AC_UPDATE") return;

    const ev=this._norm(p.lastEvent);

    // 백엔드가 현재 phase를 명시하면 그것만 따른다
    if (Number.isInteger(p.phase)) {
      const idx=Math.max(0,Math.min(3,p.phase));
      if (idx!==this.state.phase){
        if (idx>=3){ this._finalizeOnce("backend-phase>=3"); return; }
        this._enterPhase(idx);
      }
    }

    // 명시적 NEXT STEP
    if (ev==="AC_NEXT_STEP"){
      if (Number.isInteger(p.phase)) this._enterPhase(p.phase);
      return;
    }

    // 카운트다운 시작
    if (ev==="AC_CHALLENGE_START"){ this._startMeasureCountdown(p.deadlineSec); }
    if (!this.state.measuring && this._PHASES.includes(ev) && ev===this._PHASES[this.state.phase]){
      this._startMeasureCountdown(p.deadlineSec);
    }

    // 결과 도착 — 1회만 전환
    if (ev==="AC_CHALLENGE_RESULT"){
      if (this.state.advancedThisPhase) return;
      this.state.advancedThisPhase = true;
      this.state.measuring = false;
      this.state.measureEndAt = null;
      if (this.state.phase >= 2 || (Number.isInteger(p.phase) && p.phase >= 3)) {
        this._finalizeOnce("last-phase-result");
        return;
      }
      this._enterPhase(this.state.phase + 1);
      return;
    }

    // DB 저장 완료 — 마지막 보강
    if (ev==="AC_SUMMARY"){ this._finalizeOnce("summary"); return; }

    // 현재 단계 이벤트만 카운트 반영
    if (this._PHASES.includes(ev) && ev===this._PHASES[this.state.phase]){
      const cur=this.state.counts[ev]||0;
      let fromCounts;
      if (p.counts && typeof p.counts==="object") fromCounts=p.counts[ev];
      if (Number.isFinite(fromCounts)) this.state.counts[ev]=Math.max(cur,fromCounts);
      else if (Number.isFinite(p.count)) this.state.counts[ev]=Math.max(cur,p.count);
      else this.state.counts[ev]=cur+1;
      this._updateCountsUI();
    }

    this._updateTimer();
  },

  suspend(){ this._stopTicker(); this.sendSocketNotification("AC_STOP"); },
  resume(){
    this._ensureTicker(); this._pageSent=false;
    const key=this.config.storageKey||"MM_USER_ID"; let loginId=""; try{ loginId=(localStorage.getItem(key)||"").trim(); }catch(_){}
    if (loginId) this._startPython(loginId);
  }
});
