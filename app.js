/* =================================================================
   app.js — 앱 컨트롤러 & 씬 프레임워크

   · 씬(콘텐츠)들은 각자 js/scenes/*.js 에서 HEAL.register(...) 로 등록
   · 카드 메뉴를 자동 생성하고, 카드 선택 시 씬을 열고 닫음
   · 캔버스 준비 / 렌더 루프 / 리사이즈 같은 공통 기능을 헬퍼로 제공
   ================================================================= */
(function () {
  "use strict";

  const HEAL = (window.HEAL = window.HEAL || {});
  HEAL.scenes = [];
  HEAL.register = function (scene) { HEAL.scenes.push(scene); };

  // 움직임 최소화 선호 여부 (씬 애니메이션 완화에 사용)
  HEAL.reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* ---------------------------------------------------------------
     공통 헬퍼 : 씬이 손쉽게 캔버스를 얻고 렌더 루프를 돌리도록 지원
     --------------------------------------------------------------- */
  HEAL.helpers = {
    /* 컨테이너에 딱 맞는 캔버스 + 고해상도(DPR) 대응 + 리사이즈 자동 처리 */
    makeCanvas(root) {
      const canvas = document.createElement("canvas");
      root.appendChild(canvas);
      const ctx = canvas.getContext("2d");
      const state = { w: 0, h: 0, dpr: 1 };

      function resize() {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const w = root.clientWidth;
        const h = root.clientHeight;
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
        canvas.style.width = w + "px";
        canvas.style.height = h + "px";
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        state.w = w; state.h = h; state.dpr = dpr;
      }
      resize();
      window.addEventListener("resize", resize);
      return {
        canvas, ctx, state,
        destroy() { window.removeEventListener("resize", resize); },
      };
    },

    /* requestAnimationFrame 루프. dt(초)를 콜백에 전달. stop() 반환 */
    loop(fn) {
      let raf = 0, last = performance.now(), running = true;
      function frame(now) {
        if (!running) return;
        let dt = (now - last) / 1000;
        last = now;
        if (dt > 0.05) dt = 0.05;   // 탭 비활성 등으로 큰 점프 방지
        fn(dt, now / 1000);
        raf = requestAnimationFrame(frame);
      }
      raf = requestAnimationFrame(frame);
      return function stop() { running = false; cancelAnimationFrame(raf); };
    },

    /* 포인터(마우스+터치) 위치를 root 좌표계로 정규화해 콜백 */
    pointer(root, handlers) {
      function pos(e) {
        const r = root.getBoundingClientRect();
        const p = e.touches ? e.touches[0] : e;
        return { x: p.clientX - r.left, y: p.clientY - r.top };
      }
      const onDown = (e) => { handlers.down && handlers.down(pos(e), e); };
      const onMove = (e) => { handlers.move && handlers.move(pos(e), e); };
      const onUp = (e) => { handlers.up && handlers.up(e); };

      root.addEventListener("pointerdown", onDown);
      root.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      return function destroy() {
        root.removeEventListener("pointerdown", onDown);
        root.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
      };
    },
  };

  /* ---------------------------------------------------------------
     DOM 참조
     --------------------------------------------------------------- */
  let el = {};
  let active = null;        // 현재 열린 씬의 컨트롤러(destroy 보유)
  let uiHideTimer = null;

  function cacheDom() {
    el.cards = document.getElementById("cards");
    el.stage = document.getElementById("scene-stage");
    el.root = document.getElementById("scene-root");
    el.title = document.getElementById("stage-title");
    el.hint = document.getElementById("scene-hint");
    el.back = document.getElementById("btn-back");
    el.mute = document.getElementById("btn-mute");
    el.volume = document.getElementById("volume");
  }

  /* ---------------------------------------------------------------
     카드 메뉴 생성
     --------------------------------------------------------------- */
  function buildCards() {
    const frag = document.createDocumentFragment();
    HEAL.scenes.forEach((s) => {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.className = "card";
      btn.type = "button";
      btn.setAttribute("aria-label", s.title + " — " + s.desc);
      btn.style.setProperty("--g1", s.colors[0]);
      btn.style.setProperty("--g2", s.colors[1]);
      btn.innerHTML =
        '<span class="card__art"></span>' +
        '<span class="card__emoji" aria-hidden="true">' + s.emoji + "</span>" +
        '<span class="card__text">' +
          '<span class="card__title">' + s.title + "</span>" +
          '<span class="card__desc">' + s.desc + "</span>" +
        "</span>";
      btn.addEventListener("click", () => openScene(s));
      li.appendChild(btn);
      frag.appendChild(li);
    });
    el.cards.appendChild(frag);
  }

  /* ---------------------------------------------------------------
     씬 열기 / 닫기
     --------------------------------------------------------------- */
  function openScene(scene) {
    // 오디오는 사용자 제스처(클릭) 직후이므로 여기서 깨어남
    HEAL.audio.playScene(scene.id);

    el.title.textContent = scene.emoji + "  " + scene.title;
    el.stage.classList.add("is-open");
    el.stage.setAttribute("aria-hidden", "false");
    el.root.innerHTML = "";
    document.body.style.overflow = "hidden";

    // 씬 초기화 → 컨트롤러(destroy 포함) 반환
    active = scene.init(el.root, HEAL.audio, HEAL.helpers) || {};

    // 안내 문구 잠깐 띄우기
    if (scene.hint) showHint(scene.hint);

    // UI 자동 흐려짐 시작
    armUiAutoHide();
    el.back.focus();
  }

  function closeScene() {
    if (!active) return;
    HEAL.audio.stop();
    el.stage.classList.remove("is-open");
    el.stage.setAttribute("aria-hidden", "true");
    el.stage.classList.remove("ui-hidden");
    document.body.style.overflow = "";
    clearTimeout(uiHideTimer);

    // 페이드아웃이 끝난 뒤 씬 자원 정리
    const toDestroy = active;
    active = null;
    setTimeout(() => {
      try { toDestroy.destroy && toDestroy.destroy(); } catch (e) {}
      el.root.innerHTML = "";
    }, 700);
  }

  function showHint(text) {
    el.hint.textContent = text;
    el.hint.classList.add("show");
    clearTimeout(showHint._t);
    showHint._t = setTimeout(() => el.hint.classList.remove("show"), 5200);
  }

  /* 잠시 조작이 없으면 상단 UI를 은은하게 흐려 몰입감을 높임
     (pointermove 리스너는 wireControls에서 한 번만 등록하고,
      여기서는 열릴 때마다 타이머만 다시 건다 — 리스너 누적 방지) */
  function resetUiHide() {
    el.stage.classList.remove("ui-hidden");
    clearTimeout(uiHideTimer);
    uiHideTimer = setTimeout(() => el.stage.classList.add("ui-hidden"), 4000);
  }
  function armUiAutoHide() { resetUiHide(); }

  /* ---------------------------------------------------------------
     전역 컨트롤 (나가기 / 음소거 / 볼륨 / 키보드)
     --------------------------------------------------------------- */
  function wireControls() {
    el.back.addEventListener("click", closeScene);

    // 상단 UI 자동 흐림: 포인터가 움직이면 다시 나타남 (한 번만 등록)
    el.stage.addEventListener("pointermove", resetUiHide);

    el.mute.addEventListener("click", () => {
      const muted = HEAL.audio.toggleMute();
      el.mute.setAttribute("aria-pressed", String(muted));
      el.mute.setAttribute("aria-label", muted ? "소리 켜기" : "소리 끄기");
    });

    el.volume.addEventListener("input", (e) => {
      HEAL.audio.setVolume(e.target.value / 100);
    });
    // 초기 볼륨 반영
    HEAL.audio._volume = el.volume.value / 100;

    // ESC 로 씬 나가기
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && el.stage.classList.contains("is-open")) closeScene();
    });

    // 랜딩의 부드러운 스크롤 버튼
    document.querySelectorAll("[data-scroll-to]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = document.getElementById(btn.dataset.scrollTo);
        if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    });
  }

  /* ---------------------------------------------------------------
     시작
     --------------------------------------------------------------- */
  HEAL.start = function () {
    cacheDom();
    buildCards();
    wireControls();
  };
})();
