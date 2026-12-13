(() => {
  // --- Subtle click-to-copy email micro-interaction ---
  const copyEmailLink = document.querySelector('[data-copy-email]');
  if (copyEmailLink) {
    let copyTimer = null;
    copyEmailLink.addEventListener('click', (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      const addr = copyEmailLink.getAttribute('data-copy-email');
      if (!addr || !navigator.clipboard || !navigator.clipboard.writeText) return;
      e.preventDefault();
      navigator.clipboard.writeText(addr).then(
        () => {
          clearTimeout(copyTimer);
          copyEmailLink.textContent = 'Copied';
          copyEmailLink.classList.add('is-copied');
          copyTimer = setTimeout(() => {
            copyEmailLink.textContent = 'Email';
            copyEmailLink.classList.remove('is-copied');
          }, 1400);
        },
        () => {
          window.location.href = `mailto:${addr}`;
        }
      );
    });
  }

  const canvas = document.querySelector('[data-pond-canvas]');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  // Defensive layout styling so the DPR-scaled canvas never expands into document flow
  // if style.css is stale-cached or slow to load.
  canvas.style.position = 'fixed';
  canvas.style.inset = '0';
  canvas.style.display = 'block';
  canvas.style.width = '100%';
  canvas.style.height = '100%';
  canvas.style.zIndex = '0';
  canvas.style.pointerEvents = 'none';

  // Quiet DevTools signature
  try {
    console.log(
      '%c~ ~  ><(((º>  na29.dev  —  click calm water to feed the koi',
      'color:#8f8e8a;font-family:ui-monospace,Menlo,monospace;font-size:11px;'
    );
  } catch (_) {}

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const coarsePointer = window.matchMedia('(pointer: coarse)').matches;
  const mainEl = document.querySelector('main');

  // Fresh seed per page load so lily pads randomize on refresh,
  // yet remain stable during window resizes.
  const pondSeed = (Math.random() * 0xffffffff) >>> 0;

  function makeRng(seed) {
    let s = seed >>> 0;
    return () => {
      s = (s + 0x6d2b79f5) >>> 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // Distinct depth layers prevent crossing koi from z-fighting / checkerboarding
  const LAYER_GLINT = 1;
  const LAYER_WAKE = 2;
  const LAYER_ROAMER_FIN = 3;
  const LAYER_ROAMER_BODY = 4;
  const LAYER_SANKE_FIN = 5;
  const LAYER_SANKE_BODY = 6;
  const LAYER_KOHAKU_FIN = 7;
  const LAYER_KOHAKU_BODY = 8;
  const LAYER_RIPPLE = 9;
  const LAYER_USER_RIPPLE = 10;
  const LAYER_PAD = 11;

  // --- Grid & viewport state ---
  let DPR = Math.min(window.devicePixelRatio || 1, 2);
  let w = 0;
  let h = 0;
  let fontSize = 12;
  let cellW = 7.4;
  let cellH = 13;
  let cols = 0;
  let rows = 0;
  let fontStr = '';
  let isPortraitPond = false;

  // Cell frame buffers (reallocated on resize)
  let bufChar = [];
  let bufColor = [];
  let bufAlpha = new Float32Array(0);
  let bufLayer = new Uint8Array(0);
  let rippleField = new Float32Array(0);
  let rippleUserMask = new Uint8Array(0);

  // Precomputed per-line character-aware readability grid (1.0 = open water, 0.0 = behind text)
  let docTextRects = [];
  let openGrid = new Float32Array(0);
  let lastMaskScrollX = -99999;
  let lastMaskScrollY = -99999;
  let maskDirty = true;

  // Hoisted ambient water glint trig caches (reallocated on resize)
  let sinColA = new Float32Array(0);
  let sinColC = new Float32Array(0);
  let cosColC = new Float32Array(0);

  // Macro content column bounds (used for desktop margin layout & fallback)
  let contentRect = { left: 0, right: 0, top: 0, bottom: 0, hasMargins: false };

  // Pointer & interaction state
  const pointer = {
    x: -9999,
    y: -9999,
    vx: 0,
    vy: 0,
    speed: 0,
    active: false,
    isDown: false,
    isTouch: false,
    dragWater: false,
    pendingPellet: false,
    pendingTouchTap: false,
    downX: 0,
    downY: 0,
    dragDist: 0,
    lastMoveTime: 0,
    lastWakeTime: 0,
    lastDragTime: 0,
  };

  // --- Sumi-e Japanese Ink Palette (restrained, calmer than page typography) ---
  const COLORS = {
    waterGlint: '#d8d6cf',
    ripple: '#d4d7d5',
    rippleBright: '#e4e3de',
    wake: '#b5b7b4',
    pellet: '#d6ccb4',
    letter: '#ecebe8',
    padEdge: '#4c5948',
    padInner: '#394536',
    padVein: '#43503f',

    kohakuBase: '#d4d2cb',
    kohakuRidge: '#dfddd6',
    kohakuSpot: '#c85d3c',
    kohakuSpotBright: '#d66d4b',
    kohakuFin: '#b5b3ac',

    sankeBase: '#ceccc5',
    sankeRidge: '#dad8d1',
    sankeGold: '#b8914e',
    sankeGoldBright: '#c9a25e',
    sankeAccent: '#b55e3f',
    sankeSumi: '#5a5853',
    sankeFin: '#b0aa9d',

    asagiBase: '#aeb4b2',
    asagiRidge: '#bcc2c0',
    asagiSlate: '#677e8c',
    asagiSlateBright: '#78909e',
    asagiFin: '#919997',

    boltCore: '#faf8f2',
    boltGlow: '#eb7c56',
  };

  // --- Hidden Thunderbolt Easter-egg state (zero overhead when inactive) ---
  let feast = null;

  // Screen-space (Y-down) angle-aware contour glyphs:
  // 0° -> '-', +45° -> '\', +90° -> '|', +135° -> '/'
  const EDGE_GLYPHS = ['-', '\\', '|', '/'];

  function edgeGlyphForAngle(angle) {
    const norm = ((angle % Math.PI) + Math.PI) % Math.PI;
    const idx = Math.round((norm / Math.PI) * 4) & 3;
    return EDGE_GLYPHS[idx];
  }

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function wrapAngle(a) {
    while (a > Math.PI) a -= Math.PI * 2;
    while (a < -Math.PI) a += Math.PI * 2;
    return a;
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  // --- Transform-immune macro column bounds ---
  function updateContentRect() {
    if (!mainEl) {
      const hasMargins = w > 900;
      contentRect = { left: w * 0.25, right: w * 0.75, top: 80, bottom: h - 80, hasMargins };
      isPortraitPond = !hasMargins;
      return;
    }

    const mr = mainEl.getBoundingClientRect();
    const cs = window.getComputedStyle ? window.getComputedStyle(mainEl) : null;
    const padL = cs ? parseFloat(cs.paddingLeft) || 20 : 20;
    const padR = cs ? parseFloat(cs.paddingRight) || 20 : 20;

    const firstEl = mainEl.firstElementChild;
    const lastEl = mainEl.lastElementChild;
    const top =
      firstEl && typeof firstEl.offsetTop === 'number'
        ? mr.top + firstEl.offsetTop
        : firstEl
          ? firstEl.getBoundingClientRect().top
          : mr.top;
    const bottom =
      lastEl && typeof lastEl.offsetTop === 'number'
        ? mr.top + lastEl.offsetTop + lastEl.offsetHeight
        : lastEl
          ? lastEl.getBoundingClientRect().bottom
          : mr.bottom;
    const left = mr.left + padL;
    const right = mr.right - padR;

    const hasMargins = left >= 115 && w - right >= 115;
    contentRect = { left, right, top, bottom, hasMargins };
    isPortraitPond = !hasMargins;
  }

  // --- Per-line character-aware occlusion (dim ONLY behind text, 100% open in whitespace!) ---
  function collectTextRects() {
    docTextRects = [];
    if (!mainEl) {
      maskDirty = true;
      return;
    }

    const sx = window.scrollX || 0;
    const sy = window.scrollY || 0;

    if (
      typeof document.createTreeWalker === 'function' &&
      typeof document.createRange === 'function' &&
      typeof NodeFilter !== 'undefined'
    ) {
      const walker = document.createTreeWalker(mainEl, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      let node;
      while ((node = walker.nextNode())) {
        if (
          node.parentElement &&
          typeof node.parentElement.closest === 'function' &&
          node.parentElement.closest('[data-ink-hidden]')
        ) {
          continue;
        }
        const val = node.nodeValue;
        if (!val) continue;
        const start = val.search(/\S/);
        if (start === -1) continue;
        let end = val.length;
        while (end > start && /\s/.test(val[end - 1])) end--;
        range.setStart(node, start);
        range.setEnd(node, end);
        const rects = range.getClientRects();
        for (let i = 0; i < rects.length; i++) {
          const r = rects[i];
          if (r.width < 1 || r.height < 1) continue;
          docTextRects.push({
            left: r.left + sx,
            right: r.right + sx,
            top: r.top + sy,
            bottom: r.bottom + sy,
          });
        }
      }
    } else {
      // Fallback for non-DOM test harnesses
      docTextRects.push({
        left: contentRect.left + sx,
        right: contentRect.right + sx,
        top: contentRect.top + sy,
        bottom: contentRect.bottom + sy,
      });
    }

    maskDirty = true;
  }

  function rebuildOpenGrid() {
    openGrid.fill(1);
    const sx = window.scrollX || 0;
    const sy = window.scrollY || 0;
    lastMaskScrollX = sx;
    lastMaskScrollY = sy;
    maskDirty = false;

    // Core pad merges adjacent lines inside a paragraph (no zebra flicker),
    // while keeping section gaps & right-hand whitespace wide open at 100%.
    const padX = isPortraitPond ? 6 : 8;
    const padY = isPortraitPond ? 4 : 5;
    const feather = isPortraitPond ? 18 : 22;
    const invFeather = 1 / feather;

    for (let i = 0; i < docTextRects.length; i++) {
      const tr = docTextRects[i];
      const l = tr.left - sx - padX;
      const r = tr.right - sx + padX;
      const t = tr.top - sy - padY;
      const b = tr.bottom - sy + padY;

      const c0 = Math.max(0, Math.floor((l - feather) / cellW));
      const c1 = Math.min(cols - 1, Math.ceil((r + feather) / cellW));
      const r0 = Math.max(0, Math.floor((t - feather) / cellH));
      const r1 = Math.min(rows - 1, Math.ceil((b + feather) / cellH));
      if (c0 > c1 || r0 > r1) continue;

      for (let row = r0; row <= r1; row++) {
        const py = (row + 0.5) * cellH;
        const dy = py < t ? t - py : py > b ? py - b : 0;
        const dySq = dy * dy;
        const rOff = row * cols;
        for (let col = c0; col <= c1; col++) {
          const px = (col + 0.5) * cellW;
          const dx = px < l ? l - px : px > r ? px - r : 0;
          let localOpen;
          if (dx === 0 && dy === 0) {
            localOpen = 0;
          } else {
            const dist = Math.sqrt(dx * dx + dySq);
            if (dist >= feather) continue;
            const s = dist * invFeather;
            localOpen = s * s * (3 - 2 * s);
          }
          const idx = rOff + col;
          if (localOpen < openGrid[idx]) openGrid[idx] = localOpen;
        }
      }
    }
  }

  function ensureOpenGrid() {
    const sx = window.scrollX || 0;
    const sy = window.scrollY || 0;
    if (maskDirty || sx !== lastMaskScrollX || sy !== lastMaskScrollY) {
      rebuildOpenGrid();
    }
  }

  function openAt(px, py) {
    ensureOpenGrid();
    const c = clamp(Math.floor(px / cellW), 0, cols - 1);
    const r = clamp(Math.floor(py / cellH), 0, rows - 1);
    return openGrid[r * cols + c];
  }

  function isClearOfText(cx, cy, clearance) {
    const sx = window.scrollX || 0;
    const sy = window.scrollY || 0;
    for (let i = 0; i < docTextRects.length; i++) {
      const tr = docTextRects[i];
      const l = tr.left - sx - clearance;
      const r = tr.right - sx + clearance;
      const t = tr.top - sy - clearance;
      const b = tr.bottom - sy + clearance;
      if (cx >= l && cx <= r && cy >= t && cy <= b) return false;
    }
    return true;
  }

  function isInsideContentBox(px, py, pad = 12) {
    return (
      px >= contentRect.left - pad &&
      px <= contentRect.right + pad &&
      py >= contentRect.top - pad &&
      py <= contentRect.bottom + pad
    );
  }

  // --- Ripples ---
  const ripples = [];
  let nextAmbientDrop = 2.8;

  function spawnRipple(x, y, opts = {}) {
    ripples.push({
      x,
      y,
      age: 0,
      maxAge: opts.maxAge ?? 2.6,
      speed: opts.speed ?? 110,
      strength: opts.strength ?? 1.0,
      band: opts.band ?? 66,
      freq: opts.freq ?? 0.23,
      isUser: Boolean(opts.isUser),
    });
    if (ripples.length > 24) ripples.shift();
  }

  // --- Floating Food Pellets & Edible Ink Letters ---
  const pellets = [];

  function spawnPellet(x, y, opts = {}) {
    pellets.push({
      x,
      y,
      vx: opts.vx ?? 0,
      vy: opts.vy ?? 0,
      char: opts.char ?? null,
      groupId: opts.groupId ?? 0,
      age: 0,
      maxAge: opts.maxAge ?? 9.5,
      phase: Math.random() * Math.PI * 2,
    });
    const cap = opts.char ? 28 : 4;
    if (!opts.char) {
      let plainCount = 0;
      for (let i = 0; i < pellets.length; i++) if (!pellets[i].char) plainCount++;
      if (plainCount > cap) {
        const firstPlain = pellets.findIndex((p) => !p.char);
        if (firstPlain !== -1) pellets.splice(firstPlain, 1);
      }
    } else if (pellets.length > 32) {
      pellets.shift();
    }
  }

  // --- Swimming Wake Particles ---
  const wakes = [];

  function spawnWake(x, y, vx, vy, strength) {
    wakes.push({
      x,
      y,
      vx,
      vy,
      age: 0,
      maxAge: 0.78 + Math.random() * 0.42,
      strength,
    });
    if (wakes.length > 72) wakes.shift();
  }

  // --- Constrained Random Minimalist Lily Pads (fresh layout per refresh) ---
  let lilyPads = [];

  function buildLilyPads() {
    lilyPads = [];
    const rng = makeRng(pondSeed);

    function fitsWithoutOverlap(cx, cy, r, checkMacroBox) {
      if (cx - r < 6 || cx + r > w - 6 || cy - r < 6 || cy + r > h - 6) return false;
      if (checkMacroBox) {
        if (isInsideContentBox(cx, cy, r + 12)) return false;
      } else if (!isClearOfText(cx, cy, r + 14)) {
        return false;
      }
      for (const p of lilyPads) {
        if (Math.hypot(cx - p.baseX, cy - p.baseY) < r + p.radius + 8) return false;
      }
      return true;
    }

    // Portrait / phone layout: place 1-2 delicate pads strictly in text-clear open pockets
    if (isPortraitPond) {
      const r1 = clamp(w * 0.058, 19, 25);
      // Pocket 1: open water to the right of "Nathan Audegond / Montreal, QC"
      for (let attempt = 0; attempt < 24; attempt++) {
        const cx = lerp(w * 0.68, w - r1 - 12, rng());
        const cy = lerp(r1 + 14, Math.min(h * 0.19, 130), rng());
        if (fitsWithoutOverlap(cx, cy, r1, false)) {
          lilyPads.push({
            baseX: cx,
            baseY: cy,
            radius: r1,
            notchAngle: rng() * Math.PI * 2,
            notchHalf: 0.22 + rng() * 0.06,
            phase: rng() * Math.PI * 2,
            dx: 0,
            dy: 0,
          });
          break;
        }
      }

      // Pocket 2: clear lower corner or opposite margin pocket (only if clean of text)
      const r2 = clamp(w * 0.052, 17, 22);
      const bottomMinY = Math.min(h - r2 - 14, Math.max(h * 0.78, contentRect.bottom + r2 + 10));
      const bottomMaxY = h - r2 - 12;
      if (bottomMaxY > bottomMinY) {
        for (let attempt = 0; attempt < 20; attempt++) {
          const cx = lerp(r2 + 14, w * 0.44, rng());
          const cy = lerp(bottomMinY, bottomMaxY, rng());
          if (fitsWithoutOverlap(cx, cy, r2, false)) {
            lilyPads.push({
              baseX: cx,
              baseY: cy,
              radius: r2,
              notchAngle: rng() * Math.PI * 2,
              notchHalf: 0.22 + rng() * 0.06,
              phase: rng() * Math.PI * 2,
              dx: 0,
              dy: 0,
            });
            break;
          }
        }
      }
      return;
    }

    // Desktop layout: balanced clusters in the outer margins
    const leftW = contentRect.left;
    const rightW = w - contentRect.right;
    const leftTop = rng() < 0.55;
    const rightTop = !leftTop ? rng() < 0.72 : rng() < 0.35;

    const anchors = [
      {
        space: leftW,
        minX: 52,
        maxX: Math.max(60, leftW - 56),
        minY: leftTop ? 66 : Math.max(h * 0.66, h - 220),
        maxY: leftTop ? Math.min(h * 0.30, 205) : h - 66,
      },
      {
        space: rightW,
        minX: contentRect.right + 56,
        maxX: Math.max(contentRect.right + 64, w - 52),
        minY: rightTop ? 66 : Math.max(h * 0.66, h - 220),
        maxY: rightTop ? Math.min(h * 0.30, 205) : h - 66,
      },
    ];

    if (leftW > 210 && rng() < 0.42) {
      const thirdOnLeft = rng() < 0.5;
      const useTop = thirdOnLeft ? !leftTop : !rightTop;
      anchors.push({
        space: thirdOnLeft ? leftW : rightW,
        minX: thirdOnLeft ? 48 : contentRect.right + 54,
        maxX: thirdOnLeft ? Math.max(56, leftW - 54) : Math.max(contentRect.right + 62, w - 48),
        minY: useTop ? 74 : Math.max(h * 0.72, h - 190),
        maxY: useTop ? Math.min(h * 0.26, 185) : h - 66,
        isAccent: true,
      });
    }

    for (const zone of anchors) {
      const primaryR = zone.isAccent
        ? clamp(zone.space * (0.08 + rng() * 0.04), 22, 34)
        : clamp(zone.space * (0.12 + rng() * 0.05), 34, 50);

      let placed = null;
      for (let attempt = 0; attempt < 16; attempt++) {
        const cx = lerp(zone.minX, zone.maxX, rng());
        const cy = lerp(zone.minY, zone.maxY, rng());
        if (fitsWithoutOverlap(cx, cy, primaryR, true)) {
          placed = {
            baseX: cx,
            baseY: cy,
            radius: primaryR,
            notchAngle: rng() * Math.PI * 2,
            notchHalf: 0.21 + rng() * 0.06,
            phase: rng() * Math.PI * 2,
            dx: 0,
            dy: 0,
          };
          lilyPads.push(placed);
          break;
        }
      }

      if (placed && !zone.isAccent && zone.space > 175) {
        const companionCount = zone.space > 250 && rng() < 0.32 ? 2 : rng() < 0.7 ? 1 : 0;
        for (let k = 0; k < companionCount; k++) {
          const compR = clamp(primaryR * (0.44 + rng() * 0.22), 18, 28);
          for (let attempt = 0; attempt < 18; attempt++) {
            const ang = rng() * Math.PI * 2;
            const dist = primaryR + compR + 10 + rng() * 14;
            const cx = placed.baseX + Math.cos(ang) * dist;
            const cy = placed.baseY + Math.sin(ang) * dist;
            if (fitsWithoutOverlap(cx, cy, compR, true)) {
              lilyPads.push({
                baseX: cx,
                baseY: cy,
                radius: compR,
                notchAngle: rng() * Math.PI * 2,
                notchHalf: 0.22 + rng() * 0.06,
                phase: rng() * Math.PI * 2,
                dx: 0,
                dy: 0,
              });
              break;
            }
          }
        }
      }
    }
  }

  // --- Procedural Articulated Koi ---
  const SPINE_COUNT = 16;
  let kois = [];

  // Reusable precomputed segment & fin caches (zero inner-loop allocations or redundant trig)
  const segCache = Array.from({ length: SPINE_COUNT - 1 }, () => ({
    ax: 0,
    ay: 0,
    abx: 0,
    aby: 0,
    abLenSq: 1,
    fx: 1,
    fy: 0,
  }));

  const finCache = Array.from({ length: 4 }, () => ({
    ox: 0,
    oy: 0,
    cosA: 1,
    sinA: 0,
    len: 1,
    wid: 1,
    ang: 0,
    isPec: true,
  }));

  function koiHalfWidth(t, rMax) {
    if (t < 0 || t > 0.79) return 0;
    if (t < 0.23) {
      return rMax * Math.pow(Math.sin((t / 0.23) * (Math.PI * 0.5)), 0.62);
    }
    const u = (t - 0.23) / (0.79 - 0.23);
    return rMax * (0.16 + 0.84 * Math.pow(Math.cos(u * Math.PI * 0.5), 1.32));
  }

  function createKoi(cfg) {
    const spine = [];
    const renderSpine = [];
    const segLen = cfg.length / (SPINE_COUNT - 1);
    for (let i = 0; i < SPINE_COUNT; i++) {
      const x = cfg.x - Math.cos(cfg.angle) * segLen * i;
      const y = cfg.y - Math.sin(cfg.angle) * segLen * i;
      spine.push({ x, y });
      renderSpine.push({ x, y, tx: Math.cos(cfg.angle), ty: Math.sin(cfg.angle) });
    }
    return {
      id: cfg.id,
      side: cfg.side, // 'left' | 'right' | 'roam'
      style: cfg.style, // 'kohaku' | 'sanke' | 'asagi'
      isRoamer: cfg.side === 'roam',
      length: cfg.length,
      rMax: cfg.rMax,
      segLen,
      x: cfg.x,
      y: cfg.y,
      angle: cfg.angle,
      baseSpeed: cfg.baseSpeed,
      speed: cfg.baseSpeed,
      fleeEnergy: 0,
      startleCooldown: 0,
      swimPhase: cfg.swimPhase ?? Math.random() * Math.PI * 2,
      glidePhase: Math.random() * Math.PI * 2,
      glideRate: 1.15 + Math.random() * 0.4,
      strokeEffort: 0.6,
      wanderPhase: Math.random() * Math.PI * 2,
      wanderRate: 0.36 + Math.random() * 0.2,
      roamClock: Math.random() * 18,
      wakeAccum: 0,
      spine,
      renderSpine,
    };
  }

  function computeKoiScale() {
    if (isPortraitPond) return clamp(w / 540, 0.64, 0.78);
    return clamp(w / 1280, 0.78, 1.08);
  }

  function rebuildRenderSpine(koi) {
    const glideWaveScale = 0.56 + koi.strokeEffort * 0.46 + koi.fleeEnergy * 0.52;
    for (let i = 0; i < SPINE_COUNT; i++) {
      const t = i / (SPINE_COUNT - 1);
      const p = koi.spine[i];
      const pPrev = koi.spine[Math.max(0, i - 1)];
      const pNext = koi.spine[Math.min(SPINE_COUNT - 1, i + 1)];
      let tx = pPrev.x - pNext.x;
      let ty = pPrev.y - pNext.y;
      const tLen = Math.hypot(tx, ty) || 1;
      tx /= tLen;
      ty /= tLen;

      const waveAmp = koi.rMax * (0.03 + 0.54 * t * t) * glideWaveScale;
      const lateral = Math.sin(koi.swimPhase - t * 4.9) * waveAmp;

      koi.renderSpine[i].x = p.x - ty * lateral;
      koi.renderSpine[i].y = p.y + tx * lateral;
      koi.renderSpine[i].tx = tx;
      koi.renderSpine[i].ty = ty;
    }
  }

  function initKois() {
    const s = computeKoiScale();

    if (isPortraitPond) {
      // Portrait full-pond duet: Kohaku opens in upper-right whitespace, Sanke in lower-left
      kois = [
        createKoi({
          id: 0,
          side: 'left',
          style: 'kohaku',
          length: 170 * s,
          rMax: 18.5 * s,
          x: w * 0.74,
          y: h * 0.14,
          angle: Math.PI * 0.72,
          baseSpeed: 34 * s,
          swimPhase: 0.4,
        }),
        createKoi({
          id: 1,
          side: 'right',
          style: 'sanke',
          length: 156 * s,
          rMax: 17.2 * s,
          x: w * 0.26,
          y: h * 0.84,
          angle: -Math.PI * 0.22,
          baseSpeed: 31 * s,
          swimPhase: 3.1,
        }),
      ];
    } else {
      const leftX = contentRect.left * 0.52;
      const rightX = contentRect.right + (w - contentRect.right) * 0.48;

      kois = [
        createKoi({
          id: 0,
          side: 'left',
          style: 'kohaku',
          length: 188 * s,
          rMax: 21 * s,
          x: leftX,
          y: h * 0.54,
          angle: -Math.PI * 0.42,
          baseSpeed: 35 * s,
          swimPhase: 0.4,
        }),
        createKoi({
          id: 1,
          side: 'right',
          style: 'sanke',
          length: 180 * s,
          rMax: 20 * s,
          x: rightX,
          y: h * 0.42,
          angle: Math.PI * 0.58,
          baseSpeed: 32 * s,
          swimPhase: 3.1,
        }),
        createKoi({
          id: 2,
          side: 'roam',
          style: 'asagi',
          length: 154 * s,
          rMax: 17.2 * s,
          x: w * 0.44,
          y: Math.max(h * 0.86, contentRect.bottom + 42),
          angle: -0.18,
          baseSpeed: 26 * s,
          swimPhase: 1.7,
        }),
      ];
    }

    for (let k = 0; k < 28; k++) {
      stepKois(0.04, k * 0.04, false);
    }
  }

  function getHomeRegion(koi, elapsed) {
    if (isPortraitPond) {
      // Counter-phased full-pond Lissajous roaming — zero top/bottom cages!
      if (koi.id === 0) {
        const p = elapsed * 0.088 + 0.55;
        return {
          cx: w * 0.5 + Math.sin(p * 1.62) * (w * 0.36),
          cy: h * 0.5 - Math.cos(p) * (h * 0.40),
          rx: w * 0.24,
          ry: h * 0.16,
          strength: 0.56,
        };
      }
      const p = elapsed * 0.076 + Math.PI + 0.35;
      return {
        cx: w * 0.5 + Math.cos(p * 1.48) * (w * 0.36),
        cy: h * 0.5 + Math.sin(p) * (h * 0.40),
        rx: w * 0.24,
        ry: h * 0.16,
        strength: 0.56,
      };
    }

    if (koi.isRoamer) {
      const orbit = elapsed * 0.09 + 0.9;
      const cx = w * 0.5 + Math.cos(orbit) * (w * 0.35);
      const cy = h * 0.5 + Math.sin(orbit * 1.45) * (h * 0.37);
      return { cx, cy, rx: Math.max(95, w * 0.16), ry: Math.max(80, h * 0.16), strength: 0.66 };
    }

    const leftW = contentRect.left;
    const rightW = w - contentRect.right;
    if (koi.side === 'left') {
      return {
        cx: leftW * 0.5,
        cy: h * 0.5,
        rx: Math.max(68, leftW * 0.4),
        ry: h * 0.37,
        strength: 0.95,
      };
    }
    return {
      cx: contentRect.right + rightW * 0.5,
      cy: h * 0.5,
      rx: Math.max(68, rightW * 0.4),
      ry: h * 0.37,
      strength: 0.95,
    };
  }

  function minDistToSpine(koi, x, y) {
    let minDist = Infinity;
    let closestNode = koi.spine[0];
    for (let i = 0; i < koi.spine.length; i += 2) {
      const node = koi.spine[i];
      const d = Math.hypot(node.x - x, node.y - y);
      if (d < minDist) {
        minDist = d;
        closestNode = node;
      }
    }
    return { minDist, closestNode };
  }

  function stepKois(dt, elapsed, allowInteractions) {
    for (const koi of kois) {
      koi.startleCooldown = Math.max(0, koi.startleCooldown - dt);
      koi.roamClock += dt;
      koi.fleeEnergy = Math.max(0, koi.fleeEnergy - dt * 0.72);

      // Periodic relaxed roaming window on desktop so hero koi occasionally venture across the pond
      const cycle = koi.roamClock % 28;
      const roaming = !isPortraitPond && !koi.isRoamer && cycle > 23.0;

      // 1. Gentle layered sinusoidal wander
      koi.wanderPhase += dt * koi.wanderRate;
      const wanderTurn =
        Math.sin(koi.wanderPhase) * 0.38 +
        Math.sin(koi.wanderPhase * 0.47 + koi.id * 2.1) * 0.24;

      let steerX = Math.cos(koi.angle + wanderTurn * 0.6);
      let steerY = Math.sin(koi.angle + wanderTurn * 0.6);

      // 2. Soft home / roaming attractor
      const home = getHomeRegion(koi, elapsed);
      const hx = (koi.x - home.cx) / home.rx;
      const hy = (koi.y - home.cy) / home.ry;
      const hDist = Math.hypot(hx, hy);
      if (hDist > 0.85) {
        const pull =
          Math.min(2.1, (hDist - 0.85) * 1.1) *
          home.strength *
          (roaming ? 0.2 : 1.0) *
          (1 - koi.fleeEnergy * 0.78);
        const toHomeAngle = Math.atan2(home.cy - koi.y, home.cx - koi.x);
        steerX += Math.cos(toHomeAngle) * pull;
        steerY += Math.sin(toHomeAngle) * pull;
      }

      // 3. Gentle separation from other koi
      for (const other of kois) {
        if (other === koi) continue;
        const dx = koi.x - other.x;
        const dy = koi.y - other.y;
        const dist = Math.hypot(dx, dy);
        const minSep = isPortraitPond ? 84 : other.isRoamer !== koi.isRoamer ? 88 : 115;
        if (dist > 1 && dist < minSep) {
          const weight = isPortraitPond ? 0.85 : other.isRoamer !== koi.isRoamer ? 0.65 : 1.15;
          const push = ((minSep - dist) / minSep) * weight;
          steerX += (dx / dist) * push;
          steerY += (dy / dist) * push;
        }
      }

      // 4. Feast mode (full-page edible text!) OR regular pellet attraction
      let chasingFood = false;
      let feasting = false;
      let departingGuest = false;

      if (koi.isGuest && (!feast || feast.phase === 'returning')) {
        // Guest koi glide gracefully back offscreen once the feast ends
        departingGuest = true;
        const exitAng = Math.atan2(koi.exitY - koi.y, koi.exitX - koi.x);
        steerX = Math.cos(exitAng) * 3.5;
        steerY = Math.sin(exitAng) * 3.5;
      } else if (feast && feast.phase !== 'returning') {
        const letters = feast.letters;
        const scoopR = isPortraitPond ? 30 : 38;
        const scoopRSq = scoopR * scoopR;
        const head2 = koi.spine[1];
        let bestL = null;
        let bestScore = Infinity;
        let ateAny = false;

        const canEat = feast.elapsed > 0.62;

        for (let i = 0; i < letters.length; i++) {
          const lt = letters[i];
          if (!lt.released || lt.eaten) continue;
          const dx = lt.x - koi.x;
          const dy = lt.y - koi.y;
          const dSq = dx * dx + dy * dy;
          const d2Sq = (lt.x - head2.x) * (lt.x - head2.x) + (lt.y - head2.y) * (lt.y - head2.y);

          if (canEat && (dSq < scoopRSq || d2Sq < scoopRSq * 0.72)) {
            lt.eaten = true;
            ateAny = true;
            continue;
          }

          const spreadBias = (i + koi.id * 3) % 5 === 0 ? 0.82 : 1.0;
          const score = dSq * spreadBias;
          if (score < bestScore) {
            bestScore = score;
            bestL = lt;
          }
        }

        if (ateAny) {
          koi.strokeEffort = Math.max(koi.strokeEffort, 0.92);
          if ((koi.nibbleCooldown || 0) <= 0) {
            koi.nibbleCooldown = 0.13;
            spawnRipple(koi.x, koi.y, {
              maxAge: 1.45,
              speed: 82,
              strength: 0.48,
              band: 38,
              freq: 0.27,
              isUser: true,
            });
          }
        }

        if (bestL && canEat) {
          feasting = true;
          chasingFood = true;
          const angToL = Math.atan2(bestL.y - koi.y, bestL.x - koi.x);
          steerX = Math.cos(angToL) * 3.8 + steerX * 0.25;
          steerY = Math.sin(angToL) * 3.8 + steerY * 0.25;
        }
      } else if (allowInteractions && koi.fleeEnergy < 0.25 && pellets.length > 0) {
        let bestPelletIdx = -1;
        let bestPelletDist = isPortraitPond
          ? Math.max(460, h * 0.7)
          : koi.isRoamer
            ? 420
            : 540;
        for (let i = 0; i < pellets.length; i++) {
          const pel = pellets[i];
          const d = Math.hypot(pel.x - koi.x, pel.y - koi.y);
          if (d < bestPelletDist) {
            bestPelletDist = d;
            bestPelletIdx = i;
          }
        }
        if (bestPelletIdx !== -1) {
          const pel = pellets[bestPelletIdx];
          if (bestPelletDist < 24) {
            pellets.splice(bestPelletIdx, 1);
            koi.strokeEffort = Math.max(koi.strokeEffort, 0.85);
            spawnRipple(pel.x, pel.y, {
              maxAge: 1.9,
              speed: 86,
              strength: 0.70,
              band: 50,
              freq: 0.26,
              isUser: true,
            });
          } else {
            chasingFood = true;
            const foodAngle = Math.atan2(pel.y - koi.y, pel.x - koi.x);
            const pull = koi.isRoamer ? 1.8 : 2.4;
            steerX += Math.cos(foodAngle) * pull;
            steerY += Math.sin(foodAngle) * pull;
          }
        }
      }

      if (koi.nibbleCooldown > 0) koi.nibbleCooldown = Math.max(0, koi.nibbleCooldown - dt);

      // 5. Cursor avoidance across full spine (desktop hover)
      let fleeingNow = false;
      if (allowInteractions && pointer.active && !pointer.isTouch) {
        const { minDist, closestNode } = minDistToSpine(koi, pointer.x, pointer.y);
        const fleeRadius = (koi.isRoamer ? 68 : 80) + Math.min(44, pointer.speed * 0.08);
        if (minDist < fleeRadius) {
          fleeingNow = true;
          chasingFood = false;
          const urgency = clamp(1 - minDist / fleeRadius, 0.15, 1.0);
          let awayX = koi.x - pointer.x;
          let awayY = koi.y - pointer.y;
          const awayLen = Math.hypot(awayX, awayY) || 1;
          awayX /= awayLen;
          awayY /= awayLen;

          const fwdDot = awayX * Math.cos(koi.angle) + awayY * Math.sin(koi.angle);
          if (fwdDot < -0.55) {
            const sideSign =
              (closestNode.x - pointer.x) * -Math.sin(koi.angle) +
                (closestNode.y - pointer.y) * Math.cos(koi.angle) >=
              0
                ? 1
                : -1;
            awayX += -Math.sin(koi.angle) * sideSign * 0.7;
            awayY += Math.cos(koi.angle) * sideSign * 0.7;
          }

          const fleeWeight = (koi.isRoamer ? 2.6 : 3.2) + urgency * 4.5;
          steerX = awayX * fleeWeight;
          steerY = awayY * fleeWeight;

          const wasCalm = koi.fleeEnergy < 0.35;
          const fleeCap = koi.isRoamer ? 0.78 : 1.0;
          koi.fleeEnergy = Math.max(koi.fleeEnergy, Math.min(fleeCap, 0.52 + urgency * 0.48));

          if (wasCalm && koi.startleCooldown <= 0) {
            const tail = koi.spine[SPINE_COUNT - 3];
            spawnRipple(tail.x, tail.y, {
              maxAge: 1.55,
              speed: 92,
              strength: koi.isRoamer ? 0.42 : 0.56,
              band: 44,
              freq: 0.26,
            });
            koi.startleCooldown = 0.45;
          }
        }
      }

      // 6. Viewport boundary avoidance (skipped for departing guest koi gliding offscreen)
      if (!departingGuest) {
        const wallPadX = isPortraitPond ? 36 : koi.isRoamer ? 56 : 68;
        const wallPadY = isPortraitPond ? 40 : koi.isRoamer ? 56 : 68;
        const wallWeight = fleeingNow ? 5.2 : 2.6;
        if (koi.x < wallPadX) steerX += ((wallPadX - koi.x) / wallPadX) * wallWeight;
        if (koi.x > w - wallPadX) steerX -= ((koi.x - (w - wallPadX)) / wallPadX) * wallWeight;
        if (koi.y < wallPadY) steerY += ((wallPadY - koi.y) / wallPadY) * wallWeight;
        if (koi.y > h - wallPadY) steerY -= ((koi.y - (h - wallPadY)) / wallPadY) * wallWeight;
      }

      const desiredAngle = Math.atan2(steerY, steerX);
      const angleDiff = wrapAngle(desiredAngle - koi.angle);
      const maxTurnRate = fleeingNow
        ? 5.8
        : feasting
          ? 4.4
          : koi.fleeEnergy > 0.2
            ? 3.8
            : chasingFood
              ? 2.6
              : isPortraitPond
                ? 1.9
                : koi.isRoamer
                  ? 1.45
                  : 1.75;
      const turnDelta = clamp(
        angleDiff * (fleeingNow ? 6.0 : feasting ? 4.4 : 2.3),
        -maxTurnRate,
        maxTurnRate
      );
      koi.angle = wrapAngle(koi.angle + turnDelta * dt);

      // Burst-and-glide swimming cadence
      koi.glidePhase += dt * koi.glideRate;
      const rawBeat = 0.5 + 0.5 * Math.sin(koi.glidePhase);
      const naturalStroke = Math.pow(rawBeat, 1.65);
      const desiredStroke = clamp(
        naturalStroke + koi.fleeEnergy * 1.1 + (feasting ? 0.65 : chasingFood ? 0.38 : 0),
        0,
        1
      );
      koi.strokeEffort = lerp(koi.strokeEffort, desiredStroke, clamp(dt * 4.5, 0, 1));

      const cruiseMult =
        0.68 +
        koi.strokeEffort * 0.52 +
        (feasting ? 1.15 : departingGuest ? 1.35 : chasingFood ? 0.22 : 0);
      const targetSpeed = koi.baseSpeed * (cruiseMult + koi.fleeEnergy * 2.15);
      const accelRate = targetSpeed > koi.speed ? 6.8 : 1.45;
      koi.speed = lerp(koi.speed, targetSpeed, clamp(accelRate * dt, 0, 1));

      const swimFreq =
        (koi.isRoamer ? 2.7 : 2.9) +
        koi.strokeEffort * 2.5 +
        koi.speed * 0.04 +
        koi.fleeEnergy * 6.4;
      koi.swimPhase += dt * swimFreq;

      const headSway =
        Math.sin(koi.swimPhase) * (0.042 + koi.strokeEffort * 0.038 + koi.fleeEnergy * 0.05);
      const moveAngle = koi.angle + headSway;

      koi.x += Math.cos(moveAngle) * koi.speed * dt;
      koi.y += Math.sin(moveAngle) * koi.speed * dt;
      if (!departingGuest) {
        koi.x = clamp(koi.x, -36, w + 36);
        koi.y = clamp(koi.y, -36, h + 36);
      }

      // Update kinematic spine with smooth bend constraints
      koi.spine[0].x = koi.x;
      koi.spine[0].y = koi.y;
      let prevAngle = koi.angle;

      for (let i = 1; i < SPINE_COUNT; i++) {
        const prev = koi.spine[i - 1];
        const cur = koi.spine[i];
        let segAngle = Math.atan2(prev.y - cur.y, prev.x - cur.x);
        const bend = wrapAngle(segAngle - prevAngle);
        const maxBend = 0.29;
        if (Math.abs(bend) > maxBend) {
          segAngle = wrapAngle(prevAngle + Math.sign(bend) * maxBend);
        }
        cur.x = prev.x - Math.cos(segAngle) * koi.segLen;
        cur.y = prev.y - Math.sin(segAngle) * koi.segLen;
        prevAngle = segAngle;
      }

      rebuildRenderSpine(koi);

      // Subtle trailing wake glyphs
      if (allowInteractions) {
        koi.wakeAccum +=
          dt * ((koi.isRoamer ? 0.4 : 0.6) + koi.strokeEffort * 0.55 + koi.fleeEnergy * 2.5);
        if (koi.wakeAccum > 0.17) {
          koi.wakeAccum = 0;
          const tail = koi.renderSpine[SPINE_COUNT - 1];
          spawnWake(
            tail.x + (Math.random() - 0.5) * 7,
            tail.y + (Math.random() - 0.5) * 7,
            -tail.tx * 7 + (Math.random() - 0.5) * 5,
            -tail.ty * 7 + (Math.random() - 0.5) * 5,
            (koi.isRoamer ? 0.18 : 0.24) + koi.strokeEffort * 0.12 + koi.fleeEnergy * 0.3
          );
        }
      }
    }
  }

  // --- Cell buffer helpers ---
  function putCell(c, r, ch, color, alpha, layer) {
    if (c < 0 || c >= cols || r < 0 || r >= rows) return;
    const idx = r * cols + c;
    if (layer > bufLayer[idx] || (layer === bufLayer[idx] && alpha > bufAlpha[idx])) {
      bufChar[idx] = ch;
      bufColor[idx] = color;
      bufAlpha[idx] = alpha;
      bufLayer[idx] = layer;
    }
  }

  // --- Calico Patterning in body-local (u, v) — squared-distance (zero Math.hypot) ---
  function koiColorAt(koi, u, v, thickness) {
    if (koi.style === 'asagi') {
      const b1x = (u - 0.36) * 3.1;
      const b1y = v * 1.65;
      const b2x = (u - 0.62) * 5.8;
      const b2y = (v - 0.14) * 1.9;
      if (b1x * b1x + b1y * b1y < 0.5184 || b2x * b2x + b2y * b2y < 0.4225) {
        return thickness > 0.78 ? COLORS.asagiSlateBright : COLORS.asagiSlate;
      }
      return thickness > 0.84 ? COLORS.asagiRidge : COLORS.asagiBase;
    }

    if (koi.style === 'kohaku') {
      const c1x = (u - 0.11) * 8.2;
      const c1y = v * 2.1;
      const s1x = (u - 0.35) * 4.0;
      const s1y = (v + 0.18) * 1.35;
      const s2x = (u - 0.60) * 5.0;
      const s2y = (v - 0.22) * 1.45;
      if (
        c1x * c1x + c1y * c1y < 0.6084 ||
        s1x * s1x + s1y * s1y < 0.7396 ||
        s2x * s2x + s2y * s2y < 0.5476
      ) {
        return thickness > 0.78 ? COLORS.kohakuSpotBright : COLORS.kohakuSpot;
      }
      return thickness > 0.84 ? COLORS.kohakuRidge : COLORS.kohakuBase;
    }

    const suX = (u - 0.56) * 8.5;
    const suY = (v + 0.30) * 2.1;
    if (suX * suX + suY * suY < 0.3844) return COLORS.sankeSumi;

    const acX = (u - 0.30) * 7.2;
    const acY = (v - 0.38) * 1.8;
    if (acX * acX + acY * acY < 0.4624) return COLORS.sankeAccent;

    const g1x = (u - 0.18) * 4.8;
    const g1y = (v - 0.12) * 1.5;
    const g2x = (u - 0.45) * 4.1;
    const g2y = (v + 0.18) * 1.4;
    if (g1x * g1x + g1y * g1y < 0.6724 || g2x * g2x + g2y * g2y < 0.7744) {
      return thickness > 0.78 ? COLORS.sankeGoldBright : COLORS.sankeGold;
    }
    return thickness > 0.84 ? COLORS.sankeRidge : COLORS.sankeBase;
  }

  // --- Rasterize a single Koi onto the ASCII grid ---
  function rasterizeKoi(koi) {
    const sp = koi.renderSpine;
    const pad = koi.rMax * 2.4;
    let minX = Infinity,
      maxX = -Infinity,
      minY = Infinity,
      maxY = -Infinity;

    // Precompute spine segments once outside the cell loop
    for (let i = 0; i < SPINE_COUNT; i++) {
      const p = sp[i];
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
      if (i < SPINE_COUNT - 1) {
        const b = sp[i + 1];
        const abx = b.x - p.x;
        const aby = b.y - p.y;
        const abLenSq = abx * abx + aby * aby || 1;
        const invLen = 1 / Math.sqrt(abLenSq);
        const seg = segCache[i];
        seg.ax = p.x;
        seg.ay = p.y;
        seg.abx = abx;
        seg.aby = aby;
        seg.abLenSq = abLenSq;
        seg.fx = -abx * invLen;
        seg.fy = -aby * invLen;
      }
    }

    const c0 = Math.max(0, Math.floor((minX - pad) / cellW));
    const c1 = Math.min(cols - 1, Math.ceil((maxX + pad) / cellW));
    const r0 = Math.max(0, Math.floor((minY - pad) / cellH));
    const r1 = Math.min(rows - 1, Math.ceil((maxY + pad) / cellH));

    // Precompute all 4 fin anchor transforms once outside the cell loop
    const pecNode = sp[4];
    const pecAngle = Math.atan2(pecNode.ty, pecNode.tx);
    const pecSweep = 1.02 + Math.sin(koi.swimPhase - 0.9) * (0.1 + koi.strokeEffort * 0.08);
    const pecLen = koi.rMax * 2.05;
    const pecWid = koi.rMax * 0.68;

    const pelNode = sp[8];
    const pelAngle = Math.atan2(pelNode.ty, pelNode.tx);
    const pelSweep = 0.88 + Math.sin(koi.swimPhase - 2.2) * 0.12;
    const pelLen = koi.rMax * 1.15;
    const pelWid = koi.rMax * 0.44;

    let fIdx = 0;
    for (let sideSign = -1; sideSign <= 1; sideSign += 2) {
      const fAng = pecAngle + sideSign * (Math.PI - pecSweep);
      let fc = finCache[fIdx++];
      fc.ox = pecNode.x + -pecNode.ty * sideSign * koi.rMax * 0.55;
      fc.oy = pecNode.y + pecNode.tx * sideSign * koi.rMax * 0.55;
      fc.cosA = Math.cos(fAng);
      fc.sinA = Math.sin(fAng);
      fc.len = pecLen;
      fc.wid = pecWid;
      fc.ang = fAng;
      fc.isPec = true;

      const pAng = pelAngle + sideSign * (Math.PI - pelSweep);
      fc = finCache[fIdx++];
      fc.ox = pelNode.x + -pelNode.ty * sideSign * koi.rMax * 0.32;
      fc.oy = pelNode.y + pelNode.tx * sideSign * koi.rMax * 0.32;
      fc.cosA = Math.cos(pAng);
      fc.sinA = Math.sin(pAng);
      fc.len = pelLen;
      fc.wid = pelWid;
      fc.ang = pAng;
      fc.isPec = false;
    }

    const baseAlpha = koi.isRoamer ? 0.50 : 0.66;
    const finLayer =
      koi.style === 'kohaku'
        ? LAYER_KOHAKU_FIN
        : koi.style === 'sanke'
          ? LAYER_SANKE_FIN
          : LAYER_ROAMER_FIN;
    const bodyLayer =
      koi.style === 'kohaku'
        ? LAYER_KOHAKU_BODY
        : koi.style === 'sanke'
          ? LAYER_SANKE_BODY
          : LAYER_ROAMER_BODY;
    const finColor =
      koi.style === 'kohaku'
        ? COLORS.kohakuFin
        : koi.style === 'sanke'
          ? COLORS.sankeFin
          : COLORS.asagiFin;

    const invSpineMax = 1 / (SPINE_COUNT - 1);

    for (let r = r0; r <= r1; r++) {
      const py = (r + 0.5) * cellH;
      for (let c = c0; c <= c1; c++) {
        const px = (c + 0.5) * cellW;

        let bestDistSq = Infinity;
        let bestU = 0;
        let bestSignedD = 0;
        let bestTx = 1;
        let bestTy = 0;

        for (let i = 0; i < SPINE_COUNT - 1; i++) {
          const seg = segCache[i];
          let proj = ((px - seg.ax) * seg.abx + (py - seg.ay) * seg.aby) / seg.abLenSq;
          const maxProj = i === SPINE_COUNT - 2 ? 2.6 : 1.0;
          const minProj = i === 0 ? -0.35 : 0.0;
          if (proj < minProj) proj = minProj;
          else if (proj > maxProj) proj = maxProj;

          const dx = px - (seg.ax + seg.abx * proj);
          const dy = py - (seg.ay + seg.aby * proj);
          const dSq = dx * dx + dy * dy;

          if (dSq < bestDistSq) {
            bestDistSq = dSq;
            bestU = (i + proj) * invSpineMax;
            bestTx = seg.fx;
            bestTy = seg.fy;
            bestSignedD = dx * -seg.fy + dy * seg.fx;
          }
        }

        const absD = Math.sqrt(bestDistSq);

        // 1. Body torso (0 <= u <= 0.79)
        if (bestU >= -0.02 && bestU <= 0.79) {
          const clampedU = bestU > 0.005 ? bestU : 0.005;
          const halfW = koiHalfWidth(clampedU, koi.rMax);
          if (absD <= halfW) {
            const denom = halfW > 1 ? halfW : 1;
            const normD = absD / denom;
            const thickness = Math.sqrt(Math.max(0, 1 - normD * normD));
            const v = bestSignedD / denom;

            const scaleHash =
              (Math.floor(clampedU * 26) * 7 + Math.floor((v + 1) * 4.5) * 13) & 3;

            const dorsalOffset = Math.sin(koi.swimPhase - clampedU * 5.6 - 0.65) * 0.17;
            const onDorsalRibbon =
              clampedU > 0.28 && clampedU < 0.68 && Math.abs(v - dorsalOffset) < 0.15;

            let ch;
            if (onDorsalRibbon) {
              ch = scaleHash === 0 ? '~' : '=';
            } else if (koi.isRoamer) {
              if (thickness > 0.80) ch = '%';
              else if (thickness > 0.56) ch = scaleHash === 0 ? 'o' : '*';
              else if (thickness > 0.34) ch = scaleHash < 2 ? '+' : '=';
              else ch = edgeGlyphForAngle(Math.atan2(bestTy, bestTx));
            } else {
              if (thickness > 0.82) ch = scaleHash === 0 ? '%' : '#';
              else if (thickness > 0.62) ch = scaleHash === 0 ? 'o' : '%';
              else if (thickness > 0.44) ch = scaleHash === 0 ? 'o' : '*';
              else if (thickness > 0.28) ch = scaleHash < 2 ? '+' : '=';
              else ch = edgeGlyphForAngle(Math.atan2(bestTy, bestTx));
            }

            const color = onDorsalRibbon ? finColor : koiColorAt(koi, clampedU, v, thickness);
            const alpha = baseAlpha * (0.48 + 0.52 * thickness);
            putCell(c, r, ch, color, alpha, bodyLayer);
            continue;
          }
        }

        // 2. Flowing forked caudal tail (0.75 < u <= 1.10)
        if (bestU > 0.75 && bestU <= 1.10) {
          const tu = (bestU - 0.75) / 0.35;
          const outerR =
            koi.rMax * (0.16 + 0.9 * Math.pow(Math.sin(tu * Math.PI * 0.74), 0.82));
          const innerR =
            tu > 0.32 ? koi.rMax * 0.46 * Math.pow((tu - 0.32) / 0.68, 1.15) : 0;

          if (absD <= outerR && absD >= innerR) {
            const fade = 1 - tu * 0.74;
            const tailAng = Math.atan2(bestTy, bestTx);
            const tailHash = (Math.floor(tu * 11) + (bestSignedD >= 0 ? 1 : 0)) & 1;
            let ch;
            if (tu < 0.26) ch = '=';
            else if (tu < 0.62) ch = tailHash === 0 ? '~' : edgeGlyphForAngle(tailAng);
            else ch = tailHash === 0 ? ':' : '.';

            putCell(c, r, ch, finColor, baseAlpha * fade * 0.74, finLayer);
            continue;
          }
        }

        // 3. Gossamer pectoral & pelvic fins (using hoisted finCache)
        let inFin = false;
        let finFade = 0;
        let finAng = 0;

        for (let k = 0; k < 4; k++) {
          const fc = finCache[k];
          const rx = px - fc.ox;
          const ry = py - fc.oy;
          const localX = rx * fc.cosA + ry * fc.sinA;
          if (localX < 0 || localX > fc.len) continue;
          const localY = -rx * fc.sinA + ry * fc.cosA;
          const ft = localX / fc.len;
          const fw = fc.isPec
            ? fc.wid * Math.sin(ft * Math.PI) * (0.72 + 0.28 * (1 - ft))
            : fc.wid * Math.sin(ft * Math.PI);
          if (Math.abs(localY) <= fw) {
            inFin = true;
            finFade = fc.isPec
              ? (1 - ft * 0.65) * (1 - (Math.abs(localY) / (fw + 1)) * 0.35)
              : (1 - ft * 0.72) * 0.75;
            finAng = fc.ang;
            break;
          }
        }

        if (inFin) {
          const ch =
            finFade > 0.62 ? edgeGlyphForAngle(finAng) : finFade > 0.38 ? '~' : ':';
          putCell(c, r, ch, finColor, baseAlpha * finFade * 0.58, finLayer);
        }
      }
    }
  }

  // --- Rasterize Lily Pads (layered above koi so fish glide smoothly beneath) ---
  function rasterizeLilyPads(elapsed) {
    for (const pad of lilyPads) {
      const swayX = Math.sin(elapsed * 0.52 + pad.phase) * 2.0;
      const swayY = Math.cos(elapsed * 0.40 + pad.phase * 1.3) * 1.6;
      const cx = pad.baseX + swayX + pad.dx;
      const cy = pad.baseY + swayY + pad.dy;
      const R = pad.radius;

      const c0 = Math.max(0, Math.floor((cx - R - cellW) / cellW));
      const c1 = Math.min(cols - 1, Math.ceil((cx + R + cellW) / cellW));
      const r0 = Math.max(0, Math.floor((cy - R - cellH) / cellH));
      const r1 = Math.min(rows - 1, Math.ceil((cy + R + cellH) / cellH));

      for (let r = r0; r <= r1; r++) {
        const py = (r + 0.5) * cellH;
        for (let c = c0; c <= c1; c++) {
          const px = (c + 0.5) * cellW;
          const dx = px - cx;
          const dy = py - cy;
          const dist = Math.hypot(dx, dy);
          if (dist > R) continue;

          const ang = Math.atan2(dy, dx);
          const notchDiff = Math.abs(wrapAngle(ang - pad.notchAngle));
          if (notchDiff < pad.notchHalf && dist > R * 0.16) continue;

          const normR = dist / R;
          let ch;
          let color;
          let alpha;

          if (normR > 0.80 || (notchDiff < pad.notchHalf + 0.14 && dist > R * 0.22)) {
            ch = edgeGlyphForAngle(ang + Math.PI * 0.5);
            color = COLORS.padEdge;
            alpha = 0.46;
          } else if (dist < R * 0.18) {
            ch = '·';
            color = COLORS.padEdge;
            alpha = 0.40;
          } else {
            const vein = Math.abs(Math.sin((ang - pad.notchAngle) * 5.0));
            const localDot = (Math.round(dx / cellW) * 3 + Math.round(dy / cellH) * 5) & 3;
            if (vein < 0.17 && normR > 0.28) {
              ch = edgeGlyphForAngle(ang);
              color = COLORS.padVein;
              alpha = 0.30;
            } else if (localDot === 0) {
              ch = '.';
              color = COLORS.padInner;
              alpha = 0.24;
            } else {
              // Opaque cover cell so koi smoothly disappear beneath the leaf
              ch = ' ';
              color = COLORS.padInner;
              alpha = 0.01;
            }
          }

          putCell(c, r, ch, color, alpha, LAYER_PAD);
        }
      }
    }
  }

  // --- Update Ripples, Pellets, Wakes, and Lily Pads ---
  function stepEnvironment(dt) {
    nextAmbientDrop -= dt;
    if (nextAmbientDrop <= 0) {
      nextAmbientDrop = 6.2 + Math.random() * 5.8;
      let rx = w * 0.5;
      let ry = h * 0.5;
      if (contentRect.hasMargins) {
        const onLeft = Math.random() < 0.5;
        rx = onLeft
          ? 28 + Math.random() * Math.max(40, contentRect.left - 56)
          : contentRect.right + 28 + Math.random() * Math.max(40, w - contentRect.right - 56);
        ry = 48 + Math.random() * Math.max(80, h - 96);
      } else {
        // Pick the clearest whitespace point out of 4 samples across the portrait screen
        let bestOpen = -1;
        for (let k = 0; k < 4; k++) {
          const tx = 24 + Math.random() * Math.max(40, w - 48);
          const ty = 24 + Math.random() * Math.max(40, h - 48);
          const op = openAt(tx, ty);
          if (op > bestOpen) {
            bestOpen = op;
            rx = tx;
            ry = ty;
          }
        }
      }
      spawnRipple(rx, ry, {
        maxAge: 2.3,
        speed: 74,
        strength: 0.30,
        band: 42,
        freq: 0.24,
      });
    }

    for (let i = ripples.length - 1; i >= 0; i--) {
      const rip = ripples[i];
      rip.age += dt;
      if (rip.age >= rip.maxAge) ripples.splice(i, 1);
    }

    for (let i = pellets.length - 1; i >= 0; i--) {
      const pel = pellets[i];
      pel.age += dt;
      if (pel.age >= pel.maxAge) pellets.splice(i, 1);
    }

    // Remove guest koi once they've glided cleanly offscreen
    for (let i = kois.length - 1; i >= 0; i--) {
      const koi = kois[i];
      if (!koi.isGuest) continue;
      if (!feast || feast.phase === 'returning') {
        const tail = koi.spine[SPINE_COUNT - 1];
        if (tail.x < -90 || tail.x > w + 90 || tail.y < -90 || tail.y > h + 90) {
          kois.splice(i, 1);
        }
      }
    }

    // --- Step ASCII Thunderbolt & Full-Page Koi Feast ---
    if (feast) {
      const f = feast;
      f.elapsed += dt;
      if (f.flash > 0) f.flash = Math.max(0, f.flash - dt * 5.2);

      if (f.shudderTimer > 0 && mainEl) {
        f.shudderTimer -= dt;
        if (f.shudderTimer <= 0) {
          mainEl.style.transform = '';
        } else {
          const mag = (f.shudderTimer / 0.22) * 5;
          mainEl.style.transform = `translate(${(Math.random() - 0.5) * mag * 2}px, ${(Math.random() - 0.5) * mag * 2}px)`;
        }
      }

      const damp = Math.pow(0.955, dt * 60);
      let remaining = 0;
      let anyJustReleased = false;
      const cx = w * 0.5;
      const cy = h * 0.5;

      for (let i = 0; i < f.letters.length; i++) {
        const lt = f.letters[i];
        if (lt.eaten) continue;

        if (!lt.released) {
          remaining++;
          if (f.elapsed >= lt.releaseAt) {
            lt.released = true;
            anyJustReleased = true;
            if (lt.span) lt.span.style.opacity = '0';
          }
          continue;
        }

        remaining++;
        const dx = cx - lt.x;
        const dy = cy - lt.y;
        const swirlX = -dy * 0.032 + dx * 0.030;
        const swirlY = dx * 0.032 + dy * 0.030;
        lt.vx = (lt.vx + swirlX * dt) * damp;
        lt.vy = (lt.vy + swirlY * dt) * damp;
        lt.x = clamp(lt.x + lt.vx * dt, 24, w - 24);
        lt.y = clamp(lt.y + lt.vy * dt, 24, h - 24);
      }

      if (anyJustReleased && !f.maskCleared) {
        let allOut = true;
        for (let i = 0; i < f.letters.length; i++) {
          if (!f.letters[i].released && !f.letters[i].eaten) {
            allOut = false;
            break;
          }
        }
        if (allOut) {
          f.maskCleared = true;
          docTextRects = [];
          rebuildOpenGrid();
        }
      }

      if (f.phase !== 'returning' && (remaining === 0 || f.elapsed > 22)) {
        for (const lt of f.letters) lt.eaten = true;
        f.phase = 'returning';
        f.restoreTimer = 0.72;
      } else if (f.phase === 'returning') {
        f.restoreTimer -= dt;
        if (f.restoreTimer <= 0 && !f.restoringStarted) {
          f.restoringStarted = true;
          restoreFeastPage(f);
        }
      }
    }

    for (const pad of lilyPads) {
      let fx = 0;
      let fy = 0;
      for (const rip of ripples) {
        const dx = pad.baseX - rip.x;
        const dy = pad.baseY - rip.y;
        const dist = Math.hypot(dx, dy) || 1;
        const front = rip.age * rip.speed;
        const delta = Math.abs(front - dist);
        if (delta < 32) {
          const push = (1 - delta / 32) * (1 - rip.age / rip.maxAge) * rip.strength * 5.0;
          fx += (dx / dist) * push;
          fy += (dy / dist) * push;
        }
      }
      pad.dx = lerp(pad.dx, fx, clamp(dt * 5.5, 0, 1));
      pad.dy = lerp(pad.dy, fy, clamp(dt * 5.5, 0, 1));
    }

    const wakeDamp = Math.pow(0.94, dt * 60);
    for (let i = wakes.length - 1; i >= 0; i--) {
      const wk = wakes[i];
      wk.age += dt;
      wk.x += wk.vx * dt;
      wk.y += wk.vy * dt;
      wk.vx *= wakeDamp;
      wk.vy *= wakeDamp;
      if (wk.age >= wk.maxAge) wakes.splice(i, 1);
    }

    if (performance.now() - pointer.lastMoveTime > 90) {
      pointer.speed *= Math.pow(0.82, dt * 60);
    }
  }

  // --- Pure-ASCII Lightning Bolt Renderer ---
  function rasterizeLightningBolt() {
    if (!feast || !feast.boltCells || feast.elapsed >= 0.34) return;
    const life = 1 - feast.elapsed / 0.34;
    const flicker = feast.elapsed < 0.14 ? 1.0 : Math.sin(feast.elapsed * 95) > -0.2 ? 0.85 : 0.25;
    const alpha = life * flicker;
    for (let i = 0; i < feast.boltCells.length; i++) {
      const b = feast.boltCells[i];
      putCell(
        b.c,
        b.r,
        b.ch,
        b.core ? COLORS.boltCore : COLORS.boltGlow,
        alpha * (b.core ? 0.96 : 0.58),
        LAYER_PAD
      );
    }
  }

  // --- Full Frame Composition & Render ---
  function renderFrame(elapsed) {
    ensureOpenGrid();
    bufLayer.fill(0);

    // 1. Subtle ambient water glints (hoisted 1D trig: ~60x fewer Math.sin/cos calls!)
    const tA = elapsed * 0.40;
    const tB = elapsed * 0.28;
    const tC = elapsed * 0.20;
    for (let c = 0; c < cols; c++) {
      sinColA[c] = Math.sin(c * 0.33 + tA);
      const aC = c * 0.21 + tC;
      sinColC[c] = Math.sin(aC);
      cosColC[c] = Math.cos(aC);
    }
    for (let r = 0; r < rows; r++) {
      const rOff = r * cols;
      const cosRowB = Math.cos(r * 0.51 - tB);
      const bC = r * 0.27;
      const sinRowC = Math.sin(bC);
      const cosRowC = Math.cos(bC);
      for (let c = 0; c < cols; c++) {
        const v =
          sinColA[c] * cosRowB +
          (sinColC[c] * cosRowC - cosColC[c] * sinRowC) * 0.72;
        if (v > 1.56) {
          const idx = rOff + c;
          bufChar[idx] = v > 1.67 ? '~' : v > 1.61 ? '·' : '.';
          bufColor[idx] = COLORS.waterGlint;
          bufAlpha[idx] = 0.04 + (v - 1.56) * 0.22;
          bufLayer[idx] = LAYER_GLINT;
        }
      }
    }

    // 2. Wake particles behind swimming koi
    for (const wk of wakes) {
      const c = Math.floor(wk.x / cellW);
      const r = Math.floor(wk.y / cellH);
      const life = 1 - wk.age / wk.maxAge;
      const ch = life > 0.6 ? '~' : life > 0.3 ? '·' : '.';
      putCell(c, r, ch, COLORS.wake, wk.strength * life * 0.38, LAYER_WAKE);
    }

    // 3. Procedural ASCII Koi (Asagi -> Sanke -> Kohaku cleanly layered)
    for (const koi of kois) {
      if (koi.isRoamer) rasterizeKoi(koi);
    }
    for (const koi of kois) {
      if (!koi.isRoamer) rasterizeKoi(koi);
    }

    // 4. Water Ripples with true wave interference & per-cell user mask
    if (ripples.length > 0) {
      rippleField.fill(0);
      rippleUserMask.fill(0);
      let minC = cols,
        maxC = -1,
        minR = rows,
        maxR = -1;

      for (const rip of ripples) {
        const front = rip.age * rip.speed;
        const maxRad = front + 14;
        const minRad = Math.max(0, front - rip.band);
        const decay = Math.pow(1 - rip.age / rip.maxAge, 1.25) * rip.strength;
        if (decay < 0.015) continue;

        const rc0 = Math.max(0, Math.floor((rip.x - maxRad) / cellW));
        const rc1 = Math.min(cols - 1, Math.ceil((rip.x + maxRad) / cellW));
        const rr0 = Math.max(0, Math.floor((rip.y - maxRad) / cellH));
        const rr1 = Math.min(rows - 1, Math.ceil((rip.y + maxRad) / cellH));

        if (rc0 < minC) minC = rc0;
        if (rc1 > maxC) maxC = rc1;
        if (rr0 < minR) minR = rr0;
        if (rr1 > maxR) maxR = rr1;

        for (let r = rr0; r <= rr1; r++) {
          const py = (r + 0.5) * cellH;
          const dy = py - rip.y;
          const dySq = dy * dy;
          const rOff = r * cols;
          for (let c = rc0; c <= rc1; c++) {
            const px = (c + 0.5) * cellW;
            const dx = px - rip.x;
            const dist = Math.sqrt(dx * dx + dySq);
            if (dist > maxRad || dist < minRad) continue;

            const delta = front - dist;
            const env =
              delta < 0
                ? Math.exp(-(delta * delta) / 36)
                : Math.exp(-delta / (rip.band * 0.42));
            const wave = Math.cos(delta * rip.freq) * env * decay;
            const idx = rOff + c;
            rippleField[idx] += wave;
            if (rip.isUser) rippleUserMask[idx] = 1;
          }
        }

        if (rip.age < 0.24) {
          const ic = Math.floor(rip.x / cellW);
          const ir = Math.floor(rip.y / cellH);
          const impactCh = rip.age < 0.08 ? '*' : rip.age < 0.16 ? 'o' : '°';
          putCell(
            ic,
            ir,
            impactCh,
            COLORS.rippleBright,
            (1 - rip.age / 0.24) * rip.strength * 0.64,
            rip.isUser ? LAYER_USER_RIPPLE : LAYER_RIPPLE
          );
        }
      }

      if (maxC >= minC && maxR >= minR) {
        for (let r = minR; r <= maxR; r++) {
          const rOff = r * cols;
          for (let c = minC; c <= maxC; c++) {
            const idx = rOff + c;
            const val = rippleField[idx];
            const absV = Math.abs(val);
            if (absV < 0.09) continue;

            if (bufLayer[idx] >= LAYER_SANKE_BODY && absV < 0.44) continue;

            let ch;
            if (absV > 0.58) ch = val > 0 ? '≈' : '~';
            else if (absV > 0.38) ch = val > 0 ? '~' : '=';
            else if (absV > 0.24) ch = '-';
            else if (absV > 0.15) ch = ':';
            else ch = '·';

            const color = absV > 0.46 ? COLORS.rippleBright : COLORS.ripple;
            const alpha = clamp(absV * 0.60, 0.05, 0.50);
            putCell(c, r, ch, color, alpha, rippleUserMask[idx] ? LAYER_USER_RIPPLE : LAYER_RIPPLE);
          }
        }
      }
    }

    // 5. Floating food pellets
    for (const pel of pellets) {
      const bobX = Math.sin(elapsed * 2.1 + pel.phase) * 1.6;
      const bobY = Math.cos(elapsed * 1.7 + pel.phase) * 1.3;
      const pc = Math.floor((pel.x + bobX) / cellW);
      const pr = Math.floor((pel.y + bobY) / cellH);
      const fadeIn = clamp(pel.age / 0.25, 0, 1);
      const fadeOut = clamp((pel.maxAge - pel.age) / 1.5, 0, 1);
      const pulse = Math.sin(elapsed * 3.4 + pel.phase) > 0.25 ? '°' : '·';
      putCell(pc, pr, pulse, COLORS.pellet, 0.58 * fadeIn * fadeOut, LAYER_USER_RIPPLE);
    }

    // 5b. Full-page edible feast floating letters
    if (feast && feast.letters.length > 0) {
      const letters = feast.letters;
      for (let i = 0; i < letters.length; i++) {
        const lt = letters[i];
        if (!lt.released || lt.eaten) continue;
        const bobX = Math.sin(elapsed * 1.9 + lt.phase) * 1.3;
        const bobY = Math.cos(elapsed * 1.5 + lt.phase) * 1.1;
        const lc = Math.floor((lt.x + bobX) / cellW);
        const lr = Math.floor((lt.y + bobY) / cellH);
        putCell(lc, lr, lt.ch, lt.color, 0.90, LAYER_USER_RIPPLE);
      }
    }

    // 6. Lily pads & ASCII thunderbolt
    rasterizeLilyPads(elapsed);
    rasterizeLightningBolt();

    // 7. Paint active ASCII cells with O(1) character-aware dimming
    ctx.clearRect(0, 0, w, h);

    const baseFloor = 0.30;
    const rippleFloor = 0.42;
    const flashBoost = feast && feast.flash > 0 ? 1 + feast.flash * 0.95 : 1.0;
    let lastColor = '';
    let lastAlpha = -1;

    for (let r = 0; r < rows; r++) {
      const py = (r + 0.5) * cellH;
      const rOff = r * cols;
      for (let c = 0; c < cols; c++) {
        const idx = rOff + c;
        const layer = bufLayer[idx];
        if (layer === 0) continue;
        const ch = bufChar[idx];
        if (ch === ' ') continue;

        const open = openGrid[idx];
        const floor = layer === LAYER_USER_RIPPLE ? rippleFloor : baseFloor;
        const mask = open >= 1 ? 1 : floor + (1 - floor) * open;
        const alpha = Math.min(1, bufAlpha[idx] * mask * flashBoost);
        if (alpha < 0.015) continue;

        const color = bufColor[idx];
        if (color !== lastColor) {
          ctx.fillStyle = color;
          lastColor = color;
        }
        if (Math.abs(alpha - lastAlpha) > 0.015) {
          ctx.globalAlpha = alpha;
          lastAlpha = alpha;
        }
        ctx.fillText(ch, (c + 0.5) * cellW, py);
      }
    }

    ctx.globalAlpha = 1;
  }

  // --- Shared Tap / Click Splash Handler (returns startledAny) ---
  function triggerPondTap(x, y, blocked, allowPellet) {
    if (reducedMotion) return false;

    spawnRipple(x, y, {
      maxAge: 2.75,
      speed: isPortraitPond ? 98 : 116,
      strength: 0.92,
      band: isPortraitPond ? 56 : 72,
      freq: 0.22,
      isUser: true,
    });

    let startledAny = false;
    for (const koi of kois) {
      const { minDist } = minDistToSpine(koi, x, y);
      const radius = isPortraitPond ? 88 : koi.isRoamer ? 105 : 125;
      if (minDist < radius) {
        startledAny = true;
        const intensity = clamp(1 - minDist / radius, 0.3, 1.0);
        koi.fleeEnergy = Math.max(koi.fleeEnergy, (koi.isRoamer ? 0.38 : 0.5) + intensity * 0.45);
        const awayAngle = Math.atan2(koi.y - y, koi.x - x);
        koi.angle = wrapAngle(
          koi.angle + wrapAngle(awayAngle - koi.angle) * (0.4 + intensity * 0.45)
        );
      }
    }

    if (allowPellet && !startledAny && !blocked && openAt(x, y) > 0.55) {
      spawnPellet(x, y);
    }
    return startledAny;
  }

  // --- Resize & Initialization ---
  function measureFontMetrics() {
    fontSize = w < 600 ? 10.5 : 12;
    fontStr = `400 ${fontSize}px "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`;
    ctx.font = fontStr;
    const measured = ctx.measureText('M').width;
    cellW = measured > 4 ? measured : fontSize * 0.605;
    cellH = Math.round(fontSize * 1.14);
  }

  function resize(force = false) {
    const nextDPR = Math.min(window.devicePixelRatio || 1, 2);
    const nextW = window.innerWidth;
    const nextH = window.innerHeight;

    // Ignore mobile browser URL-bar height-only scroll resizes so koi & pads stay steady
    if (!force && coarsePointer && Math.abs(nextW - w) < 2 && nextDPR === DPR) {
      updateContentRect();
      collectTextRects();
      return;
    }

    if (!force && Math.abs(nextW - w) < 2 && Math.abs(nextH - h) < 2 && nextDPR === DPR) {
      updateContentRect();
      collectTextRects();
      return;
    }

    const prevW = w;
    const prevH = h;
    const prevPortrait = isPortraitPond;
    DPR = nextDPR;
    w = nextW;
    h = nextH;

    canvas.width = Math.floor(w * DPR);
    canvas.height = Math.floor(h * DPR);
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);

    measureFontMetrics();
    ctx.font = fontStr;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    cols = Math.ceil(w / cellW);
    rows = Math.ceil(h / cellH);

    const total = cols * rows;
    bufChar = new Array(total);
    bufColor = new Array(total);
    bufAlpha = new Float32Array(total);
    bufLayer = new Uint8Array(total);
    rippleField = new Float32Array(total);
    rippleUserMask = new Uint8Array(total);
    openGrid = new Float32Array(total);
    sinColA = new Float32Array(cols);
    sinColC = new Float32Array(cols);
    cosColC = new Float32Array(cols);

    updateContentRect();
    collectTextRects();
    rebuildOpenGrid();
    buildLilyPads();

    if (kois.length === 0 || (prevW > 0 && prevPortrait !== isPortraitPond)) {
      initKois();
    } else if (prevW > 0 && prevH > 0) {
      const s = computeKoiScale();
      const sx = w / prevW;
      const sy = h / prevH;
      for (const koi of kois) {
        koi.x *= sx;
        koi.y *= sy;
        const mult = isPortraitPond
          ? koi.id === 0 ? 170 : 156
          : koi.isRoamer ? 154 : koi.id === 0 ? 188 : 180;
        const rMult = isPortraitPond
          ? koi.id === 0 ? 18.5 : 17.2
          : koi.isRoamer ? 17.2 : koi.id === 0 ? 21 : 20;
        koi.length = mult * s;
        koi.rMax = rMult * s;
        koi.segLen = koi.length / (SPINE_COUNT - 1);
        koi.baseSpeed = (koi.isRoamer ? 26 : koi.id === 0 ? 35 : 32) * s;
        for (const p of koi.spine) {
          p.x *= sx;
          p.y *= sy;
        }
        rebuildRenderSpine(koi);
      }
    }

    renderFrame(performance.now() * 0.001);
    canvas.classList.add('is-ready');
  }

  function resetPointerState() {
    pointer.active = false;
    pointer.isDown = false;
    pointer.isTouch = false;
    pointer.dragWater = false;
    pointer.pendingPellet = false;
    pointer.pendingTouchTap = false;
    pointer.speed = 0;
  }

  // --- Event Listeners ---
  window.addEventListener(
    'pointermove',
    (e) => {
      const now = performance.now();
      const dt = Math.max(0.008, (now - pointer.lastMoveTime) * 0.001);
      const isTouch = e.pointerType === 'touch';
      pointer.isTouch = isTouch;

      if (pointer.active) {
        const dx = e.clientX - pointer.x;
        const dy = e.clientY - pointer.y;
        pointer.vx = dx / dt;
        pointer.vy = dy / dt;
        pointer.speed = Math.hypot(pointer.vx, pointer.vy);

        if (pointer.isDown) {
          pointer.dragDist += Math.hypot(dx, dy);
          if (
            !reducedMotion &&
            !isTouch &&
            pointer.dragWater &&
            pointer.dragDist > 12 &&
            now - pointer.lastDragTime > 64
          ) {
            pointer.lastDragTime = now;
            spawnRipple(e.clientX, e.clientY, {
              maxAge: 1.5,
              speed: 84,
              strength: 0.44,
              band: 40,
              freq: 0.25,
              isUser: true,
            });
          }
        } else if (
          !reducedMotion &&
          !isTouch &&
          pointer.speed > 340 &&
          now - pointer.lastWakeTime > 130 &&
          openAt(e.clientX, e.clientY) > 0.72
        ) {
          pointer.lastWakeTime = now;
          spawnRipple(e.clientX, e.clientY, {
            maxAge: 1.15,
            speed: 68,
            strength: 0.22,
            band: 30,
            freq: 0.28,
          });
        }
      }

      pointer.x = e.clientX;
      pointer.y = e.clientY;
      pointer.active = true;
      pointer.lastMoveTime = now;
    },
    { passive: true }
  );

  document.documentElement.addEventListener('pointerleave', resetPointerState);
  window.addEventListener('pointercancel', resetPointerState);
  window.addEventListener('blur', resetPointerState);

  window.addEventListener(
    'pointerdown',
    (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      const x = e.clientX;
      const y = e.clientY;
      const isTouch = e.pointerType === 'touch';

      pointer.isDown = true;
      pointer.isTouch = isTouch;
      pointer.x = x;
      pointer.y = y;
      pointer.downX = x;
      pointer.downY = y;
      pointer.dragDist = 0;
      pointer.active = !isTouch;

      // Only treat truly interactive controls as blocked — NOT empty whitespace inside block elements
      const tappedInteractive =
        e.target && typeof e.target.closest === 'function'
          ? Boolean(e.target.closest('a, button, code'))
          : false;
      const inOpenWater = openAt(x, y) > 0.55;

      if (isTouch) {
        // Defer mobile taps to pointerup so vertical scrolling never triggers splash rings
        pointer.dragWater = false;
        pointer.pendingTouchTap = !tappedInteractive;
        return;
      }

      // Guard desktop drag-trails to open water so text selection stays quiet
      pointer.dragWater = !tappedInteractive && inOpenWater && !isInsideContentBox(x, y, 8);

      const startledAny = triggerPondTap(x, y, tappedInteractive, false);
      pointer.pendingPellet = !startledAny && !tappedInteractive && inOpenWater;
    },
    { passive: true }
  );

  window.addEventListener(
    'pointerup',
    (e) => {
      const isTouch = e.pointerType === 'touch';
      if (isTouch) {
        if (pointer.pendingTouchTap && pointer.dragDist < 10) {
          const x = e.clientX;
          const y = e.clientY;
          let nearKoi = false;
          for (const koi of kois) {
            if (minDistToSpine(koi, x, y).minDist < 62) {
              nearKoi = true;
              break;
            }
          }
          // Tap on a koi pokes it; tap in any open whitespace ripples & feeds
          if (nearKoi || openAt(x, y) > 0.55) {
            triggerPondTap(x, y, false, !nearKoi);
          }
        }
        resetPointerState();
        return;
      }

      if (pointer.pendingPellet && pointer.dragDist < 14 && !reducedMotion) {
        spawnPellet(e.clientX, e.clientY);
      }
      pointer.isDown = false;
      pointer.dragWater = false;
      pointer.pendingPellet = false;
    },
    { passive: true }
  );

  window.addEventListener(
    'scroll',
    () => {
      maskDirty = true;
      if (reducedMotion) renderFrame(performance.now() * 0.001);
    },
    { passive: true }
  );

  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => resize(false), 110);
  });

  // Refresh exact line rects after fonts finish loading (catches Inter reflows too!)
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => {
      const prevW = cellW;
      measureFontMetrics();
      if (Math.abs(cellW - prevW) > 0.25) {
        resize(true);
      } else {
        updateContentRect();
        collectTextRects();
        if (isPortraitPond) buildLilyPads();
        if (reducedMotion) renderFrame(performance.now() * 0.001);
      }
    });
  }

  // Re-collect exact text line rects once the 420ms staggered .reveal entrance settles
  setTimeout(() => {
    updateContentRect();
    collectTextRects();
    if (isPortraitPond) buildLilyPads();
    if (reducedMotion) renderFrame(performance.now() * 0.001);
  }, 680);

  // --- Main Loop (calm filmic 30fps cap + clean pause/resume on visibility & bfcache) ---
  resize(true);

  const FRAME_INTERVAL = 1000 / 30;
  let rafId = 0;
  let lastFrameTime = performance.now();

  function loop(now) {
    rafId = 0;
    if (document.hidden || reducedMotion) return;
    rafId = requestAnimationFrame(loop);

    const elapsedMs = now - lastFrameTime;
    if (elapsedMs < FRAME_INTERVAL - 2) return;

    const dt = Math.min(0.06, Math.max(0.001, elapsedMs * 0.001));
    lastFrameTime = now;
    const elapsed = now * 0.001;

    stepKois(dt, elapsed, true);
    stepEnvironment(dt);
    renderFrame(elapsed);
  }

  function startLoop() {
    if (reducedMotion || document.hidden || rafId) return;
    lastFrameTime = performance.now();
    rafId = requestAnimationFrame(loop);
  }

  function stopLoop() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopLoop();
    else startLoop();
  });

  window.addEventListener('pagehide', () => {
    resetPointerState();
    stopLoop();
  });

  window.addEventListener('pageshow', () => {
    resetPointerState();
    startLoop();
  });

  // --- Full-Page Edible Text Feast helpers ---
  function buildAsciiLightningBolt(targetX, targetY) {
    const boltCells = [];
    const targetC = clamp(Math.floor(targetX / cellW), 4, cols - 5);
    const targetR = clamp(Math.floor(targetY / cellH), 4, rows - 4);
    let curC = clamp(targetC + Math.round((Math.random() - 0.5) * 14), 3, cols - 4);

    // Main jagged trunk from top of viewport straight into Nathan Audegond
    for (let r = 0; r <= targetR; r++) {
      const rem = Math.max(1, targetR - r);
      const pull = (targetC - curC) / rem;
      const jitter = r < targetR - 2 ? (Math.random() - 0.5) * 2.4 : 0;
      const step = Math.round(clamp(pull + jitter, -2, 2));
      const nextC = r === targetR ? targetC : clamp(curC + step, 1, cols - 2);
      const ch = nextC > curC ? '\\' : nextC < curC ? '/' : '|';
      boltCells.push({ c: nextC, r, ch: r === targetR ? '*' : ch, core: true });
      boltCells.push({ c: nextC - 1, r, ch: ':', core: false });
      boltCells.push({ c: nextC + 1, r, ch: ':', core: false });

      // Spawn 2-3 forked side branches midway down
      if (r > 2 && r < targetR - 2 && Math.random() < 0.28) {
        const dir = Math.random() < 0.5 ? -1 : 1;
        let bc = nextC;
        const bLen = 3 + Math.floor(Math.random() * 4);
        for (let k = 1; k <= bLen && r + k < rows - 1; k++) {
          bc = clamp(bc + dir * (Math.random() < 0.75 ? 1 : 0), 1, cols - 2);
          boltCells.push({
            c: bc,
            r: r + k,
            ch: dir > 0 ? '\\' : '/',
            core: k <= 2,
          });
        }
      }
      curC = nextC;
    }

    // Impact corona around the strike point
    const corona = [
      [-2, 0, '~'], [-1, 0, '+'], [1, 0, '+'], [2, 0, '~'],
      [-1, -1, '\\'], [1, -1, '/'], [-1, 1, '/'], [1, 1, '\\'],
    ];
    for (const [dc, dr, ch] of corona) {
      boltCells.push({ c: targetC + dc, r: targetR + dr, ch, core: false });
    }
    return boltCells;
  }

  function unwrapFeastDOM(f) {
    if (!f) return;
    if (mainEl) {
      mainEl.style.transform = '';
      mainEl.style.transition = '';
    }
    if (f.footerEl) {
      f.footerEl.style.borderTopColor = '';
      f.footerEl.style.transition = '';
    }
    for (const wItem of f.wrappedNodes) {
      if (wItem.wrap && wItem.wrap.parentNode) {
        wItem.wrap.parentNode.replaceChild(document.createTextNode(wItem.originalText), wItem.wrap);
      }
    }
    f.wrappedNodes.length = 0;
  }

  function restoreFeastPage(f) {
    if (f.footerEl) {
      f.footerEl.style.transition = 'border-color 0.7s ease 0.35s';
      f.footerEl.style.borderTopColor = '';
    }
    spawnRipple(w * 0.5, h * 0.45, {
      maxAge: 2.6,
      speed: 120,
      strength: 0.55,
      band: 64,
      freq: 0.22,
      isUser: true,
    });

    const total = f.letters.length || 1;
    let maxDelay = 0;
    for (let i = 0; i < f.letters.length; i++) {
      const lt = f.letters[i];
      if (!lt.span) continue;
      const delay = Math.round((i / total) * 520);
      if (delay > maxDelay) maxDelay = delay;
      lt.span.style.transition = `opacity 0.55s cubic-bezier(0.23, 1, 0.32, 1) ${delay}ms`;
      lt.span.style.opacity = '1';
    }

    f.cleanupTimer = setTimeout(() => {
      if (feast !== f) return;
      unwrapFeastDOM(f);
      feast = null;
      updateContentRect();
      collectTextRects();
      rebuildOpenGrid();
    }, maxDelay + 620);
  }

  function resetFeast() {
    if (!feast) return;
    if (feast.cleanupTimer) clearTimeout(feast.cleanupTimer);
    unwrapFeastDOM(feast);
    feast = null;
    for (let i = kois.length - 1; i >= 0; i--) {
      if (kois[i].isGuest) kois.splice(i, 1);
    }
    updateContentRect();
    collectTextRects();
    rebuildOpenGrid();
    renderFrame(performance.now() * 0.001);
  }

  function triggerThunderboltFeast(strikeEl) {
    if (reducedMotion || !mainEl || feast) return false;
    if (
      typeof document.createTreeWalker !== 'function' ||
      typeof document.createRange !== 'function' ||
      typeof NodeFilter === 'undefined'
    ) {
      return false;
    }

    const targetEl = strikeEl || mainEl.querySelector('h1') || mainEl;
    const tRect = targetEl.getBoundingClientRect();
    const originX = tRect.left + tRect.width * 0.5;
    const originY = tRect.top + tRect.height * 0.5;

    // 1. Collect all non-empty text nodes inside <main>
    const walker = document.createTreeWalker(mainEl, NodeFilter.SHOW_TEXT);
    const textNodes = [];
    let node;
    while ((node = walker.nextNode())) {
      if (node.nodeValue && /\S/.test(node.nodeValue)) {
        textNodes.push(node);
      }
    }
    if (!textNodes.length) return false;

    // 2. Measure every character's exact viewport position & ink shade before wrapping
    const range = document.createRange();
    const letters = [];
    const wrappedNodes = [];

    for (const tn of textNodes) {
      const raw = tn.nodeValue;
      const parent = tn.parentElement;
      const color =
        parent && window.getComputedStyle
          ? window.getComputedStyle(parent).color || COLORS.letter
          : COLORS.letter;

      const wrap = document.createElement('span');
      wrap.setAttribute('data-ink-hidden', 'true');
      const frag = document.createDocumentFragment();

      for (let i = 0; i < raw.length; i++) {
        const ch = raw[i];
        if (/\s/.test(ch)) {
          frag.appendChild(document.createTextNode(ch));
          continue;
        }
        let cx = originX;
        let cy = originY;
        try {
          range.setStart(tn, i);
          range.setEnd(tn, i + 1);
          const r = range.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) {
            cx = r.left + r.width * 0.5;
            cy = r.top + r.height * 0.5;
          }
        } catch (_) {}

        const sp = document.createElement('span');
        sp.textContent = ch;
        sp.style.display = 'inline';
        frag.appendChild(sp);

        const dist = Math.hypot(cx - originX, cy - originY);
        const outAng = Math.atan2(cy - originY, cx - originX) + (Math.random() - 0.5) * 0.55;
        const blast = clamp(320 - dist * 0.35, 105, 310) + Math.random() * 80;

        letters.push({
          ch,
          x: cx,
          y: cy,
          vx: Math.cos(outAng) * blast,
          vy: Math.sin(outAng) * blast,
          color,
          phase: Math.random() * Math.PI * 2,
          releaseAt: 0.06 + dist / 2600,
          released: false,
          eaten: false,
          span: sp,
        });
      }

      wrap.appendChild(frag);
      tn.parentNode.replaceChild(wrap, tn);
      wrappedNodes.push({ wrap, originalText: raw });
    }

    const footerEl = mainEl.querySelector('footer');
    if (footerEl) {
      footerEl.style.transition = 'border-color 0.35s ease 0.12s';
      footerEl.style.borderTopColor = 'transparent';
    }

    // 3. Strike with a jagged branching ASCII thunderbolt + impact shockwave
    const boltCells = buildAsciiLightningBolt(originX, originY);
    spawnRipple(originX, originY, {
      maxAge: 3.0,
      speed: 210,
      strength: 1.0,
      band: 86,
      freq: 0.19,
      isUser: true,
    });

    // 4. Summon guest koi from offscreen edges to join the feast
    const s = computeKoiScale();
    const guestSpecs = isPortraitPond
      ? [
          { style: 'kohaku', sx: -50, sy: h * 0.32, ex: -140, ey: h * 0.25 },
          { style: 'asagi', sx: w + 50, sy: h * 0.68, ex: w + 140, ey: h * 0.75 },
        ]
      : [
          { style: 'kohaku', sx: -50, sy: h * 0.24, ex: -150, ey: h * 0.20 },
          { style: 'sanke', sx: w + 50, sy: h * 0.74, ex: w + 150, ey: h * 0.78 },
          { style: 'asagi', sx: w * 0.52, sy: -50, ex: w * 0.52, ey: -150 },
        ];

    guestSpecs.forEach((gs, gIdx) => {
      const ang = Math.atan2(h * 0.5 - gs.sy, w * 0.5 - gs.sx);
      const gk = createKoi({
        id: 10 + gIdx,
        side: gs.style === 'asagi' ? 'roam' : gIdx % 2 === 0 ? 'left' : 'right',
        style: gs.style,
        length: (isPortraitPond ? 158 : 176) * s,
        rMax: (isPortraitPond ? 17.5 : 19.5) * s,
        x: gs.sx,
        y: gs.sy,
        angle: ang,
        baseSpeed: 36 * s,
      });
      gk.isGuest = true;
      gk.exitX = gs.ex;
      gk.exitY = gs.ey;
      kois.push(gk);
    });

    feast = {
      phase: 'eating',
      elapsed: 0,
      maskCleared: false,
      restoreTimer: 0,
      restoringStarted: false,
      cleanupTimer: null,
      flash: 1.0,
      shudderTimer: 0.22,
      boltCells,
      footerEl,
      letters,
      wrappedNodes,
    };
    return true;
  }

  // --- Wire hidden ASCII Thunderbolt trigger exclusively to NA29 ---
  const thunderTrigger = document.querySelector('[data-thunder-trigger]');
  if (thunderTrigger) {
    const baseLabel = (thunderTrigger.textContent || 'NA29').trim();
    const sparkGlyphs = ['/', '\\', '*', '~', '+'];
    let sparkTimer = null;

    function runMicroSpark() {
      if (reducedMotion || document.hidden || feast || !thunderTrigger.isConnected) {
        scheduleNextSpark(6500);
        return;
      }
      // Two crisp 58ms ASCII crackle frames foreshadowing the thunderbolt
      const chars = baseLabel.split('');
      const i1 = Math.floor(Math.random() * chars.length);
      const i2 = (i1 + 1 + Math.floor(Math.random() * (chars.length - 1))) % chars.length;

      thunderTrigger.classList.add('is-spark');
      const f1 = chars.slice();
      f1[i1] = sparkGlyphs[Math.floor(Math.random() * sparkGlyphs.length)];
      thunderTrigger.textContent = f1.join('');

      setTimeout(() => {
        if (feast) return;
        const f2 = chars.slice();
        f2[i2] = sparkGlyphs[Math.floor(Math.random() * sparkGlyphs.length)];
        thunderTrigger.textContent = f2.join('');
      }, 60);

      setTimeout(() => {
        thunderTrigger.classList.remove('is-spark');
        if (!feast) thunderTrigger.textContent = baseLabel;
        scheduleNextSpark(6200 + Math.random() * 2800);
      }, 175);
    }

    function scheduleNextSpark(delayMs) {
      clearTimeout(sparkTimer);
      if (reducedMotion) return;
      sparkTimer = setTimeout(runMicroSpark, delayMs);
    }

    // First quiet spark after ~3.6s so attentive visitors catch it while reading
    scheduleNextSpark(3600);

    thunderTrigger.addEventListener('click', (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      clearTimeout(sparkTimer);
      thunderTrigger.classList.remove('is-spark');
      if (!feast) thunderTrigger.textContent = baseLabel;
      triggerThunderboltFeast(thunderTrigger);
      scheduleNextSpark(14000);
    });
  }

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && feast) {
      resetFeast();
    }
  });

  startLoop();
})();
