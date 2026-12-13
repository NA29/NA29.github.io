(() => {
  const canvas = document.querySelector('[data-pond-canvas]');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const mainEl = document.querySelector('main');

  // Fresh seed per page load so lily pads randomize on every refresh,
  // yet keep their layout coherently when resizing the window.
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

  // Cell frame buffers (reallocated on resize)
  let bufChar = [];
  let bufColor = [];
  let bufAlpha = new Float32Array(0);
  let bufLayer = new Uint8Array(0);
  let rippleField = new Float32Array(0);

  // Content readability bounding box
  let mainRect = { left: 0, right: 0, top: 0, bottom: 0, hasMargins: false };

  // Pointer & interaction state
  const pointer = {
    x: -9999,
    y: -9999,
    vx: 0,
    vy: 0,
    speed: 0,
    active: false,
    isDown: false,
    dragWater: false,
    downX: 0,
    downY: 0,
    dragDist: 0,
    lastMoveTime: 0,
    lastWakeTime: 0,
    lastDragTime: 0,
  };

  // --- Palette (minimalist dark pond + earthy Japanese koi tones) ---
  const COLORS = {
    waterGlint: '#ecebe8',
    ripple: '#e2e5e3',
    rippleBright: '#f0efec',
    wake: '#c8cac7',
    pellet: '#e2d7bc',
    padEdge: '#505e4c',
    padInner: '#3c4839',
    padVein: '#465442',
    lotusPetal: '#c7857e',
    lotusCore: '#ece5db',
    petalRose: '#b67f78',
    petalCream: '#cfc7b9',

    // Left hero koi: Kohaku (warm ivory + vermilion)
    kohakuBase: '#eceae3',
    kohakuRidge: '#f7f5ef',
    kohakuSpot: '#df653e',
    kohakuSpotBright: '#eb7c56',
    kohakuFin: '#d5d2c9',
    kohakuEye: '#5e2e20',

    // Right hero koi: Yamabuki / Sanke (pearl + ochre gold + subtle cinnabar/sumi)
    sankeBase: '#e5e3dc',
    sankeRidge: '#f3f1eb',
    sankeGold: '#d4a653',
    sankeGoldBright: '#e3ba6b',
    sankeAccent: '#c76946',
    sankeSumi: '#63615c',
    sankeFin: '#cec8b8',
    sankeEye: '#5e4c2e',

    // Third koi: Asagi / Shiro-Utsuri (cool mist-silver + slate-indigo, mid-depth)
    asagiBase: '#c6cbc9',
    asagiRidge: '#d6dbd9',
    asagiSlate: '#6f8897',
    asagiSlateBright: '#829cab',
    asagiFin: '#a4acab',
    asagiEye: '#38464f',
  };

  // Angle-aware ASCII contour glyphs for screen-space (Y-down):
  // 0° -> '-', +45° (down-right) -> '\', +90° (down) -> '|', +135° (down-left) -> '/'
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

  // --- Content box tracking for smooth readability & depth-dive mask ---
  function updateMainRect() {
    if (!mainEl) {
      mainRect = { left: w * 0.25, right: w * 0.75, top: 0, bottom: h, hasMargins: w > 900 };
      return;
    }
    const r = mainEl.getBoundingClientRect();
    const leftMargin = r.left;
    const rightMargin = w - r.right;
    mainRect = {
      left: r.left,
      right: r.right,
      top: r.top,
      bottom: r.bottom,
      hasMargins: leftMargin >= 115 && rightMargin >= 115,
    };
  }

  // Returns 0.0 deeply inside <main>, 1.0 in open pond water (smooth feather)
  function openWaterFactor(px, py) {
    const padX = 20;
    const padY = 14;
    const dx = Math.max(mainRect.left - padX - px, 0, px - (mainRect.right + padX));
    const dy = Math.max(mainRect.top - padY - py, 0, py - (mainRect.bottom + padY));
    const dist = Math.hypot(dx, dy);
    const feather = 64;
    if (dist >= feather) return 1.0;
    const s = dist / feather;
    return s * s * (3 - 2 * s);
  }

  function contentMask(px, py, isClickRipple) {
    const open = openWaterFactor(px, py);
    if (open >= 1.0) return 1.0;
    // Soft translucent veil behind <main>: text stays effortless to read
    // while passing koi remain clearly recognizable instead of disappearing.
    const floor = mainRect.hasMargins
      ? (isClickRipple ? 0.50 : 0.42)
      : (isClickRipple ? 0.52 : 0.44);
    return floor + (1 - floor) * open;
  }

  function isInsideMainBox(px, py, pad = 16) {
    return (
      px >= mainRect.left - pad &&
      px <= mainRect.right + pad &&
      py >= mainRect.top - pad &&
      py <= mainRect.bottom + pad
    );
  }

  // --- Ripples ---
  const ripples = [];
  let nextAmbientDrop = 2.6;

  function spawnRipple(x, y, opts = {}) {
    ripples.push({
      x,
      y,
      age: 0,
      maxAge: opts.maxAge ?? 2.5,
      speed: opts.speed ?? 112,
      strength: opts.strength ?? 1.0,
      band: opts.band ?? 64,
      freq: opts.freq ?? 0.23,
      isUser: Boolean(opts.isUser),
    });
    if (ripples.length > 28) ripples.shift();
  }

  // --- Floating Food Pellets (discoverable click-in-calm-water Easter egg) ---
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

  // --- Drifting Fallen Surface Petals (2-3 whisper-light petals pushed by ripples) ---
  let petals = [];

  function initPetals() {
    const rng = makeRng(pondSeed ^ 0x9e3779b9);
    const count = mainRect.hasMargins ? 3 : 2;
    petals = Array.from({ length: count }, (_, i) => ({
      x: rng() * w,
      y: rng() * h,
      vx: 4.5 + rng() * 4.5,
      vy: 1.8 + rng() * 3.0,
      phase: rng() * Math.PI * 2,
      spinRate: 0.7 + rng() * 0.6,
      color: i === 0 ? COLORS.petalRose : COLORS.petalCream,
    }));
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
      maxAge: 0.78 + Math.random() * 0.44,
      strength,
    });
    if (wakes.length > 90) wakes.shift();
  }

  // --- Constrained Random Minimalist Lily Pads (fresh composition per refresh) ---
  let lilyPads = [];

  function buildLilyPads() {
    lilyPads = [];
    const rng = makeRng(pondSeed);

    if (!mainRect.hasMargins) {
      // Narrow / mobile screen: place 1–2 delicate pads in top/bottom open edge
      if (w >= 340) {
        const onRight = rng() < 0.65;
        lilyPads.push({
          baseX: onRight ? w - 34 : 34,
          baseY: 36 + rng() * 14,
          radius: 22 + rng() * 7,
          notchAngle: rng() * Math.PI * 2,
          notchHalf: 0.22 + rng() * 0.06,
          phase: rng() * Math.PI * 2,
          hasLotus: rng() < 0.25,
          dx: 0,
          dy: 0,
        });
      }
      return;
    }

    const leftW = mainRect.left;
    const rightW = w - mainRect.right;

    // Candidate corner zones: guarantee balanced composition across left & right margins
    const leftTop = rng() < 0.55;
    const rightTop = !leftTop ? rng() < 0.72 : rng() < 0.35;

    const anchors = [
      {
        side: 'left',
        space: leftW,
        minX: 52,
        maxX: Math.max(60, leftW - 56),
        minY: leftTop ? 68 : Math.max(h * 0.66, h - 220),
        maxY: leftTop ? Math.min(h * 0.30, 210) : h - 68,
      },
      {
        side: 'right',
        space: rightW,
        minX: mainRect.right + 56,
        maxX: Math.max(mainRect.right + 64, w - 52),
        minY: rightTop ? 68 : Math.max(h * 0.66, h - 220),
        maxY: rightTop ? Math.min(h * 0.30, 210) : h - 68,
      },
    ];

    // 45% chance of a third quiet accent pad in an opposite free corner if margins are generous
    if (leftW > 200 && rng() < 0.45) {
      const thirdOnLeft = rng() < 0.5;
      const useTop = thirdOnLeft ? !leftTop : !rightTop;
      anchors.push({
        side: thirdOnLeft ? 'left' : 'right',
        space: thirdOnLeft ? leftW : rightW,
        minX: thirdOnLeft ? 48 : mainRect.right + 54,
        maxX: thirdOnLeft ? Math.max(56, leftW - 54) : Math.max(mainRect.right + 62, w - 48),
        minY: useTop ? 74 : Math.max(h * 0.72, h - 190),
        maxY: useTop ? Math.min(h * 0.26, 185) : h - 66,
        isAccent: true,
      });
    }

    const lotusWinner = rng() < 0.32 ? Math.floor(rng() * 2) : -1;

    function fitsWithoutOverlap(cx, cy, r) {
      if (cx - r < 8 || cx + r > w - 8 || cy - r < 8 || cy + r > h - 8) return false;
      if (isInsideMainBox(cx, cy, r + 14)) return false;
      for (const p of lilyPads) {
        if (Math.hypot(cx - p.baseX, cy - p.baseY) < r + p.radius + 8) return false;
      }
      return true;
    }

    anchors.forEach((zone, zIdx) => {
      const primaryR = zone.isAccent
        ? clamp(zone.space * (0.08 + rng() * 0.04), 22, 34)
        : clamp(zone.space * (0.12 + rng() * 0.05), 34, 52);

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
            notchHalf: 0.20 + rng() * 0.07,
            phase: rng() * Math.PI * 2,
            hasLotus: zIdx === lotusWinner,
            dx: 0,
            dy: 0,
          };
          lilyPads.push(placed);
          break;
        }
      }

      // Optionally sprout 1–2 companion pads around primary clusters
      if (placed && !zone.isAccent && zone.space > 175) {
        const companionCount = zone.space > 250 && rng() < 0.35 ? 2 : rng() < 0.72 ? 1 : 0;
        for (let k = 0; k < companionCount; k++) {
          const compR = clamp(primaryR * (0.44 + rng() * 0.22), 18, 30);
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
                notchHalf: 0.22 + rng() * 0.07,
                phase: rng() * Math.PI * 2,
                hasLotus: false,
                dx: 0,
                dy: 0,
              });
              break;
            }
          }
        }
      }
    });
  }

  // --- Procedural Articulated Koi ---
  const SPINE_COUNT = 16;
  let kois = [];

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
      // Natural burst-and-glide cadence
      glidePhase: Math.random() * Math.PI * 2,
      glideRate: 1.15 + Math.random() * 0.42,
      strokeEffort: 0.6,
      wanderPhase: Math.random() * Math.PI * 2,
      wanderRate: 0.38 + Math.random() * 0.22,
      roamClock: Math.random() * 18,
      wakeAccum: 0,
      spine,
      renderSpine,
    };
  }

  function computeKoiScale() {
    return clamp(w / 1260, 0.76, 1.12);
  }

  function initKois() {
    const s = computeKoiScale();
    const leftX = mainRect.hasMargins ? mainRect.left * 0.52 : w * 0.26;
    const rightX = mainRect.hasMargins ? mainRect.right + (w - mainRect.right) * 0.48 : w * 0.74;

    kois = [
      // Left hero koi — Kohaku (vermilion & ivory)
      createKoi({
        id: 0,
        side: 'left',
        style: 'kohaku',
        length: 192 * s,
        rMax: 21.5 * s,
        x: leftX,
        y: h * 0.54,
        angle: -Math.PI * 0.42,
        baseSpeed: 36 * s,
        swimPhase: 0.4,
      }),
      // Right hero koi — Sanke / Yamabuki (pearl & warm gold)
      createKoi({
        id: 1,
        side: 'right',
        style: 'sanke',
        length: 184 * s,
        rMax: 20.5 * s,
        x: rightX,
        y: h * 0.42,
        angle: Math.PI * 0.58,
        baseSpeed: 33 * s,
        swimPhase: 3.1,
      }),
      // Third koi — Asagi (cool mist-silver & slate-indigo), graceful mid-depth roamer
      createKoi({
        id: 2,
        side: 'roam',
        style: 'asagi',
        length: 158 * s,
        rMax: 17.6 * s,
        x: w * 0.44,
        y: Math.max(h * 0.86, mainRect.bottom + 48),
        angle: -0.18,
        baseSpeed: 28 * s,
        swimPhase: 1.7,
      }),
    ];

    // Pre-step a natural S-curve so even the very first frame (or reduced-motion) looks organic
    for (let k = 0; k < 28; k++) {
      stepKois(0.04, k * 0.04, false);
    }
  }

  function getHomeRegion(koi, elapsed) {
    if (koi.isRoamer) {
      // Smooth wide perimeter orbit across the open top, bottom, and side pond waters
      const orbit = elapsed * 0.095 + 0.9;
      const cx = w * 0.5 + Math.cos(orbit) * (w * 0.34);
      const cy = h * 0.5 + Math.sin(orbit * 1.45) * (h * 0.36);
      return { cx, cy, rx: Math.max(95, w * 0.16), ry: Math.max(80, h * 0.16), strength: 0.68 };
    }
    if (mainRect.hasMargins) {
      const leftW = mainRect.left;
      const rightW = w - mainRect.right;
      if (koi.side === 'left') {
        return {
          cx: leftW * 0.50,
          cy: h * 0.50,
          rx: Math.max(70, leftW * 0.40),
          ry: h * 0.37,
          strength: 0.95,
        };
      }
      return {
        cx: mainRect.right + rightW * 0.50,
        cy: h * 0.50,
        rx: Math.max(70, rightW * 0.40),
        ry: h * 0.37,
        strength: 0.95,
      };
    }
    // Narrow viewport: upper-left and lower-right cruising bands
    if (koi.side === 'left') {
      return { cx: w * 0.32, cy: h * 0.24, rx: w * 0.34, ry: h * 0.24, strength: 0.52 };
    }
    return { cx: w * 0.68, cy: h * 0.76, rx: w * 0.34, ry: h * 0.24, strength: 0.52 };
  }

  function stepKois(dt, elapsed, allowInteractions) {
    for (const koi of kois) {
      koi.startleCooldown = Math.max(0, koi.startleCooldown - dt);
      koi.roamClock += dt;

      // Smoothly decay flee state
      koi.fleeEnergy = Math.max(0, koi.fleeEnergy - dt * 0.72);

      // Periodic relaxed roaming window (~5.5s every 26s) so koi occasionally cruise
      // across the open top/bottom water or dive beneath the center text column
      const cycle = koi.roamClock % 26;
      const roaming = cycle > 20.5;

      // 1. Base steering direction: gentle layered sinusoidal wander
      koi.wanderPhase += dt * koi.wanderRate;
      const wanderTurn =
        Math.sin(koi.wanderPhase) * 0.40 +
        Math.sin(koi.wanderPhase * 0.47 + koi.id * 2.1) * 0.26;

      let steerX = Math.cos(koi.angle + wanderTurn * 0.62);
      let steerY = Math.sin(koi.angle + wanderTurn * 0.62);

      // 2. Soft home-territory attractor (keeps left & right koi balanced on their sides)
      const home = getHomeRegion(koi, elapsed);
      const hx = (koi.x - home.cx) / home.rx;
      const hy = (koi.y - home.cy) / home.ry;
      const hDist = Math.hypot(hx, hy);
      if (hDist > 0.85) {
        const pull =
          Math.min(2.1, (hDist - 0.85) * 1.1) *
          home.strength *
          (roaming && !koi.isRoamer ? 0.18 : 1.0) *
          (1 - koi.fleeEnergy * 0.78);
        const toHomeAngle = Math.atan2(home.cy - koi.y, home.cx - koi.x);
        steerX += Math.cos(toHomeAngle) * pull;
        steerY += Math.sin(toHomeAngle) * pull;
      }

      // 3. Soft viewport boundary avoidance
      const wallPad = koi.isRoamer ? 56 : 68;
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
        const minSep = other.isRoamer !== koi.isRoamer ? 88 : 115;
        if (dist > 1 && dist < minSep) {
          const push = ((minSep - dist) / minSep) * (other.isRoamer !== koi.isRoamer ? 0.65 : 1.15);
          steerX += (dx / dist) * push;
          steerY += (dy / dist) * push;
        }
      }

      // 5. Curious food-pellet attraction (when calm & within range)
      let chasingFood = false;
      if (allowInteractions && koi.fleeEnergy < 0.25 && pellets.length > 0) {
        let bestPelletIdx = -1;
        let bestPelletDist = koi.isRoamer ? 340 : 440;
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
            // Nibble! Consume pellet and emit a neat little surface ring
            pellets.splice(bestPelletIdx, 1);
            spawnRipple(pel.x, pel.y, {
              maxAge: 1.85,
              speed: 84,
              strength: 0.68,
              band: 48,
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

      // 6. Cursor avoidance — check distance to every segment along the koi's spine
      let fleeingNow = false;
      if (allowInteractions && pointer.active) {
        let minDist = Infinity;
        let closestNode = koi.spine[0];
        for (let i = 0; i < koi.spine.length; i += 2) {
          const node = koi.spine[i];
          const d = Math.hypot(node.x - pointer.x, node.y - pointer.y);
          if (d < minDist) {
            minDist = d;
            closestNode = node;
          }
        }

        const fleeRadius = (koi.isRoamer ? 68 : 82) + Math.min(46, pointer.speed * 0.08);
        if (minDist < fleeRadius) {
          fleeingNow = true;
          chasingFood = false;
          const urgency = clamp(1 - minDist / fleeRadius, 0.15, 1.0);
          let awayX = koi.x - pointer.x;
          let awayY = koi.y - pointer.y;
          const awayLen = Math.hypot(awayX, awayY) || 1;
          awayX /= awayLen;
          awayY /= awayLen;

          // If cursor touches directly in front, add a graceful lateral sidestep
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
              maxAge: 1.6,
              speed: 96,
              strength: koi.isRoamer ? 0.46 : 0.62,
              band: 46,
              freq: 0.26,
            });
            koi.startleCooldown = 0.45;
          }
        }
      }

      // Apply smooth angular steering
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
              : 1.7;
      const turnDelta = clamp(angleDiff * (fleeingNow ? 6.0 : 2.3), -maxTurnRate, maxTurnRate);
      koi.angle = wrapAngle(koi.angle + turnDelta * dt);

      // Burst-and-glide cadence (tail flick propulsion -> serene coasting glide)
      koi.glidePhase += dt * koi.glideRate;
      const rawBeat = 0.5 + 0.5 * Math.sin(koi.glidePhase);
      const naturalStroke = Math.pow(rawBeat, 1.65);
      const desiredStroke = clamp(
        naturalStroke + koi.fleeEnergy * 1.1 + (chasingFood ? 0.38 : 0),
        0,
        1
      );
      koi.strokeEffort = lerp(koi.strokeEffort, desiredStroke, clamp(dt * 4.5, 0, 1));

      // Update speed: gentle burst-glide cruise, rapid burst when fleeing
      const cruiseMult = 0.68 + koi.strokeEffort * 0.54 + (chasingFood ? 0.22 : 0);
      const targetSpeed = koi.baseSpeed * (cruiseMult + koi.fleeEnergy * 2.15);
      const accelRate = targetSpeed > koi.speed ? 6.8 : 1.45;
      koi.speed = lerp(koi.speed, targetSpeed, clamp(accelRate * dt, 0, 1));

      // Advance swimming phase coupled to stroke effort
      const swimFreq =
        (koi.isRoamer ? 2.8 : 3.0) +
        koi.strokeEffort * 2.6 +
        koi.speed * 0.042 +
        koi.fleeEnergy * 6.5;
      koi.swimPhase += dt * swimFreq;

      // Subtle head yaw coupling with swimming stroke
      const headSway =
        Math.sin(koi.swimPhase) *
        (0.045 + koi.strokeEffort * 0.04 + koi.fleeEnergy * 0.05);
      const moveAngle = koi.angle + headSway;

      koi.x += Math.cos(moveAngle) * koi.speed * dt;
      koi.y += Math.sin(moveAngle) * koi.speed * dt;

      // Keep inside soft safety bounds even after intense fleeing
      koi.x = clamp(koi.x, -40, w + 40);
      koi.y = clamp(koi.y, -40, h + 40);

      // Update kinematic spine (follow-the-leader with smooth max bend angle)
      koi.spine[0].x = koi.x;
      koi.spine[0].y = koi.y;
      let prevAngle = koi.angle;

      for (let i = 1; i < SPINE_COUNT; i++) {
        const prev = koi.spine[i - 1];
        const cur = koi.spine[i];
        const dx = prev.x - cur.x;
        const dy = prev.y - cur.y;
        let segAngle = Math.atan2(dy, dx);

        const bend = wrapAngle(segAngle - prevAngle);
        const maxBend = 0.29;
        if (Math.abs(bend) > maxBend) {
          segAngle = wrapAngle(prevAngle + Math.sign(bend) * maxBend);
        }

        cur.x = prev.x - Math.cos(segAngle) * koi.segLen;
        cur.y = prev.y - Math.sin(segAngle) * koi.segLen;
        prevAngle = segAngle;
      }

      // Build render spine with traveling sinusoidal undulation (relaxed during glides!)
      const glideWaveScale = 0.58 + koi.strokeEffort * 0.48 + koi.fleeEnergy * 0.52;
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

        const nx = -ty;
        const ny = tx;

        const waveAmp = koi.rMax * (0.03 + 0.54 * t * t) * glideWaveScale;
        const lateral = Math.sin(koi.swimPhase - t * 4.9) * waveAmp;

        koi.renderSpine[i].x = p.x + nx * lateral;
        koi.renderSpine[i].y = p.y + ny * lateral;
        koi.renderSpine[i].tx = tx;
        koi.renderSpine[i].ty = ty;
      }

      // Emit subtle wake glyphs behind tail (stronger during strokes & fleeing)
      if (allowInteractions) {
        koi.wakeAccum += dt * ((koi.isRoamer ? 0.45 : 0.65) + koi.strokeEffort * 0.6 + koi.fleeEnergy * 2.6);
        if (koi.wakeAccum > 0.16) {
          koi.wakeAccum = 0;
          const tail = koi.renderSpine[SPINE_COUNT - 1];
          spawnWake(
            tail.x + (Math.random() - 0.5) * 8,
            tail.y + (Math.random() - 0.5) * 8,
            -tail.tx * 8 + (Math.random() - 0.5) * 6,
            -tail.ty * 8 + (Math.random() - 0.5) * 6,
            (koi.isRoamer ? 0.22 : 0.28) + koi.strokeEffort * 0.14 + koi.fleeEnergy * 0.32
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

  // --- Koi Calico Patterning in body-local (u, v) ---
  function koiColorAt(koi, u, v, thickness) {
    if (koi.style === 'asagi') {
      // Cool mist-silver koi with serene slate-indigo dorsal markings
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
      const onSpot = dCrown < 0.78 || dSaddle1 < 0.86 || dSaddle2 < 0.74;
      if (onSpot) {
        return thickness > 0.78 ? COLORS.kohakuSpotBright : COLORS.kohakuSpot;
      }
      return thickness > 0.84 ? COLORS.kohakuRidge : COLORS.kohakuBase;
    }

    // Sanke / Yamabuki: pearl body with warm gold waves, subtle cinnabar & sumi accent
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
    for (let i = 0; i < SPINE_COUNT; i++) {
      const p = sp[i];
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }

    const c0 = Math.max(0, Math.floor((minX - pad) / cellW));
    const c1 = Math.min(cols - 1, Math.ceil((maxX + pad) / cellW));
    const r0 = Math.max(0, Math.floor((minY - pad) / cellH));
    const r1 = Math.min(rows - 1, Math.ceil((maxY + pad) / cellH));

    // Precompute pectoral & pelvic fin anchors
    const pecNode = sp[4];
    const pecAngle = Math.atan2(pecNode.ty, pecNode.tx);
    const pecSweep = 1.02 + Math.sin(koi.swimPhase - 0.9) * (0.10 + koi.strokeEffort * 0.08);
    const pecLen = koi.rMax * 2.05;
    const pecWid = koi.rMax * 0.68;

    const pelNode = sp[8];
    const pelAngle = Math.atan2(pelNode.ty, pelNode.tx);
    const pelSweep = 0.88 + Math.sin(koi.swimPhase - 2.2) * 0.12;
    const pelLen = koi.rMax * 1.15;
    const pelWid = koi.rMax * 0.44;

    // Eye positions (nestled cleanly inside the forehead)
    const eyeNode = sp[2];
    const eyeNx = -eyeNode.ty;
    const eyeNy = eyeNode.tx;
    const eyeOffset = koi.rMax * 0.38;
    const eyeLC = Math.floor((eyeNode.x + eyeNx * eyeOffset) / cellW);
    const eyeLR = Math.floor((eyeNode.y + eyeNy * eyeOffset) / cellH);
    const eyeRC = Math.floor((eyeNode.x - eyeNx * eyeOffset) / cellW);
    const eyeRR = Math.floor((eyeNode.y - eyeNy * eyeOffset) / cellH);
    const showDistinctEyes = eyeLC !== eyeRC || eyeLR !== eyeRR;

    const baseAlpha = koi.isRoamer ? 0.68 : 0.88;
    const finLayer = koi.isRoamer ? 2 : 3;
    const bodyLayer = koi.isRoamer ? 3 : 4;
    const eyeLayer = koi.isRoamer ? 4 : 5;
    const finColor =
      koi.style === 'kohaku'
        ? COLORS.kohakuFin
        : koi.style === 'sanke'
          ? COLORS.sankeFin
          : COLORS.asagiFin;

    if (showDistinctEyes) {
      const eyeColor =
        koi.style === 'kohaku'
          ? COLORS.kohakuEye
          : koi.style === 'sanke'
            ? COLORS.sankeEye
            : COLORS.asagiEye;
      putCell(eyeLC, eyeLR, '•', eyeColor, koi.isRoamer ? 0.72 : 0.9, eyeLayer);
      putCell(eyeRC, eyeRR, '•', eyeColor, koi.isRoamer ? 0.72 : 0.9, eyeLayer);
    }

    for (let r = r0; r <= r1; r++) {
      const py = (r + 0.5) * cellH;
      for (let c = c0; c <= c1; c++) {
        const px = (c + 0.5) * cellW;

        // 1. Find closest point along the spine polyline
        let bestDistSq = Infinity;
        let bestU = 0;
        let bestSignedD = 0;
        let bestTx = 1;
        let bestTy = 0;

        for (let i = 0; i < SPINE_COUNT - 1; i++) {
          const a = sp[i];
          const b = sp[i + 1];
          const abx = b.x - a.x;
          const aby = b.y - a.y;
          const abLenSq = abx * abx + aby * aby || 1;
          let proj = ((px - a.x) * abx + (py - a.y) * aby) / abLenSq;
          const maxProj = i === SPINE_COUNT - 2 ? 2.6 : 1.0;
          const minProj = i === 0 ? -0.35 : 0.0;
          proj = clamp(proj, minProj, maxProj);

          const cx = a.x + abx * proj;
          const cy = a.y + aby * proj;
          const dx = px - cx;
          const dy = py - cy;
          const dSq = dx * dx + dy * dy;

          if (dSq < bestDistSq) {
            bestDistSq = dSq;
            bestU = (i + proj) / (SPINE_COUNT - 1);
            const segLen = Math.sqrt(abLenSq);
            const fx = -abx / segLen;
            const fy = -aby / segLen;
            bestTx = fx;
            bestTy = fy;
            bestSignedD = dx * -fy + dy * fx;
          }
        }

        const absD = Math.sqrt(bestDistSq);
        const cellOpen = mainRect.hasMargins ? openWaterFactor(px, py) : 1.0;
        const underText = cellOpen < 0.35;

        // 2. Check Body Torso (0 <= u <= 0.79)
        if (bestU >= -0.02 && bestU <= 0.79) {
          const clampedU = Math.max(0.005, bestU);
          const halfW = koiHalfWidth(clampedU, koi.rMax);
          if (absD <= halfW) {
            const normD = absD / Math.max(1, halfW);
            const thickness = Math.sqrt(Math.max(0, 1 - normD * normD));
            const v = bestSignedD / Math.max(1, halfW);

            // Body-local UV scale hash so ASCII scales travel smoothly with the skin
            const scaleHash =
              (Math.floor(clampedU * 26) * 7 + Math.floor((v + 1) * 4.5) * 13) & 3;

            // Subtle phase-lagged dorsal fin ribbon along the center back
            const dorsalOffset = Math.sin(koi.swimPhase - clampedU * 5.6 - 0.65) * 0.18;
            const onDorsalRibbon =
              clampedU > 0.28 &&
              clampedU < 0.68 &&
              Math.abs(v - dorsalOffset) < 0.16 &&
              !underText;

            let ch;
            if (onDorsalRibbon) {
              ch = scaleHash === 0 ? '~' : '=';
            } else if (underText) {
              // Keep full recognizable koi silhouette behind text, just slightly softer glyphs
              if (thickness > 0.78) ch = '%';
              else if (thickness > 0.56) ch = 'o';
              else if (thickness > 0.34) ch = '+';
              else ch = edgeGlyphForAngle(Math.atan2(bestTy, bestTx));
            } else if (koi.isRoamer) {
              // Slightly softer mid-depth density for the third Asagi koi
              if (thickness > 0.82) ch = scaleHash === 0 ? '%' : '8';
              else if (thickness > 0.62) ch = scaleHash === 0 ? 'o' : '*';
              else if (thickness > 0.38) ch = scaleHash < 2 ? '+' : '=';
              else ch = edgeGlyphForAngle(Math.atan2(bestTy, bestTx));
            } else {
              // Full surface clarity in open pond water
              if (thickness > 0.84) {
                ch = scaleHash === 0 ? '@' : '#';
              } else if (thickness > 0.66) {
                ch = scaleHash === 0 ? '%' : '8';
              } else if (thickness > 0.48) {
                ch = scaleHash === 0 ? 'o' : '*';
              } else if (thickness > 0.30) {
                ch = scaleHash < 2 ? '+' : '=';
              } else {
                ch = edgeGlyphForAngle(Math.atan2(bestTy, bestTx));
              }
            }

            const color = onDorsalRibbon
              ? finColor
              : koiColorAt(koi, clampedU, v, thickness);
            const alpha = baseAlpha * (0.48 + 0.52 * thickness);
            putCell(c, r, ch, color, alpha, bodyLayer);
            continue;
          }
        }

        // 3. Check Flowing Forked Caudal (Tail) Fin (0.75 < u <= 1.10)
        if (bestU > 0.75 && bestU <= 1.10) {
          const tu = (bestU - 0.75) / 0.35;
          const outerR =
            koi.rMax * (0.16 + 0.90 * Math.pow(Math.sin(tu * Math.PI * 0.74), 0.82));
          const innerR =
            tu > 0.32 ? koi.rMax * 0.46 * Math.pow((tu - 0.32) / 0.68, 1.15) : 0;

          if (absD <= outerR && absD >= innerR) {
            const fade = 1 - tu * 0.74;
            const tailAng = Math.atan2(bestTy, bestTx);
            const tailHash = (Math.floor(tu * 11) + (bestSignedD >= 0 ? 1 : 0)) & 1;
            let ch;
            if (tu < 0.26) {
              ch = '=';
            } else if (tu < 0.62) {
              ch = tailHash === 0 ? '~' : edgeGlyphForAngle(tailAng);
            } else {
              ch = tailHash === 0 ? ':' : '.';
            }

            const alpha = baseAlpha * fade * 0.74;
            putCell(c, r, ch, finColor, alpha, finLayer);
            continue;
          }
        }

        // 4. Check Pectoral & Pelvic Fins (gossamer side fins)
        let inFin = false;
        let finFade = 0;
        let finAng = 0;

        for (let sideSign = -1; sideSign <= 1; sideSign += 2) {
          // Pectoral fin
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

          // Pelvic fin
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
            finFade > 0.62
              ? edgeGlyphForAngle(finAng)
              : finFade > 0.38
                ? '~'
                : ':';
          putCell(c, r, ch, finColor, baseAlpha * finFade * 0.58, finLayer);
        }
      }
    }
  }

  // --- Rasterize Lily Pads (layered above koi so fish glide smoothly beneath) ---
  function rasterizeLilyPads(elapsed) {
    for (const pad of lilyPads) {
      const swayX = Math.sin(elapsed * 0.55 + pad.phase) * 2.2;
      const swayY = Math.cos(elapsed * 0.42 + pad.phase * 1.3) * 1.8;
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
            alpha = 0.52;
          } else if (dist < R * 0.18) {
            ch = '·';
            color = COLORS.padEdge;
            alpha = 0.45;
          } else {
            const vein = Math.abs(Math.sin((ang - pad.notchAngle) * 5.0));
            const localDot =
              (Math.round(dx / cellW) * 3 + Math.round(dy / cellH) * 5) & 3;
            if (vein < 0.17 && normR > 0.28) {
              ch = edgeGlyphForAngle(ang);
              color = COLORS.padVein;
              alpha = 0.34;
            } else if (localDot === 0) {
              ch = '.';
              color = COLORS.padInner;
              alpha = 0.28;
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

      // Rare understated ASCII lotus bud Easter egg (~30% of refreshes)
      if (pad.hasLotus && R >= 32) {
        const budAng = pad.notchAngle + Math.PI * 0.85;
        const bx = cx + Math.cos(budAng) * (R * 0.28);
        const by = cy + Math.sin(budAng) * (R * 0.28);
        const bc = Math.floor(bx / cellW);
        const br = Math.floor(by / cellH);
        putCell(bc - 1, br, '(', COLORS.lotusPetal, 0.58, 8);
        putCell(bc, br, '*', COLORS.lotusCore, 0.72, 8);
        putCell(bc + 1, br, ')', COLORS.lotusPetal, 0.58, 8);
      }
    }
  }

  // --- Update Ripples, Pellets, Wakes, and Lily Pad Physics ---
  function stepEnvironment(dt, elapsed) {
    // Periodic quiet ambient pond drop
    nextAmbientDrop -= dt;
    if (nextAmbientDrop <= 0) {
      nextAmbientDrop = 5.8 + Math.random() * 5.5;
      let rx, ry;
      if (mainRect.hasMargins) {
        const onLeft = Math.random() < 0.5;
        rx = onLeft
          ? 28 + Math.random() * Math.max(40, mainRect.left - 56)
          : mainRect.right + 28 + Math.random() * Math.max(40, w - mainRect.right - 56);
        ry = 48 + Math.random() * Math.max(80, h - 96);
      } else {
        rx = 32 + Math.random() * Math.max(40, w - 64);
        ry = 32 + Math.random() * Math.max(40, h - 64);
      }
      spawnRipple(rx, ry, {
        maxAge: 2.3,
        speed: 78,
        strength: 0.34,
        band: 44,
        freq: 0.24,
      });
    }

    // Step ripples
    for (let i = ripples.length - 1; i >= 0; i--) {
      const rip = ripples[i];
      rip.age += dt;
      if (rip.age >= rip.maxAge) {
        ripples.splice(i, 1);
      }
    }

    // Step floating food pellets
    for (let i = pellets.length - 1; i >= 0; i--) {
      const pel = pellets[i];
      pel.age += dt;
      if (pel.age >= pel.maxAge) {
        pellets.splice(i, 1);
      }
    }

    // Gently rock lily pads when ripples pass them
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
          const push = (1 - delta / 32) * (1 - rip.age / rip.maxAge) * rip.strength * 5.5;
          fx += (dx / dist) * push;
          fy += (dy / dist) * push;
        }
      }
      pad.dx = lerp(pad.dx, fx, clamp(dt * 5.5, 0, 1));
      pad.dy = lerp(pad.dy, fy, clamp(dt * 5.5, 0, 1));
    }

    // Gently drift surface petals on a quiet breeze + push them outward on passing ripples
    for (const pet of petals) {
      let pushX = 0;
      let pushY = 0;
      for (const rip of ripples) {
        const dx = pet.x - rip.x;
        const dy = pet.y - rip.y;
        const dist = Math.hypot(dx, dy) || 1;
        const front = rip.age * rip.speed;
        const delta = Math.abs(front - dist);
        if (delta < 28) {
          const force = (1 - delta / 28) * (1 - rip.age / rip.maxAge) * rip.strength * 34;
          pushX += (dx / dist) * force;
          pushY += (dy / dist) * force;
        }
      }
      const breezeX = pet.vx + Math.sin(elapsed * 0.35 + pet.phase) * 2.4;
      const breezeY = pet.vy + Math.cos(elapsed * 0.28 + pet.phase) * 1.8;
      pet.x += (breezeX + pushX) * dt;
      pet.y += (breezeY + pushY) * dt;
      if (pet.x > w + 18) pet.x = -14;
      if (pet.x < -18) pet.x = w + 14;
      if (pet.y > h + 18) pet.y = -14;
      if (pet.y < -18) pet.y = h + 14;
    }

    // Step wake particles
    for (let i = wakes.length - 1; i >= 0; i--) {
      const wk = wakes[i];
      wk.age += dt;
      wk.x += wk.vx * dt;
      wk.y += wk.vy * dt;
      wk.vx *= 0.94;
      wk.vy *= 0.94;
      if (wk.age >= wk.maxAge) {
        wakes.splice(i, 1);
      }
    }

    // Decay pointer speed when idle
    if (performance.now() - pointer.lastMoveTime > 90) {
      pointer.speed *= 0.82;
    }
  }

  // --- Full Frame Composition & Render ---
  function renderFrame(elapsed) {
    bufLayer.fill(0);

    // 1. Subtle ambient water surface shimmer (sparse delicate glints)
    const tA = elapsed * 0.44;
    const tB = elapsed * 0.31;
    const tC = elapsed * 0.23;
    for (let r = 0; r < rows; r++) {
      const rOff = r * cols;
      const r2 = r * 0.51;
      for (let c = 0; c < cols; c++) {
        const v =
          Math.sin(c * 0.33 + tA) * Math.cos(r2 - tB) +
          Math.sin(c * 0.21 - r * 0.27 + tC) * 0.72;
        if (v > 1.54) {
          const idx = rOff + c;
          bufChar[idx] = v > 1.66 ? '~' : v > 1.60 ? '·' : '.';
          bufColor[idx] = COLORS.waterGlint;
          bufAlpha[idx] = 0.045 + (v - 1.54) * 0.26;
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
      putCell(c, r, ch, COLORS.wake, wk.strength * life * 0.42, 2);
    }

    // 3. Procedural ASCII Koi (mid-depth Asagi first, then shallow Kohaku & Sanke)
    for (const koi of kois) {
      if (koi.isRoamer) rasterizeKoi(koi);
    }
    for (const koi of kois) {
      if (!koi.isRoamer) rasterizeKoi(koi);
    }

    // 4. Water Ripples (with genuine wave interference!)
    if (ripples.length > 0) {
      rippleField.fill(0);
      let minC = cols,
        maxC = -1,
        minR = rows,
        maxR = -1;
      let hasUserInBox = false;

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
        if (rip.isUser) hasUserInBox = true;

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
            let env;
            if (delta < 0) {
              env = Math.exp(-(delta * delta) / 36);
            } else {
              env = Math.exp(-delta / (rip.band * 0.42));
            }
            const wave = Math.cos(delta * rip.freq) * env * decay;
            rippleField[rOff + c] += wave;
          }
        }

        // Crisp initial drop impact glyph at the click center
        if (rip.age < 0.24) {
          const ic = Math.floor(rip.x / cellW);
          const ir = Math.floor(rip.y / cellH);
          const impactCh = rip.age < 0.08 ? '*' : rip.age < 0.16 ? 'o' : '°';
          putCell(
            ic,
            ir,
            impactCh,
            COLORS.rippleBright,
            (1 - rip.age / 0.24) * rip.strength * 0.72,
            6
          );
        }
      }

      if (maxC >= minC && maxR >= minR) {
        for (let r = minR; r <= maxR; r++) {
          const rOff = r * cols;
          for (let c = minC; c <= maxC; c++) {
            const val = rippleField[rOff + c];
            const absV = Math.abs(val);
            if (absV < 0.085) continue;

            const idx = rOff + c;
            if (bufLayer[idx] >= 4 && absV < 0.42) continue;

            let ch;
            if (absV > 0.58) ch = val > 0 ? '≈' : '~';
            else if (absV > 0.38) ch = val > 0 ? '~' : '=';
            else if (absV > 0.24) ch = '-';
            else if (absV > 0.15) ch = ':';
            else ch = '·';

            const color = absV > 0.45 ? COLORS.rippleBright : COLORS.ripple;
            const alpha = clamp(absV * 0.68, 0.06, 0.58);
            const layer = hasUserInBox ? 6 : 5;
            putCell(c, r, ch, color, alpha, layer);
          }
        }
      }
    }

    // 5. Floating Food Pellets
    for (const pel of pellets) {
      const bobX = Math.sin(elapsed * 2.1 + pel.phase) * 1.8;
      const bobY = Math.cos(elapsed * 1.7 + pel.phase) * 1.4;
      const pc = Math.floor((pel.x + bobX) / cellW);
      const pr = Math.floor((pel.y + bobY) / cellH);
      const fadeIn = clamp(pel.age / 0.3, 0, 1);
      const fadeOut = clamp((pel.maxAge - pel.age) / 1.5, 0, 1);
      const pulse = Math.sin(elapsed * 3.4 + pel.phase) > 0.25 ? '°' : '·';
      putCell(pc, pr, pulse, COLORS.pellet, 0.62 * fadeIn * fadeOut, 6);
    }

    // 6. Floating Lily Pads & Drifting Surface Petals (koi swim beneath them)
    rasterizeLilyPads(elapsed);

    const petalGlyphs = ['*', '·', ',', "'"];
    for (const pet of petals) {
      const pc = Math.floor(pet.x / cellW);
      const pr = Math.floor(pet.y / cellH);
      const gIdx = Math.floor(elapsed * pet.spinRate + pet.phase) & 3;
      putCell(pc, pr, petalGlyphs[gIdx], pet.color, 0.44, 8);
    }

    // 7. Paint active ASCII cells to canvas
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

  // --- Resize & Initialization ---
  function measureFontMetrics() {
    fontSize = w < 600 ? 11 : 12;
    fontStr = `400 ${fontSize}px "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`;
    ctx.font = fontStr;
    const measured = ctx.measureText('M').width;
    cellW = measured > 4 ? measured : fontSize * 0.605;
    cellH = Math.round(fontSize * 1.12);
  }

  function resize(force = false) {
    const nextDPR = Math.min(window.devicePixelRatio || 1, 2);
    const nextW = window.innerWidth;
    const nextH = window.innerHeight;

    if (!force && Math.abs(nextW - w) < 2 && Math.abs(nextH - h) < 2 && nextDPR === DPR) {
      updateMainRect();
      return;
    }

    const prevW = w;
    const prevH = h;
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

    updateMainRect();
    buildLilyPads();
    if (petals.length === 0) initPetals();

    if (kois.length === 0) {
      initKois();
    } else if (prevW > 0 && prevH > 0) {
      const s = computeKoiScale();
      const sx = w / prevW;
      const sy = h / prevH;
      for (const koi of kois) {
        koi.x *= sx;
        koi.y *= sy;
        const mult = koi.isRoamer ? 158 : koi.id === 0 ? 192 : 184;
        const rMult = koi.isRoamer ? 17.6 : koi.id === 0 ? 21.5 : 20.5;
        koi.length = mult * s;
        koi.rMax = rMult * s;
        koi.segLen = koi.length / (SPINE_COUNT - 1);
        koi.baseSpeed = (koi.isRoamer ? 28 : koi.id === 0 ? 36 : 33) * s;
        for (const p of koi.spine) {
          p.x *= sx;
          p.y *= sy;
        }
      }
      for (const pet of petals) {
        pet.x *= sx;
        pet.y *= sy;
      }
    }

    renderFrame(performance.now() * 0.001);
  }

  // --- Event Listeners ---
  window.addEventListener(
    'pointermove',
    (e) => {
      const now = performance.now();
      const dt = Math.max(0.008, (now - pointer.lastMoveTime) * 0.001);
      if (pointer.active) {
        const dx = e.clientX - pointer.x;
        const dy = e.clientY - pointer.y;
        pointer.vx = dx / dt;
        pointer.vy = dy / dt;
        pointer.speed = Math.hypot(pointer.vx, pointer.vy);

        if (pointer.isDown) {
          pointer.dragDist += Math.hypot(dx, dy);
          // Click-and-drag water trail across open pond space
          if (
            !reducedMotion &&
            pointer.dragWater &&
            pointer.dragDist > 12 &&
            now - pointer.lastDragTime > 58
          ) {
            pointer.lastDragTime = now;
            spawnRipple(e.clientX, e.clientY, {
              maxAge: 1.55,
              speed: 86,
              strength: 0.48,
              band: 42,
              freq: 0.25,
              isUser: true,
            });
          }
        } else if (
          // Subtle fingertip wake when sweeping quickly through open water
          !reducedMotion &&
          pointer.speed > 340 &&
          now - pointer.lastWakeTime > 125 &&
          openWaterFactor(e.clientX, e.clientY) > 0.72
        ) {
          pointer.lastWakeTime = now;
          spawnRipple(e.clientX, e.clientY, {
            maxAge: 1.15,
            speed: 68,
            strength: 0.24,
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

  window.addEventListener('pointerleave', () => {
    pointer.active = false;
    pointer.isDown = false;
    pointer.dragWater = false;
    pointer.speed = 0;
  });

  window.addEventListener('blur', () => {
    pointer.active = false;
    pointer.isDown = false;
    pointer.dragWater = false;
    pointer.speed = 0;
  });

  window.addEventListener(
    'pointerdown',
    (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      const x = e.clientX;
      const y = e.clientY;

      pointer.isDown = true;
      pointer.downX = x;
      pointer.downY = y;
      pointer.dragDist = 0;
      const clickedText =
        e.target && typeof e.target.closest === 'function'
          ? Boolean(e.target.closest('a, button, p, h1, h2, li, span, code'))
          : false;
      pointer.dragWater = !clickedText;

      // Primary click ripple
      spawnRipple(x, y, {
        maxAge: 2.8,
        speed: 118,
        strength: 1.0,
        band: 74,
        freq: 0.22,
        isUser: true,
      });

      // Startle any koi very close to the splash
      let startledAny = false;
      for (const koi of kois) {
        const d = Math.hypot(koi.x - x, koi.y - y);
        const radius = koi.isRoamer ? 110 : 130;
        if (d < radius) {
          startledAny = true;
          const intensity = clamp(1 - d / radius, 0.3, 1.0);
          koi.fleeEnergy = Math.max(koi.fleeEnergy, (koi.isRoamer ? 0.38 : 0.5) + intensity * 0.45);
          const awayAngle = Math.atan2(koi.y - y, koi.x - x);
          koi.angle = wrapAngle(
            koi.angle + wrapAngle(awayAngle - koi.angle) * (0.4 + intensity * 0.45)
          );
        }
      }

      // Track whether this tap qualifies to drop a calm-water food pellet on release
      pointer.pendingPellet =
        !startledAny && !clickedText && !isInsideMainBox(x, y, 12);

      if (reducedMotion) {
        renderFrame(performance.now() * 0.001);
      }
    },
    { passive: true }
  );

  window.addEventListener(
    'pointerup',
    (e) => {
      if (pointer.pendingPellet && pointer.dragDist < 16 && !reducedMotion) {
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
      updateMainRect();
    },
    { passive: true }
  );

  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => resize(false), 100);
  });

  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => {
      const prevW = cellW;
      measureFontMetrics();
      if (Math.abs(cellW - prevW) > 0.25) {
        resize(true);
      }
    });
  }

  // --- Main Loop ---
  resize(true);

  let lastTime = performance.now();
  function loop(now) {
    const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) * 0.001));
    lastTime = now;
    const elapsed = now * 0.001;

    if (!document.hidden) {
      stepKois(dt, elapsed, true);
      stepEnvironment(dt, elapsed);
      renderFrame(elapsed);
    }

    if (!reducedMotion) {
      requestAnimationFrame(loop);
    }
  }

  if (!reducedMotion) {
    requestAnimationFrame(loop);
  }
})();
