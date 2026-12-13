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
  // yet stay coherent during window resizes.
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
  let isMobileLayout = false;

  // Cell frame buffers (reallocated on resize)
  let bufChar = [];
  let bufColor = [];
  let bufAlpha = new Float32Array(0);
  let bufLayer = new Uint8Array(0);
  let rippleField = new Float32Array(0);
  let rippleUserMask = new Uint8Array(0);

  // Tight content bounds (actual text region, excluding mobile top/bottom pond windows)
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

  // --- Sumi-e Japanese Ink Palette (restrained, never brighter than page typography) ---
  const COLORS = {
    waterGlint: '#d8d6cf',
    ripple: '#d4d7d5',
    rippleBright: '#e4e3de',
    wake: '#b5b7b4',
    pellet: '#d6ccb4',
    padEdge: '#4c5948',
    padInner: '#394536',
    padVein: '#43503f',

    // Left / top hero koi: Kohaku (bone ivory + restrained vermilion)
    kohakuBase: '#d4d2cb',
    kohakuRidge: '#dfddd6',
    kohakuSpot: '#c85d3c',
    kohakuSpotBright: '#d66d4b',
    kohakuFin: '#b5b3ac',

    // Right / bottom hero koi: Yamabuki / Sanke (warm ash + antique ochre + sumi)
    sankeBase: '#ceccc5',
    sankeRidge: '#dad8d1',
    sankeGold: '#b8914e',
    sankeGoldBright: '#c9a25e',
    sankeAccent: '#b55e3f',
    sankeSumi: '#5a5853',
    sankeFin: '#b0aa9d',

    // Desktop-only 3rd koi: Asagi (quiet cool mist-silver + slate-indigo)
    asagiBase: '#aeb4b2',
    asagiRidge: '#bcc2c0',
    asagiSlate: '#677e8c',
    asagiSlateBright: '#78909e',
    asagiFin: '#919997',
  };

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

  // --- Measure tight text bounds so open top/bottom pond windows shine at 100% ---
  function updateContentRect() {
    if (!mainEl) {
      contentRect = { left: w * 0.25, right: w * 0.75, top: 80, bottom: h - 80, hasMargins: w > 900 };
      isMobileLayout = !contentRect.hasMargins && w < 760;
      return;
    }

    const mr = mainEl.getBoundingClientRect();
    const cs = window.getComputedStyle ? window.getComputedStyle(mainEl) : null;
    const padL = cs ? parseFloat(cs.paddingLeft) || 20 : 20;
    const padR = cs ? parseFloat(cs.paddingRight) || 20 : 20;

    const firstEl = mainEl.firstElementChild;
    const lastEl = mainEl.lastElementChild;
    const top = firstEl ? firstEl.getBoundingClientRect().top : mr.top;
    const bottom = lastEl ? lastEl.getBoundingClientRect().bottom : mr.bottom;
    const left = mr.left + padL;
    const right = mr.right - padR;

    const leftMargin = left;
    const rightMargin = w - right;
    const hasMargins = leftMargin >= 115 && rightMargin >= 115;

    contentRect = { left, right, top, bottom, hasMargins };
    isMobileLayout = !hasMargins && w < 760;
  }

  // Returns 0.0 inside text block, 1.0 in open pond water (smooth feather)
  function openWaterFactor(px, py) {
    const padX = isMobileLayout ? 10 : 20;
    const padY = isMobileLayout ? 14 : 16;
    const dx = Math.max(contentRect.left - padX - px, 0, px - (contentRect.right + padX));
    const dy = Math.max(contentRect.top - padY - py, 0, py - (contentRect.bottom + padY));
    const dist = Math.hypot(dx, dy);
    const feather = isMobileLayout ? 42 : 62;
    if (dist >= feather) return 1.0;
    const s = dist / feather;
    return s * s * (3 - 2 * s);
  }

  function contentMask(px, py, isUserRipple) {
    const open = openWaterFactor(px, py);
    if (open >= 1.0) return 1.0;
    const floor = isMobileLayout
      ? (isUserRipple ? 0.34 : 0.18)
      : (isUserRipple ? 0.38 : 0.24);
    return floor + (1 - floor) * open;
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

  // --- Floating Food Pellets (hidden click-in-calm-water Easter egg) ---
  const pellets = [];

  function spawnPellet(x, y) {
    pellets.push({
      x,
      y,
      age: 0,
      maxAge: 9.5,
      phase: Math.random() * Math.PI * 2,
    });
    if (pellets.length > 4) pellets.shift();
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

    function fitsWithoutOverlap(cx, cy, r) {
      if (cx - r < 6 || cx + r > w - 6 || cy - r < 6 || cy + r > h - 6) return false;
      if (isInsideContentBox(cx, cy, r + 10)) return false;
      for (const p of lilyPads) {
        if (Math.hypot(cx - p.baseX, cy - p.baseY) < r + p.radius + 8) return false;
      }
      return true;
    }

    // Mobile portrait layout: delicate pads tucked cleanly in top & bottom open pond windows
    if (!contentRect.hasMargins) {
      const topSpace = Math.max(0, contentRect.top - 10);
      const bottomSpace = Math.max(0, h - contentRect.bottom - 10);

      if (topSpace >= 58) {
        const r1 = clamp(topSpace * 0.26, 19, 27);
        const onRight = rng() < 0.6;
        const cx = onRight ? w - r1 - 16 - rng() * 24 : r1 + 16 + rng() * 24;
        const cy = clamp(topSpace * 0.44, r1 + 8, topSpace - r1 - 6);
        if (fitsWithoutOverlap(cx, cy, r1)) {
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
        }
      }

      if (bottomSpace >= 52) {
        const r2 = clamp(bottomSpace * 0.28, 18, 25);
        const onLeft = lilyPads.length > 0 ? lilyPads[0].baseX > w * 0.5 : rng() < 0.5;
        const cx = onLeft ? r2 + 18 + rng() * 26 : w - r2 - 18 - rng() * 26;
        const cy = clamp(
          contentRect.bottom + bottomSpace * 0.56,
          contentRect.bottom + r2 + 8,
          h - r2 - 8
        );
        if (fitsWithoutOverlap(cx, cy, r2)) {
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
        if (fitsWithoutOverlap(cx, cy, primaryR)) {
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
            if (fitsWithoutOverlap(cx, cy, compR)) {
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

  // Reusable precomputed segment cache (eliminates inner-loop Math.sqrt calls)
  const segCache = Array.from({ length: SPINE_COUNT - 1 }, () => ({
    ax: 0,
    ay: 0,
    abx: 0,
    aby: 0,
    abLenSq: 1,
    fx: 1,
    fy: 0,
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
    if (isMobileLayout) return clamp(w / 560, 0.62, 0.76);
    return clamp(w / 1280, 0.78, 1.08);
  }

  function initKois() {
    const s = computeKoiScale();

    if (isMobileLayout) {
      // Portrait mobile choreography: 2 sleek koi framing the top & bottom pond windows
      const topBandY = clamp(contentRect.top * 0.48, 34, 68);
      const bottomBandY = clamp(
        contentRect.bottom + (h - contentRect.bottom) * 0.52,
        h - 76,
        h - 32
      );
      kois = [
        createKoi({
          id: 0,
          side: 'left',
          style: 'kohaku',
          length: 174 * s,
          rMax: 19.2 * s,
          x: w * 0.32,
          y: topBandY,
          angle: 0.12,
          baseSpeed: 34 * s,
          swimPhase: 0.4,
        }),
        createKoi({
          id: 1,
          side: 'right',
          style: 'sanke',
          length: 166 * s,
          rMax: 18.2 * s,
          x: w * 0.7,
          y: bottomBandY,
          angle: Math.PI - 0.14,
          baseSpeed: 31 * s,
          swimPhase: 3.1,
        }),
      ];
    } else {
      const leftX = contentRect.hasMargins ? contentRect.left * 0.52 : w * 0.24;
      const rightX = contentRect.hasMargins
        ? contentRect.right + (w - contentRect.right) * 0.48
        : w * 0.76;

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
    if (isMobileLayout) {
      // Dedicated top & bottom pond sanctuaries on portrait phones
      if (koi.side === 'left') {
        const topY = clamp(contentRect.top * 0.48, 34, 72);
        return { cx: w * 0.5, cy: topY, rx: w * 0.38, ry: Math.max(24, topY * 0.55), strength: 1.05 };
      }
      const bottomY = clamp(
        contentRect.bottom + Math.max(28, (h - contentRect.bottom) * 0.5),
        h - 86,
        h - 32
      );
      return { cx: w * 0.5, cy: bottomY, rx: w * 0.38, ry: 34, strength: 1.05 };
    }

    if (koi.isRoamer) {
      const orbit = elapsed * 0.09 + 0.9;
      const cx = w * 0.5 + Math.cos(orbit) * (w * 0.35);
      const cy = h * 0.5 + Math.sin(orbit * 1.45) * (h * 0.37);
      return { cx, cy, rx: Math.max(95, w * 0.16), ry: Math.max(80, h * 0.16), strength: 0.66 };
    }

    if (contentRect.hasMargins) {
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

    if (koi.side === 'left') {
      return { cx: w * 0.32, cy: h * 0.22, rx: w * 0.34, ry: h * 0.22, strength: 0.55 };
    }
    return { cx: w * 0.68, cy: h * 0.78, rx: w * 0.34, ry: h * 0.22, strength: 0.55 };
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

      // Periodic relaxed roaming window so koi occasionally cruise across the pond
      const cycle = koi.roamClock % 28;
      const roaming = cycle > 23.0;

      // 1. Gentle layered sinusoidal wander
      koi.wanderPhase += dt * koi.wanderRate;
      const wanderTurn =
        Math.sin(koi.wanderPhase) * 0.38 +
        Math.sin(koi.wanderPhase * 0.47 + koi.id * 2.1) * 0.24;

      let steerX = Math.cos(koi.angle + wanderTurn * 0.6);
      let steerY = Math.sin(koi.angle + wanderTurn * 0.6);

      // 2. Soft home-territory attractor
      const home = getHomeRegion(koi, elapsed);
      const hx = (koi.x - home.cx) / home.rx;
      const hy = (koi.y - home.cy) / home.ry;
      const hDist = Math.hypot(hx, hy);
      if (hDist > 0.85) {
        const pull =
          Math.min(2.1, (hDist - 0.85) * 1.1) *
          home.strength *
          (roaming && !koi.isRoamer ? 0.2 : 1.0) *
          (1 - koi.fleeEnergy * 0.78);
        const toHomeAngle = Math.atan2(home.cy - koi.y, home.cx - koi.x);
        steerX += Math.cos(toHomeAngle) * pull;
        steerY += Math.sin(toHomeAngle) * pull;
      }

      // 3. Soft viewport boundary avoidance
      const wallPad = isMobileLayout ? 30 : koi.isRoamer ? 56 : 68;
      if (koi.x < wallPad) steerX += ((wallPad - koi.x) / wallPad) * 2.6;
      if (koi.x > w - wallPad) steerX -= ((koi.x - (w - wallPad)) / wallPad) * 2.6;
      if (koi.y < wallPad) steerY += ((wallPad - koi.y) / wallPad) * 2.6;
      if (koi.y > h - wallPad) steerY -= ((koi.y - (h - wallPad)) / wallPad) * 2.6;

      // 4. Gentle separation from other koi
      for (const other of kois) {
        if (other === koi) continue;
        const dx = koi.x - other.x;
        const dy = koi.y - other.y;
        const dist = Math.hypot(dx, dy);
        const minSep = isMobileLayout ? 76 : other.isRoamer !== koi.isRoamer ? 88 : 115;
        if (dist > 1 && dist < minSep) {
          const push = ((minSep - dist) / minSep) * (other.isRoamer !== koi.isRoamer ? 0.65 : 1.15);
          steerX += (dx / dist) * push;
          steerY += (dy / dist) * push;
        }
      }

      // 5. Curious food-pellet attraction
      let chasingFood = false;
      if (allowInteractions && koi.fleeEnergy < 0.25 && pellets.length > 0) {
        let bestPelletIdx = -1;
        let bestPelletDist = isMobileLayout ? 280 : koi.isRoamer ? 340 : 440;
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
          if (bestPelletDist < 22) {
            pellets.splice(bestPelletIdx, 1);
            spawnRipple(pel.x, pel.y, {
              maxAge: 1.8,
              speed: 80,
              strength: 0.62,
              band: 46,
              freq: 0.26,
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

      // 6. Cursor avoidance across full spine (desktop hover)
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

      // Smooth angular steering
      const desiredAngle = Math.atan2(steerY, steerX);
      const angleDiff = wrapAngle(desiredAngle - koi.angle);
      const maxTurnRate = fleeingNow
        ? 5.8
        : koi.fleeEnergy > 0.2
          ? 3.8
          : chasingFood
            ? 2.6
            : koi.isRoamer
              ? 1.45
              : 1.75;
      const turnDelta = clamp(angleDiff * (fleeingNow ? 6.0 : 2.3), -maxTurnRate, maxTurnRate);
      koi.angle = wrapAngle(koi.angle + turnDelta * dt);

      // Burst-and-glide swimming cadence
      koi.glidePhase += dt * koi.glideRate;
      const rawBeat = 0.5 + 0.5 * Math.sin(koi.glidePhase);
      const naturalStroke = Math.pow(rawBeat, 1.65);
      const desiredStroke = clamp(
        naturalStroke + koi.fleeEnergy * 1.1 + (chasingFood ? 0.38 : 0),
        0,
        1
      );
      koi.strokeEffort = lerp(koi.strokeEffort, desiredStroke, clamp(dt * 4.5, 0, 1));

      const cruiseMult = 0.68 + koi.strokeEffort * 0.52 + (chasingFood ? 0.22 : 0);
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
      koi.x = clamp(koi.x, -36, w + 36);
      koi.y = clamp(koi.y, -36, h + 36);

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

      // Build undulating render spine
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

      // Subtle trailing wake glyphs
      if (allowInteractions) {
        koi.wakeAccum += dt * ((koi.isRoamer ? 0.4 : 0.6) + koi.strokeEffort * 0.55 + koi.fleeEnergy * 2.5);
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

  // --- Calico Patterning in body-local (u, v) ---
  function koiColorAt(koi, u, v, thickness) {
    if (koi.style === 'asagi') {
      const dBack = Math.hypot((u - 0.36) * 3.1, v * 1.65);
      const dTailMark = Math.hypot((u - 0.62) * 5.8, (v - 0.14) * 1.9);
      if (dBack < 0.72 || dTailMark < 0.65) {
        return thickness > 0.78 ? COLORS.asagiSlateBright : COLORS.asagiSlate;
      }
      return thickness > 0.84 ? COLORS.asagiRidge : COLORS.asagiBase;
    }

    if (koi.style === 'kohaku') {
      const dCrown = Math.hypot((u - 0.11) * 8.2, v * 2.1);
      const dSaddle1 = Math.hypot((u - 0.35) * 4.0, (v + 0.18) * 1.35);
      const dSaddle2 = Math.hypot((u - 0.60) * 5.0, (v - 0.22) * 1.45);
      if (dCrown < 0.78 || dSaddle1 < 0.86 || dSaddle2 < 0.74) {
        return thickness > 0.78 ? COLORS.kohakuSpotBright : COLORS.kohakuSpot;
      }
      return thickness > 0.84 ? COLORS.kohakuRidge : COLORS.kohakuBase;
    }

    const dGold1 = Math.hypot((u - 0.18) * 4.8, (v - 0.12) * 1.5);
    const dGold2 = Math.hypot((u - 0.45) * 4.1, (v + 0.18) * 1.4);
    const dAccent = Math.hypot((u - 0.30) * 7.2, (v - 0.38) * 1.8);
    const dSumi = Math.hypot((u - 0.56) * 8.5, (v + 0.30) * 2.1);

    if (dSumi < 0.62) return COLORS.sankeSumi;
    if (dAccent < 0.68) return COLORS.sankeAccent;
    if (dGold1 < 0.82 || dGold2 < 0.88) {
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

    // Pectoral & pelvic fin anchors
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

    const baseAlpha = koi.isRoamer ? 0.50 : 0.66;
    const finLayer = koi.isRoamer ? 2 : 3;
    const bodyLayer = koi.isRoamer ? 3 : 4;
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
            const normD = absD / (halfW > 1 ? halfW : 1);
            const thickness = Math.sqrt(Math.max(0, 1 - normD * normD));
            const v = bestSignedD / (halfW > 1 ? halfW : 1);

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
              // Refined calligraphic ramp (drops harsh '@' and '8')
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

        // 3. Gossamer pectoral & pelvic fins
        let inFin = false;
        let finFade = 0;
        let finAng = 0;

        for (let sideSign = -1; sideSign <= 1; sideSign += 2) {
          const fAng = pecAngle + sideSign * (Math.PI - pecSweep);
          const cosA = Math.cos(fAng);
          const sinA = Math.sin(fAng);
          const rx = px - (pecNode.x + -pecNode.ty * sideSign * koi.rMax * 0.55);
          const ry = py - (pecNode.y + pecNode.tx * sideSign * koi.rMax * 0.55);
          const localX = rx * cosA + ry * sinA;
          const localY = -rx * sinA + ry * cosA;
          if (localX >= 0 && localX <= pecLen) {
            const ft = localX / pecLen;
            const fw = pecWid * Math.sin(ft * Math.PI) * (0.72 + 0.28 * (1 - ft));
            if (Math.abs(localY) <= fw) {
              inFin = true;
              finFade = (1 - ft * 0.65) * (1 - (Math.abs(localY) / (fw + 1)) * 0.35);
              finAng = fAng;
              break;
            }
          }

          const pAng = pelAngle + sideSign * (Math.PI - pelSweep);
          const pCos = Math.cos(pAng);
          const pSin = Math.sin(pAng);
          const prx = px - (pelNode.x + -pelNode.ty * sideSign * koi.rMax * 0.32);
          const pry = py - (pelNode.y + pelNode.tx * sideSign * koi.rMax * 0.32);
          const plX = prx * pCos + pry * pSin;
          const plY = -prx * pSin + pry * pCos;
          if (plX >= 0 && plX <= pelLen) {
            const pft = plX / pelLen;
            const pfw = pelWid * Math.sin(pft * Math.PI);
            if (Math.abs(plY) <= pfw) {
              inFin = true;
              finFade = (1 - pft * 0.72) * 0.75;
              finAng = pAng;
              break;
            }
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

          putCell(c, r, ch, color, alpha, 7);
        }
      }
    }
  }

  // --- Update Ripples, Pellets, Wakes, and Lily Pads ---
  function stepEnvironment(dt) {
    nextAmbientDrop -= dt;
    if (nextAmbientDrop <= 0) {
      nextAmbientDrop = 6.2 + Math.random() * 5.8;
      let rx, ry;
      if (contentRect.hasMargins) {
        const onLeft = Math.random() < 0.5;
        rx = onLeft
          ? 28 + Math.random() * Math.max(40, contentRect.left - 56)
          : contentRect.right + 28 + Math.random() * Math.max(40, w - contentRect.right - 56);
        ry = 48 + Math.random() * Math.max(80, h - 96);
      } else {
        // On phones, drop quiet ambient ripples in the top or bottom open pond bands
        const topBand = Math.random() < 0.55;
        rx = 28 + Math.random() * Math.max(40, w - 56);
        ry = topBand
          ? 18 + Math.random() * Math.max(24, contentRect.top - 32)
          : Math.min(h - 20, contentRect.bottom + 18 + Math.random() * Math.max(24, h - contentRect.bottom - 36));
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

    // Frame-rate independent wake damping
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

  // --- Full Frame Composition & Render ---
  function renderFrame(elapsed) {
    bufLayer.fill(0);

    // 1. Subtle ambient water glints (sparse ~3-4% of cells)
    const tA = elapsed * 0.40;
    const tB = elapsed * 0.28;
    const tC = elapsed * 0.20;
    for (let r = 0; r < rows; r++) {
      const rOff = r * cols;
      const r2 = r * 0.51;
      for (let c = 0; c < cols; c++) {
        const v =
          Math.sin(c * 0.33 + tA) * Math.cos(r2 - tB) +
          Math.sin(c * 0.21 - r * 0.27 + tC) * 0.72;
        if (v > 1.56) {
          const idx = rOff + c;
          bufChar[idx] = v > 1.67 ? '~' : v > 1.61 ? '·' : '.';
          bufColor[idx] = COLORS.waterGlint;
          bufAlpha[idx] = 0.04 + (v - 1.56) * 0.22;
          bufLayer[idx] = 1;
        }
      }
    }

    // 2. Wake particles behind swimming koi
    for (const wk of wakes) {
      const c = Math.floor(wk.x / cellW);
      const r = Math.floor(wk.y / cellH);
      const life = 1 - wk.age / wk.maxAge;
      const ch = life > 0.6 ? '~' : life > 0.3 ? '·' : '.';
      putCell(c, r, ch, COLORS.wake, wk.strength * life * 0.38, 2);
    }

    // 3. Procedural ASCII Koi (roamer first, then hero pair)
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
            rip.isUser ? 6 : 5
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

            if (bufLayer[idx] >= 4 && absV < 0.44) continue;

            let ch;
            if (absV > 0.58) ch = val > 0 ? '≈' : '~';
            else if (absV > 0.38) ch = val > 0 ? '~' : '=';
            else if (absV > 0.24) ch = '-';
            else if (absV > 0.15) ch = ':';
            else ch = '·';

            const color = absV > 0.46 ? COLORS.rippleBright : COLORS.ripple;
            const alpha = clamp(absV * 0.60, 0.05, 0.50);
            putCell(c, r, ch, color, alpha, rippleUserMask[idx] ? 6 : 5);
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
      const fadeIn = clamp(pel.age / 0.3, 0, 1);
      const fadeOut = clamp((pel.maxAge - pel.age) / 1.5, 0, 1);
      const pulse = Math.sin(elapsed * 3.4 + pel.phase) > 0.25 ? '°' : '·';
      putCell(pc, pr, pulse, COLORS.pellet, 0.58 * fadeIn * fadeOut, 6);
    }

    // 6. Lily pads on top of the surface
    rasterizeLilyPads(elapsed);

    // 7. Paint active ASCII cells
    ctx.clearRect(0, 0, w, h);
    ctx.font = fontStr;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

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

        const px = (c + 0.5) * cellW;
        const mask = contentMask(px, py, layer === 6);
        const alpha = bufAlpha[idx] * mask;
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
        ctx.fillText(ch, px, py);
      }
    }

    ctx.globalAlpha = 1;
  }

  // --- Shared Tap / Click Splash Handler ---
  function triggerPondTap(x, y, clickedText, allowPellet) {
    if (reducedMotion) return;

    spawnRipple(x, y, {
      maxAge: 2.75,
      speed: isMobileLayout ? 96 : 116,
      strength: 0.92,
      band: isMobileLayout ? 56 : 72,
      freq: 0.22,
      isUser: true,
    });

    // Check full spine of each koi (not just the head!)
    let startledAny = false;
    for (const koi of kois) {
      const { minDist } = minDistToSpine(koi, x, y);
      const radius = isMobileLayout ? 88 : koi.isRoamer ? 105 : 125;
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

    if (allowPellet && !startledAny && !clickedText && !isInsideContentBox(x, y, 10)) {
      spawnPellet(x, y);
    }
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

    // Ignore mobile browser URL-bar height-only scroll resizes so koi & pads stay rock-steady
    if (!force && coarsePointer && Math.abs(nextW - w) < 2 && nextDPR === DPR) {
      updateContentRect();
      return;
    }

    if (!force && Math.abs(nextW - w) < 2 && Math.abs(nextH - h) < 2 && nextDPR === DPR) {
      updateContentRect();
      return;
    }

    const prevW = w;
    const prevH = h;
    const prevMobile = isMobileLayout;
    DPR = nextDPR;
    w = nextW;
    h = nextH;

    canvas.width = Math.floor(w * DPR);
    canvas.height = Math.floor(h * DPR);
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);

    measureFontMetrics();
    cols = Math.ceil(w / cellW);
    rows = Math.ceil(h / cellH);

    const total = cols * rows;
    bufChar = new Array(total);
    bufColor = new Array(total);
    bufAlpha = new Float32Array(total);
    bufLayer = new Uint8Array(total);
    rippleField = new Float32Array(total);
    rippleUserMask = new Uint8Array(total);

    updateContentRect();
    buildLilyPads();

    if (kois.length === 0 || (prevW > 0 && prevMobile !== isMobileLayout)) {
      initKois();
    } else if (prevW > 0 && prevH > 0) {
      const s = computeKoiScale();
      const sx = w / prevW;
      const sy = h / prevH;
      for (const koi of kois) {
        koi.x *= sx;
        koi.y *= sy;
        const mult = isMobileLayout
          ? koi.id === 0 ? 174 : 166
          : koi.isRoamer ? 154 : koi.id === 0 ? 188 : 180;
        const rMult = isMobileLayout
          ? koi.id === 0 ? 19.2 : 18.2
          : koi.isRoamer ? 17.2 : koi.id === 0 ? 21 : 20;
        koi.length = mult * s;
        koi.rMax = rMult * s;
        koi.segLen = koi.length / (SPINE_COUNT - 1);
        koi.baseSpeed = (koi.isRoamer ? 26 : koi.id === 0 ? 35 : 32) * s;
        for (const p of koi.spine) {
          p.x *= sx;
          p.y *= sy;
        }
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
          // Click-and-drag water trail for desktop pointers (never hijack mobile touch scrolling)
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
          openWaterFactor(e.clientX, e.clientY) > 0.72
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

      const clickedText =
        e.target && typeof e.target.closest === 'function'
          ? Boolean(e.target.closest('a, button, p, h1, h2, li, span, code'))
          : false;
      pointer.dragWater = !clickedText && !isTouch;

      if (isTouch) {
        // Defer mobile ripples to pointerup so vertical scrolling never triggers splash rings
        pointer.pendingTouchTap = !clickedText;
        return;
      }

      // Desktop: immediate tactile ripple + full-spine startle check; pellet drops on clean release
      triggerPondTap(x, y, clickedText, false);
      let nearAnyKoi = false;
      for (const koi of kois) {
        const { minDist } = minDistToSpine(koi, x, y);
        if (minDist < (koi.isRoamer ? 105 : 125)) {
          nearAnyKoi = true;
          break;
        }
      }
      pointer.pendingPellet = !nearAnyKoi && !clickedText && !isInsideContentBox(x, y, 10);
    },
    { passive: true }
  );

  window.addEventListener(
    'pointerup',
    (e) => {
      const isTouch = e.pointerType === 'touch';
      if (isTouch) {
        if (pointer.pendingTouchTap && pointer.dragDist < 10) {
          triggerPondTap(e.clientX, e.clientY, false, true);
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
      updateContentRect();
      if (reducedMotion) renderFrame(performance.now() * 0.001);
    },
    { passive: true }
  );

  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => resize(false), 110);
  });

  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => {
      const prevW = cellW;
      measureFontMetrics();
      if (Math.abs(cellW - prevW) > 0.25) {
        resize(true);
      } else if (reducedMotion) {
        renderFrame(performance.now() * 0.001);
      }
    });
  }

  // --- Main Loop (calm filmic 30fps cap + true pause when tab is hidden) ---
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

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
    } else {
      startLoop();
    }
  });

  startLoop();
})();
