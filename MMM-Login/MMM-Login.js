/* MMM-Login — full-screen overlay handled in JS
 * Place in: MagicMirror/modules/MMM-Login/MMM-Login.js
 */
Module.register("MMM-Login", {
  defaults: {
    apiBase: "http://xn--v69ak9glzv5va.kro.kr/mmapi",
    loginPath: "/login.php",
    verifyPath: "/verify.php",

    // UI/동작
    storageKey: "MM_USER_ID",     // 로그인 유지용 로컬 저장 키
    autoVerifyOnStart: true,      // 시작 시 저장된 ID 있으면 바로 통과
    usePages: true,               // MMM-pages 연동
    pageAfterLogin: 1,            // 로그인 후 이동할 페이지 index
    logoPath: "http://xn--v69ak9glzv5va.kro.kr/logo.png",
    logoWidth: 200,
    title: "Login",
    idPlaceholder: "ID",
    pwPlaceholder: "Password",
    loginBtnText: "Log in",

    // 깜빡임 방지용: 로그인 성공/유효 세션 시 오버레이 완전 제거
    removeOverlayOnLogin: true
  },

  start() {
    this.loggedIn = false;
    this.userId = null;
    this.overlayEl = null; // 전체 오버레이
    this.panelEl = null;   // 로그인 패널
    this.statusEl = null;  // 상태/에러 메시지
    this._didRoute = false;

    // 저장된 로그인 상태 사용
    const savedId = localStorage.getItem(this.config.storageKey);
    if (this.config.autoVerifyOnStart && savedId) {
      this.loggedIn = true;
      this.userId = savedId;
      this._broadcastLogin();
    }
  },

  getStyles() {
    // 폼 요소만 살짝 다듬는 최소 CSS (오버레이는 JS 인라인 스타일로 처리)
    return [this.file("MMM-Login.css")];
  },

  // 모듈 본체 DOM (로그인 패널은 오버레이에 들어가므로 여기선 비워도 됨)
  getDom() {
    const wrapper = document.createElement("div");
    wrapper.className = "mmm-login-wrapper";
    // 이미 로그인이면 아무것도 안보여주기
    if (this.loggedIn) wrapper.style.display = "none";
    return wrapper;
  },

  notificationReceived(n) {
    if (n === "DOM_OBJECTS_CREATED") {
      // 화면 생성 완료 직후 전체 오버레이를 body에 붙임
      this._ensureOverlay();
    }
  },

  /* ===== 내부 유틸 ===== */

  _ensureOverlay() {
    // 로그인된 상태이면서 제거 옵션이면 즉시 제거하고 끝
    if (this.loggedIn && this.config.removeOverlayOnLogin) {
      this._removeOverlay();
      return;
    }

    if (this.overlayEl) {
      this._syncOverlayVisibility();
      return;
    }

    // 1) 전체 오버레이(검정 배경)
    const ov = document.createElement("div");
    ov.id = "mmLoginOverlay";
    Object.assign(ov.style, {
      position: "fixed",
      inset: "0",
      background: "rgba(0,0,0,1)", // 완전 검정
      zIndex: "2147483647",        // 최상단
      display: this.loggedIn ? "none" : "flex",
      alignItems: "center",
      justifyContent: "center",
      pointerEvents: "auto",
      // 불필요한 페인트를 막아 깜빡임 최소화
      willChange: "auto",
      contain: "paint layout style"
    });

    // 2) 로그인 패널(중앙 카드)
    const panel = document.createElement("div");
    Object.assign(panel.style, {
      width: "360px",
      maxWidth: "92vw",
      background: "rgba(20,20,20,0.92)",
      borderRadius: "16px",
      padding: "24px",
      color: "#fff",
      boxShadow: "0 12px 40px rgba(0,0,0,.6)",
      fontFamily:
        'system-ui, -apple-system, "Noto Sans KR", "Segoe UI", Roboto, Arial, sans-serif'
    });

    // 로고
    if (this.config.logoPath) {
      const img = document.createElement("img");
      const isRemote = /^https?:\/\//i.test(this.config.logoPath);
      img.src = isRemote ? this.config.logoPath : this.file(this.config.logoPath);
      img.alt = "logo";
      img.style.display = "block";
      img.style.margin = "0 auto 16px auto";
      img.style.width = (this.config.logoWidth || 200) + "px";
      img.style.height = "auto";
      // 로고 로드 실패 시 모듈 기본 로고로 폴백
      img.onerror = () => { img.src = this.file("assets/logo.png"); };
      panel.appendChild(img);
    }

    // 타이틀
    const h = document.createElement("div");
    h.textContent = this.config.title || "Login";
    h.style.fontSize = "22px";
    h.style.fontWeight = "700";
    h.style.textAlign = "center";
    h.style.marginBottom = "14px";
    panel.appendChild(h);

    // 상태/에러 메시지
    const status = document.createElement("div");
    status.style.minHeight = "20px";
    status.style.textAlign = "center";
    status.style.color = "#ff6b6b";
    status.style.marginBottom = "8px";
    panel.appendChild(status);
    this.statusEl = status;

    // ID 입력
    const idInput = document.createElement("input");
    idInput.type = "text";
    idInput.placeholder = this.config.idPlaceholder || "ID";
    idInput.autocomplete = "username";
    idInput.className = "mmm-login-input";
    panel.appendChild(idInput);

    // PW 입력
    const pwInput = document.createElement("input");
    pwInput.type = "password";
    pwInput.placeholder = this.config.pwPlaceholder || "Password";
    pwInput.autocomplete = "current-password";
    pwInput.className = "mmm-login-input";
    pwInput.style.marginTop = "8px";
    panel.appendChild(pwInput);

    // 버튼
    const btn = document.createElement("button");
    btn.textContent = this.config.loginBtnText || "Log in";
    btn.className = "mmm-login-btn";
    btn.style.marginTop = "12px";
    panel.appendChild(btn);

    // 엔터키 submit
    [idInput, pwInput].forEach((el) =>
      el.addEventListener("keyup", (e) => {
        if (e.key === "Enter") this._tryLogin(idInput.value.trim(), pwInput.value);
      })
    );
    btn.addEventListener("click", () =>
      this._tryLogin(idInput.value.trim(), pwInput.value)
    );

    // 조립
    ov.appendChild(panel);
    document.body.appendChild(ov);

    this.overlayEl = ov;
    this.panelEl = panel;

    // 이미 로그인된 상태라면 즉시 숨김/제거
    if (this.loggedIn) {
      if (this.config.removeOverlayOnLogin) this._removeOverlay();
      else this._syncOverlayVisibility();
    }
  },

  _syncOverlayVisibility() {
    if (!this.overlayEl) return;
    this.overlayEl.style.display = this.loggedIn ? "none" : "flex";
  },

  _removeOverlay() {
    if (this.overlayEl && this.overlayEl.parentNode) {
      this.overlayEl.parentNode.removeChild(this.overlayEl);
    }
    this.overlayEl = null;
    this.panelEl = null;
    this.statusEl = null;
  },

  async _tryLogin(id, pw) {
    if (!id || !pw) {
      this._setStatus("Please enter ID & password.");
      return;
    }
    this._setStatus("Signing in…", "#9ecbff");

    // 서버에 form-urlencoded로 요청
    const url = (this.config.apiBase || "") + (this.config.loginPath || "/login.php");
    let ok = false, user = null;

    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ id, password: pw }).toString()
      });
      const json = await res.json().catch(() => ({}));
      ok = !!(json && (json.ok || json.token || json.user));
      user = json && json.user ? json.user : { id: id };
    } catch (e) {
      // 네트워크 임시 통과가 필요하면 아래 2줄 주석 해제
      // ok = true;
      // user = { id };
    }

    if (!ok) {
      this._setStatus("Invalid ID or password. Please try again.", "#ff6b6b");
      return;
    }

    // 성공 처리
    localStorage.setItem(this.config.storageKey, user.id || id);
    this.userId = user.id || id;
    this.loggedIn = true;
    this._setStatus("");

    // 오버레이 제거(깜빡임 근본 차단)
    if (this.config.removeOverlayOnLogin) this._removeOverlay();
    else this._syncOverlayVisibility();

    // 이 모듈 DOM도 안보이게
    const host = this.hidden ? null : this.dom;
    if (host) host.style.display = "none";

    // 로그인 브로드캐스트(양쪽 모두 발행하여 호환성 확보)
    this._broadcastLogin();

    // 중복 전환 방지 + 페이지 이동
    if (!this._didRoute && this.config.usePages && typeof this.config.pageAfterLogin === "number") {
      this._didRoute = true;
      this.sendNotification("PAUSE_ROTATION"); // 혹시 돌고 있었다면 정지 (MMM-pages)
      this.sendNotification("PAGE_CHANGED", this.config.pageAfterLogin); // 전환 (MMM-pages)
    }
  },

_broadcastLogin() {
  const payload = { id: this.userId };
  this.sendNotification("USER_LOGGED_IN", payload);
  this.sendNotification("MM_USER_CHANGED", payload);
  this.sendNotification("USER_LOGIN", { loginId: this.userId });  // ✅ 추가
},

  _setStatus(msg, color) {
    if (this.statusEl) {
      this.statusEl.textContent = msg || "";
      if (color) this.statusEl.style.color = color;
    }
  }
});
