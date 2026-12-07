(() => {
  const canvas = document.querySelector('[data-top-canvas]');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  let DPR = Math.min(window.devicePixelRatio || 1, 2);
  let w = 0;
  let h = 0;
  const FG = '#ecebe8';

  const mouse = { x: -999, y: -999, inside: false };

  function resize(force = false) {
    const nextDPR = Math.min(window.devicePixelRatio || 1, 2);
    const rect = canvas.parentElement.getBoundingClientRect();
    const nextW = Math.max(280, Math.floor(rect.width));
    const nextH = Math.max(64, Math.floor(rect.height));

    // Ignore mobile browser URL-bar scroll resize events when canvas size didn't actually change
    if (!force && Math.abs(nextW - w) < 2 && Math.abs(nextH - h) < 2 && nextDPR === DPR) {
      return;
    }

    DPR = nextDPR;
    w = nextW;
    h = nextH;
    canvas.width = w * DPR;
    canvas.height = h * DPR;
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    modes[modeIdx].init();
    modes[modeIdx].tick(performance.now());
  }

  // --- Mode 0: Wilson's Algorithm (Uniform Spanning Tree) ---
  let wil = {};
  function initWilson() {
    const step = 12;
    const cols = Math.floor((w - 12) / step);
    const rows = Math.floor((h - 12) / step);
    const ox = (w - (cols - 1) * step) / 2;
    const oy = (h - (rows - 1) * step) / 2;
    const inTree = new Uint8Array(cols * rows);
    inTree[Math.floor(Math.random() * cols * rows)] = 1;
    wil = { step, cols, rows, ox, oy, inTree, edges: [], walk: [], remaining: cols * rows - 1, doneTimer: 0, last: 0 };
    const target = Math.floor(cols * rows * 0.6);
    while (wil.remaining > target) stepWilson();
  }
  function stepWilson() {
    const { cols, rows, inTree } = wil;
    if (wil.remaining <= 0) {
      if (++wil.doneTimer > 80) initWilson();
      return;
    }
    if (wil.walk.length === 0) {
      let u = -1;
      for (let tries = 0; tries < 60; tries++) {
        const i = Math.floor(Math.random() * cols * rows);
        if (!inTree[i]) { u = i; break; }
      }
      if (u === -1) for (let i = 0; i < cols * rows; i++) if (!inTree[i]) { u = i; break; }
      if (u === -1) { wil.remaining = 0; return; }
      wil.walk.push(u);
      return;
    }
    const cur = wil.walk[wil.walk.length - 1];
    const cx = cur % cols, cy = Math.floor(cur / cols);
    const nb = [];
    if (cx > 0) nb.push(cur - 1);
    if (cx < cols - 1) nb.push(cur + 1);
    if (cy > 0) nb.push(cur - cols);
    if (cy < rows - 1) nb.push(cur + cols);
    const nxt = nb[Math.floor(Math.random() * nb.length)];
    if (inTree[nxt]) {
      wil.walk.push(nxt);
      for (let i = 0; i < wil.walk.length - 1; i++) {
        const a = wil.walk[i], b = wil.walk[i + 1];
        if (!inTree[a]) { inTree[a] = 1; wil.remaining--; }
        wil.edges.push([a, b]);
      }
      wil.walk = [];
    } else {
      const loopAt = wil.walk.indexOf(nxt);
      if (loopAt !== -1) wil.walk.length = loopAt + 1;
      else wil.walk.push(nxt);
    }
  }
  function tickWilson(t) {
    if (!reducedMotion && t - wil.last > 44) {
      wil.last = t;
      stepWilson(); stepWilson();
    }
    ctx.clearRect(0, 0, w, h);
    const { cols, step, ox, oy, edges, walk } = wil;
    ctx.strokeStyle = FG;
    ctx.lineWidth = 0.9;
    for (const [a, b] of edges) {
      const ax = ox + (a % cols) * step, ay = oy + Math.floor(a / cols) * step;
      const bx = ox + (b % cols) * step, by = oy + Math.floor(b / cols) * step;
      let alpha = 0.3;
      if (mouse.inside) {
        const d = Math.hypot((ax + bx) * 0.5 - mouse.x, (ay + by) * 0.5 - mouse.y);
        if (d < 95) alpha += (1 - d / 95) * 0.45;
      }
      ctx.globalAlpha = alpha;
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      ctx.stroke();
    }
    if (walk.length > 1) {
      ctx.globalAlpha = 0.72;
      ctx.beginPath();
      for (let i = 0; i < walk.length; i++) {
        const px = ox + (walk[i] % cols) * step;
        const py = oy + Math.floor(walk[i] / cols) * step;
        if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  // --- Mode 1: A* Shortest Path ---
  let ast = {};
  function initAstar() {
    const cell = 12;
    const cols = Math.floor((w - 12) / cell);
    const rows = Math.floor((h - 16) / cell);
    const ox = (w - cols * cell) / 2;
    const oy = (h - rows * cell) / 2;
    const walls = new Uint8Array(cols * rows);
    const start = [1, Math.floor(rows * 0.45)];
    const goal = [cols - 2, Math.floor(rows * 0.45)];
    for (let i = 0; i < walls.length; i++) walls[i] = Math.random() < 0.22 ? 1 : 0;
    const idx = (x, y) => y * cols + x;
    walls[idx(start[0], start[1])] = 0;
    walls[idx(goal[0], goal[1])] = 0;
    walls[idx(start[0] + 1, start[1])] = 0;
    walls[idx(goal[0] - 1, goal[1])] = 0;
    ast = { cell, cols, rows, ox, oy, walls, start, goal, last: 0 };
    resetAstarSearch();
    const presteps = w < 500 ? 40 : 95;
    for (let k = 0; k < presteps; k++) stepAstar();
  }
  function resetAstarSearch() {
    const n = ast.cols * ast.rows;
    ast.closed = new Uint8Array(n);
    ast.cameFrom = new Int16Array(n).fill(-1);
    ast.gScore = new Float32Array(n).fill(1e9);
    const s = ast.start[1] * ast.cols + ast.start[0];
    ast.gScore[s] = 0;
    ast.open = [s];
    ast.path = [];
    ast.doneWait = 0;
  }
  function stepAstar() {
    const { cols, rows, walls, goal, closed, cameFrom, gScore, open } = ast;
    if (ast.path.length > 0 || open.length === 0) {
      if (++ast.doneWait > 65) initAstar();
      return;
    }
    let bestK = 0, bestF = 1e9;
    for (let k = 0; k < open.length; k++) {
      const i = open[k];
      const f = gScore[i] + (Math.abs((i % cols) - goal[0]) + Math.abs(Math.floor(i / cols) - goal[1])) * 1.05;
      if (f < bestF) { bestF = f; bestK = k; }
    }
    const cur = open.splice(bestK, 1)[0];
    if (cur === goal[1] * cols + goal[0]) {
      let p = cur;
      while (p !== -1) { ast.path.push(p); p = cameFrom[p]; }
      ast.path.reverse();
      return;
    }
    closed[cur] = 1;
    const cx = cur % cols, cy = Math.floor(cur / cols);
    for (const [dx, dy] of [[1,0],[-1,0],[0,1],[0,-1]]) {
      const nx = cx + dx, ny = cy + dy;
      if (nx < 0 || nx >= cols || ny < 0 || ny >= rows) continue;
      const ni = ny * cols + nx;
      if (walls[ni] || closed[ni]) continue;
      const tg = gScore[cur] + 1;
      if (tg < gScore[ni]) {
        cameFrom[ni] = cur;
        gScore[ni] = tg;
        if (!open.includes(ni)) open.push(ni);
      }
    }
  }
  function tickAstar(t) {
    if (!reducedMotion && t - ast.last > 44) {
      ast.last = t;
      if (mouse.inside && mouse.x > w * 0.65) {
        const gy = Math.max(0, Math.min(ast.rows - 1, Math.floor((mouse.y - ast.oy) / ast.cell)));
        if (gy !== ast.goal[1]) {
          ast.goal[1] = gy;
          ast.walls[gy * ast.cols + ast.goal[0]] = 0;
          resetAstarSearch();
        }
      }
      stepAstar(); stepAstar();
    }
    ctx.clearRect(0, 0, w, h);
    const { cell, cols, rows, ox, oy, walls, closed, open, path, start, goal } = ast;
    ctx.fillStyle = FG;
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const i = y * cols + x, px = ox + x * cell, py = oy + y * cell;
        if (walls[i]) {
          ctx.globalAlpha = 0.18;
          ctx.fillRect(px + 1.5, py + 1.5, cell - 3, cell - 3);
        } else if (closed[i]) {
          ctx.globalAlpha = 0.12;
          ctx.beginPath();
          ctx.arc(px + cell / 2, py + cell / 2, 1.25, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
    ctx.globalAlpha = 0.42;
    for (const i of open) {
      ctx.beginPath();
      ctx.arc(ox + (i % cols) * cell + cell / 2, oy + Math.floor(i / cols) * cell + cell / 2, 1.7, 0, Math.PI * 2);
      ctx.fill();
    }
    if (path.length > 1) {
      ctx.strokeStyle = FG;
      ctx.lineWidth = 1.3;
      ctx.globalAlpha = 0.78;
      ctx.beginPath();
      for (let k = 0; k < path.length; k++) {
        const px = ox + (path[k] % cols) * cell + cell / 2;
        const py = oy + Math.floor(path[k] / cols) * cell + cell / 2;
        if (k === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.stroke();
    }
    ctx.globalAlpha = 0.85;
    for (const [gx, gy] of [start, goal]) {
      ctx.beginPath();
      ctx.arc(ox + gx * cell + cell / 2, oy + gy * cell + cell / 2, 2.3, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  // --- Mode 2: Langton's Ant ---
  let ant = {};
  const antDirs = [[0, -1], [1, 0], [0, 1], [-1, 0]];
  function initAnt() {
    const cell = 3;
    const cols = Math.floor(w / cell);
    const rows = Math.floor(h / cell);
    const ants = w < 500
      ? [
          { x: Math.floor(cols * 0.3), y: Math.floor(rows * 0.42), d: 0 },
          { x: Math.floor(cols * 0.7), y: Math.floor(rows * 0.42), d: 2 },
        ]
      : [
          { x: Math.floor(cols * 0.16), y: Math.floor(rows * 0.4), d: 0 },
          { x: Math.floor(cols * 0.38), y: Math.floor(rows * 0.4), d: 1 },
          { x: Math.floor(cols * 0.62), y: Math.floor(rows * 0.4), d: 2 },
          { x: Math.floor(cols * 0.84), y: Math.floor(rows * 0.4), d: 3 },
        ];
    ant = {
      cell, cols, rows,
      grid: new Uint8Array(cols * rows),
      ants,
      last: 0,
    };
    for (let i = 0; i < (w < 500 ? 600 : 950); i++) stepAnt();
  }
  function stepAnt() {
    const { cols, rows, grid, ants } = ant;
    for (const a of ants) {
      const idx = a.y * cols + a.x;
      if (grid[idx] === 0) { a.d = (a.d + 1) & 3; grid[idx] = 1; }
      else { a.d = (a.d + 3) & 3; grid[idx] = 0; }
      a.x = (a.x + antDirs[a.d][0] + cols) % cols;
      a.y = (a.y + antDirs[a.d][1] + rows) % rows;
    }
  }
  function tickAnt(t) {
    if (!reducedMotion && t - ant.last > 48) {
      ant.last = t;
      const steps = mouse.inside ? 10 : 4;
      for (let i = 0; i < steps; i++) stepAnt();
    }
    ctx.clearRect(0, 0, w, h);
    const { cell, cols, rows, grid, ants } = ant;
    ctx.fillStyle = FG;
    ctx.globalAlpha = 0.36;
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        if (grid[y * cols + x]) ctx.fillRect(x * cell, y * cell, cell - 0.5, cell - 0.5);
      }
    }
    ctx.globalAlpha = 0.86;
    for (const a of ants) ctx.fillRect(a.x * cell - 1, a.y * cell - 1, cell + 2, cell + 2);
    ctx.globalAlpha = 1;
  }

  // --- Mode 3: Voronoi Cell Drift ---
  let vorSites = [];
  function initVoronoi() {
    const count = w > 900 ? 28 : (w < 500 ? 12 : 20);
    vorSites = Array.from({ length: count }, (_, i) => ({
      x: ((i + 0.15 + Math.random() * 0.7) / count) * w,
      y: 10 + Math.random() * (h - 28),
      vx: (Math.random() - 0.5) * 0.32,
      vy: (Math.random() - 0.5) * 0.22,
    }));
  }
  function clipPoly(poly, ax, ay, bx, by) {
    const mx = (ax + bx) * 0.5, my = (ay + by) * 0.5;
    const nx = ax - bx, ny = ay - by;
    const out = [];
    for (let i = 0; i < poly.length; i++) {
      const p1 = poly[i], p2 = poly[(i + 1) % poly.length];
      const d1 = (p1[0] - mx) * nx + (p1[1] - my) * ny;
      const d2 = (p2[0] - mx) * nx + (p2[1] - my) * ny;
      if (d1 >= 0) {
        out.push(p1);
        if (d2 < 0) {
          const t = d1 / (d1 - d2);
          out.push([p1[0] + t * (p2[0] - p1[0]), p1[1] + t * (p2[1] - p1[1])]);
        }
      } else if (d2 >= 0) {
        const t = d1 / (d1 - d2);
        out.push([p1[0] + t * (p2[0] - p1[0]), p1[1] + t * (p2[1] - p1[1])]);
      }
    }
    return out;
  }
  function tickVoronoi() {
    if (!reducedMotion) {
      for (const s of vorSites) {
        s.x += s.vx; s.y += s.vy;
        if (s.x < 6 || s.x > w - 6) s.vx *= -1;
        if (s.y < 6 || s.y > h - 6) s.vy *= -1;
      }
    }
    ctx.clearRect(0, 0, w, h);
    const all = mouse.inside ? [...vorSites, { x: mouse.x, y: mouse.y }] : vorSites;
    ctx.strokeStyle = FG;
    ctx.lineWidth = 0.75;
    ctx.globalAlpha = 0.3;
    ctx.beginPath();
    for (let i = 0; i < all.length; i++) {
      let poly = [[0, 0], [w, 0], [w, h], [0, h]];
      const a = all[i];
      for (let j = 0; j < all.length; j++) {
        if (i === j) continue;
        poly = clipPoly(poly, a.x, a.y, all[j].x, all[j].y);
        if (!poly.length) break;
      }
      if (poly.length > 1) {
        ctx.moveTo(poly[0][0], poly[0][1]);
        for (let k = 1; k < poly.length; k++) ctx.lineTo(poly[k][0], poly[k][1]);
        ctx.closePath();
      }
    }
    ctx.stroke();
    ctx.fillStyle = FG;
    ctx.globalAlpha = 0.45;
    for (const s of all) {
      ctx.beginPath();
      ctx.arc(s.x, s.y, 1.2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  const modes = [
    { init: initWilson, tick: tickWilson },
    { init: initAstar, tick: tickAstar },
    { init: initAnt, tick: tickAnt },
    { init: initVoronoi, tick: tickVoronoi },
  ];

  let modeIdx = Math.floor(Math.random() * modes.length);

  canvas.addEventListener('mousemove', (e) => {
    const r = canvas.getBoundingClientRect();
    mouse.x = e.clientX - r.left;
    mouse.y = e.clientY - r.top;
    mouse.inside = true;
  });
  canvas.addEventListener('mouseleave', () => {
    mouse.inside = false;
    mouse.x = -999;
    mouse.y = -999;
  });
  canvas.addEventListener('click', () => {
    modeIdx = (modeIdx + 1) % modes.length;
    modes[modeIdx].init();
    modes[modeIdx].tick(performance.now());
  });

  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => resize(false), 120);
  });

  resize(true);

  function loop(t) {
    modes[modeIdx].tick(t);
    if (!reducedMotion) requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);
})();
