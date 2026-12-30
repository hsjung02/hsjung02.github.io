/* Interactive PMDS Playground — Planar SE(3) slice matching pmds.PMDS */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.PMDSPlayground = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const WORLD_W = 2.0; // meters, x in [-1.0, 1.0]
  const WORLD_H = 1.25; // meters, y in [-0.625, 0.625]
  const DEFAULT_DT = 0.01; // 100 Hz uniform time-axis resampling
  const DEFAULT_K = 3.0; // contracting gain k
  const DEFAULT_EPS = 1e-2; // squared weighted tangent speed cutoff (<mvf, mvf>_W)
  const CONTROL_DT = 0.01; // fixed simulation step (s)
  const MIN_STROKE_LENGTH = 0.06; // meters (~22 px on 760 px canvas)
  const MIN_STROKE_DURATION = 0.12; // seconds
  const JITTER_DEADZONE = 0.003; // meters (~1.1 px) for stationary hold stability

  /**
   * Planar SE(3) PMDS with fixed z = 0, fixed R = I_3, and W = diag(1, 1, 1, 0.1, 0.1, 0.1).
   * Algebraically identical to pmds.PMDS on the planar SE(3) manifold.
   */
  class PlanarPMDS {
    constructor(points, options) {
      const opts = options || {};
      if (!Array.isArray(points) || points.length < 2) {
        throw new Error("points must contain at least 2 [x, y] samples");
      }
      this.points = points.map((p) => [Number(p[0]), Number(p[1])]);
      this.dt = opts.dt !== undefined ? Number(opts.dt) : DEFAULT_DT;
      this.k = opts.k !== undefined ? Number(opts.k) : DEFAULT_K;
      this.projectionEps = opts.projectionEps !== undefined ? Number(opts.projectionEps) : DEFAULT_EPS;
      if (!Number.isFinite(this.dt) || this.dt <= 0) {
        throw new Error("dt must be finite and positive");
      }
      if (!Number.isFinite(this.projectionEps) || this.projectionEps <= 0) {
        throw new Error("projectionEps must be finite and positive");
      }

      this.pointsLength = this.points.length - 1;
      this.duration = this.pointsLength * this.dt;
      this.s = 0.0;

      this._delta = new Array(this.pointsLength);
      for (let i = 0; i < this.pointsLength; i++) {
        const a = this.points[i];
        const b = this.points[i + 1];
        if (a[0] === b[0] && a[1] === b[1]) {
          this._delta[i] = [0.0, 0.0];
        } else {
          this._delta[i] = [b[0] - a[0], b[1] - a[1]];
        }
      }
    }

    reset(pos) {
      if (pos === undefined || pos === null) {
        this.s = 0.0;
      } else {
        this.setSFromPoint(pos);
      }
      return this.s;
    }

    setSFromPoint(pos) {
      const x = pos[0];
      const y = pos[1];
      let bestIdx = 0;
      let bestCost = Infinity;
      for (let i = 0; i < this.points.length; i++) {
        const dx = this.points[i][0] - x;
        const dy = this.points[i][1] - y;
        const cost = dx * dx + dy * dy;
        if (cost < bestCost) {
          bestCost = cost;
          bestIdx = i;
        }
      }
      this.s = Math.min(bestIdx * this.dt, this.duration);
      return this.s;
    }

    _index() {
      if (this.s >= this.duration) {
        return [this.points.length - 2, 1.0];
      }
      const quotient = Math.min(Math.max(this.s / this.dt, 0.0), this.points.length - 1);
      const index = Math.min(Math.max(Math.floor(quotient), 0), this.points.length - 2);
      return [index, quotient - index];
    }

    reference() {
      const [index, factor] = this._index();
      const base = this.points[index];
      const delta = this._delta[index];
      return [base[0] + factor * delta[0], base[1] + factor * delta[1]];
    }

    _phaseTwist() {
      if (this.s < 0.0 || this.s >= this.duration - 1e-14) {
        return [0.0, 0.0];
      }
      const [index] = this._index();
      const delta = this._delta[index];
      return [delta[0] / this.dt, delta[1] / this.dt];
    }

    mvf() {
      return this._phaseTwist();
    }

    spring(pos) {
      const ref = this.reference();
      return [ref[0] - pos[0], ref[1] - pos[1]];
    }

    cvf(pos, mvfVec) {
      const sp = this.spring(pos);
      const m = mvfVec || this.mvf();
      const den = m[0] * m[0] + m[1] * m[1];
      if (den < this.projectionEps) {
        return sp;
      }
      const proj = (m[0] * sp[0] + m[1] * sp[1]) / den;
      return [sp[0] - proj * m[0], sp[1] - proj * m[1]];
    }

    gvf(pos) {
      const m = this.mvf();
      const c = this.cvf(pos, m);
      return [m[0] + this.k * c[0], m[1] + this.k * c[1]];
    }

    isDemonstratedPause() {
      const m = this.mvf();
      return m[0] * m[0] + m[1] * m[1] < this.projectionEps;
    }

    updatePhase(pos, vel, dtStep) {
      const m = this.mvf();
      const den = m[0] * m[0] + m[1] * m[1];
      const sdot = den < this.projectionEps ? 1.0 : (m[0] * vel[0] + m[1] * vel[1]) / den;
      const h = dtStep !== undefined && dtStep !== null ? dtStep : this.dt;
      this.s = Math.min(Math.max(this.s + sdot * h, 0.0), this.duration);
      return this.s;
    }
  }

  /**
   * Default self-intersecting figure-eight demonstration (T = 6.0 s, dt = 0.01 s).
   * Starts and ends at (-0.68, 0) and crosses (0, 0) twice at s = 1.5 s and s = 4.5 s
   * along distinct tangents.
   */
  function makeFigureEight(dt, duration) {
    const h = dt !== undefined ? dt : DEFAULT_DT;
    const T = duration !== undefined ? duration : 6.0;
    const steps = Math.round(T / h);
    const points = new Array(steps + 1);
    for (let i = 0; i <= steps; i++) {
      const u = i / steps;
      const x = -0.68 * Math.cos(2.0 * Math.PI * u);
      const y = -0.4 * Math.sin(4.0 * Math.PI * u);
      points[i] = [x, y];
    }
    return { points, dt: h, duration: steps * h, name: "Figure-eight" };
  }

  /**
   * Uniformly resample a time-stamped stroke [{t, x, y}, ...] on the time axis.
   * Preserves recorded pauses (no arc-length reparameterization) and applies one
   * narrow 3-tap smoothing pass [0.25, 0.5, 0.25] that leaves stationary plateaus
   * untouched while attenuating single-pixel pointer quantization.
   */
  function resampleStroke(rawSamples, dt) {
    const h = dt !== undefined ? dt : DEFAULT_DT;
    if (!Array.isArray(rawSamples) || rawSamples.length < 2) {
      return { ok: false, reason: "empty_stroke" };
    }

    const t0 = rawSamples[0].t;
    const tEnd = rawSamples[rawSamples.length - 1].t;
    const duration = tEnd - t0;

    let pathLength = 0.0;
    for (let i = 1; i < rawSamples.length; i++) {
      const dx = rawSamples[i].x - rawSamples[i - 1].x;
      const dy = rawSamples[i].y - rawSamples[i - 1].y;
      pathLength += Math.hypot(dx, dy);
    }

    if (pathLength < MIN_STROKE_LENGTH || duration < MIN_STROKE_DURATION) {
      return { ok: false, reason: "empty_stroke", pathLength, duration };
    }

    const steps = Math.max(2, Math.round(duration / h));
    const sampled = new Array(steps + 1);
    let cursor = 0;
    for (let i = 0; i <= steps; i++) {
      const targetT = t0 + Math.min(i * h, duration);
      while (cursor < rawSamples.length - 2 && rawSamples[cursor + 1].t < targetT) {
        cursor++;
      }
      const a = rawSamples[cursor];
      const b = rawSamples[cursor + 1];
      const span = b.t - a.t;
      if (span <= 1e-12) {
        sampled[i] = [b.x, b.y];
      } else {
        const alpha = Math.min(Math.max((targetT - a.t) / span, 0.0), 1.0);
        sampled[i] = [a.x + alpha * (b.x - a.x), a.y + alpha * (b.y - a.y)];
      }
    }

    // Single gentle [0.25, 0.5, 0.25] pass preserves constant pauses & endpoints exactly.
    const points = new Array(sampled.length);
    points[0] = [sampled[0][0], sampled[0][1]];
    points[sampled.length - 1] = [sampled[sampled.length - 1][0], sampled[sampled.length - 1][1]];
    for (let i = 1; i < sampled.length - 1; i++) {
      points[i] = [
        0.25 * sampled[i - 1][0] + 0.5 * sampled[i][0] + 0.25 * sampled[i + 1][0],
        0.25 * sampled[i - 1][1] + 0.5 * sampled[i][1] + 0.25 * sampled[i + 1][1],
      ];
    }

    return { ok: true, points, dt: h, duration: steps * h, pathLength };
  }

  /**
   * Viridis-inspired phase colormap (t in [0, 1]) returning rgb(...) string.
   */
  function phaseColor(u) {
    const stops = [
      [68, 1, 84],
      [59, 82, 139],
      [33, 145, 140],
      [94, 201, 98],
      [230, 198, 32],
    ];
    const clamped = Math.min(Math.max(u, 0.0), 1.0);
    const scaled = clamped * (stops.length - 1);
    const idx = Math.min(Math.floor(scaled), stops.length - 2);
    const f = scaled - idx;
    const c0 = stops[idx];
    const c1 = stops[idx + 1];
    const r = Math.round(c0[0] + f * (c1[0] - c0[0]));
    const g = Math.round(c0[1] + f * (c1[1] - c0[1]));
    const b = Math.round(c0[2] + f * (c1[2] - c0[2]));
    return `rgb(${r}, ${g}, ${b})`;
  }

  function mount(container) {
    if (!container) return null;

    const canvas = container.querySelector("[data-pmds-canvas]");
    const chartCanvas = container.querySelector("[data-pmds-chart]");
    const btnPlay = container.querySelector("[data-pmds-play]");
    const btnReset = container.querySelector("[data-pmds-reset]");
    const btnDraw = container.querySelector("[data-pmds-draw]");
    const btnFigure8 = container.querySelector("[data-pmds-fig8]");
    const vfModeButtons = Array.from(container.querySelectorAll("[data-pmds-vf-mode]"));
    const elTime = container.querySelector("[data-pmds-time]");
    const elPhase = container.querySelector("[data-pmds-phase]");
    const elDuration = container.querySelector("[data-pmds-duration]");
    const elStatus = container.querySelector("[data-pmds-status]");
    const elHint = container.querySelector("[data-pmds-hint]");

    const ctx = canvas.getContext("2d");
    const chartCtx = chartCanvas.getContext("2d");

    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    let cssW = 760;
    let cssH = 475;
    let chartCssW = 760;
    let chartCssH = 128;

    let field = null;
    let demoName = "Figure-eight";
    let pauseMarkers = []; // world [x, y] centers of recorded pauses
    let mode = "idle"; // 'idle' | 'playing' | 'paused' | 'draw_ready' | 'drawing'
    let pos = [0, 0];
    let elapsed = 0.0;
    let trail = [];
    let chartHistory = []; // [{t, s, state}]
    let dragging = false;
    let activePointerId = null;
    let dragTarget = [0, 0];
    let dragLastVel = [0, 0];
    let vfMode = "live"; // 'live' | 'closest' | 'off'
    let cachedClosestStreams = null;
    let cachedLivePhase = NaN;
    let cachedLiveStreams = null;

    // Drawing state
    let rawStroke = [];
    let drawStartMs = 0;
    let drawLastWorld = [0, 0];

    let lastFrameMs = null;
    let accumulator = 0.0;

    function resizeCanvases() {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.parentElement.getBoundingClientRect();
      cssW = Math.max(300, Math.floor(rect.width));
      cssH = Math.round((cssW * WORLD_H) / WORLD_W);
      canvas.style.width = `${cssW}px`;
      canvas.style.height = `${cssH}px`;
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);

      chartCssW = cssW;
      chartCssH = 128;
      chartCanvas.style.width = `${chartCssW}px`;
      chartCanvas.style.height = `${chartCssH}px`;
      chartCanvas.width = Math.round(chartCssW * dpr);
      chartCanvas.height = Math.round(chartCssH * dpr);
      render();
    }

    function worldToPx(wx, wy) {
      const px = ((wx + WORLD_W * 0.5) / WORLD_W) * cssW;
      const py = ((WORLD_H * 0.5 - wy) / WORLD_H) * cssH;
      return [px, py];
    }

    function pxToWorld(px, py) {
      const wx = (px / cssW) * WORLD_W - WORLD_W * 0.5;
      const wy = WORLD_H * 0.5 - (py / cssH) * WORLD_H;
      return [Math.min(Math.max(wx, -WORLD_W * 0.48), WORLD_W * 0.48), Math.min(Math.max(wy, -WORLD_H * 0.48), WORLD_H * 0.48)];
    }

    function pointerWorld(ev) {
      const rect = canvas.getBoundingClientRect();
      return pxToWorld(ev.clientX - rect.left, ev.clientY - rect.top);
    }

    function computePauseMarkers(f) {
      const markers = [];
      let runStart = -1;
      for (let i = 0; i < f.pointsLength; i++) {
        const d = f._delta[i];
        const vx = d[0] / f.dt;
        const vy = d[1] / f.dt;
        const slow = vx * vx + vy * vy < f.projectionEps;
        if (slow && runStart === -1) {
          runStart = i;
        } else if (!slow && runStart !== -1) {
          const runLen = i - runStart;
          if (runLen * f.dt >= 0.25) {
            const mid = Math.floor((runStart + i) / 2);
            markers.push({
              x: f.points[mid][0],
              y: f.points[mid][1],
              duration: runLen * f.dt,
            });
          }
          runStart = -1;
        }
      }
      if (runStart !== -1) {
        const runLen = f.pointsLength - runStart;
        if (runLen * f.dt >= 0.25) {
          const mid = Math.floor((runStart + f.pointsLength) / 2);
          markers.push({
            x: f.points[mid][0],
            y: f.points[mid][1],
            duration: runLen * f.dt,
          });
        }
      }
      return markers;
    }

    function loadDemo(points, dt, name) {
      field = new PlanarPMDS(points, { dt, k: DEFAULT_K, projectionEps: DEFAULT_EPS });
      demoName = name;
      pauseMarkers = computePauseMarkers(field);
      cachedClosestStreams = null;
      cachedLivePhase = NaN;
      cachedLiveStreams = null;
      resetPlayback(false);
    }

    function resetPlayback(keepPlaying) {
      field.reset(null);
      pos = [field.points[0][0], field.points[0][1]];
      elapsed = 0.0;
      trail = [[pos[0], pos[1]]];
      chartHistory = [{ t: 0.0, s: 0.0, state: "replay" }];
      dragging = false;
      activePointerId = null;
      accumulator = 0.0;
      mode = keepPlaying ? "playing" : "idle";
      updateControls();
      updateReadout(keepPlaying ? "Replaying" : "Ready — press Play or grab the dot", "neutral");
      render();
    }

    function setHint(text, isWarning) {
      if (!elHint) return;
      elHint.textContent = text;
      elHint.classList.toggle("is-warning", Boolean(isWarning));
    }

    function updateReadout(statusText, tone) {
      if (elTime) elTime.textContent = `${elapsed.toFixed(2)} s`;
      if (elPhase) elPhase.textContent = `${field ? field.s.toFixed(2) : "0.00"} s`;
      if (elDuration) elDuration.textContent = `${field ? field.duration.toFixed(2) : "0.00"} s`;
      if (elStatus) {
        elStatus.textContent = statusText;
        elStatus.dataset.tone = tone || "neutral";
      }
    }

    function updateControls() {
      const isDrawingMode = mode === "draw_ready" || mode === "drawing";
      if (btnPlay) {
        btnPlay.disabled = isDrawingMode || !field;
        const label = btnPlay.querySelector("[data-pmds-play-label]") || btnPlay.querySelector("span:last-child");
        const playIcon = btnPlay.querySelector("[data-pmds-icon-play]");
        const pauseIcon = btnPlay.querySelector("[data-pmds-icon-pause]");
        const isPlaying = mode === "playing";
        const isDone = field && field.s >= field.duration - 1e-6 && !isPlaying;
        if (label) {
          label.textContent = isPlaying ? "Pause" : isDone ? "Replay" : "Play";
        }
        if (playIcon) playIcon.classList.toggle("is-hidden", isPlaying);
        if (pauseIcon) pauseIcon.classList.toggle("is-hidden", !isPlaying);
      }
      if (btnReset) btnReset.disabled = isDrawingMode || !field;
      if (btnDraw) {
        btnDraw.classList.toggle("is-active-mode", isDrawingMode);
        const label = btnDraw.querySelector("span:last-child");
        if (label) {
          label.textContent = demoName === "Custom" ? "Draw again" : "Draw trajectory";
        }
      }
      for (const btn of vfModeButtons) {
        const m = btn.getAttribute("data-pmds-vf-mode");
        const active = vfMode === m && !isDrawingMode;
        btn.disabled = isDrawingMode || !field;
        btn.classList.toggle("is-active-mode", active);
        btn.setAttribute("aria-pressed", active ? "true" : "false");
      }
      canvas.classList.toggle("is-draw-mode", isDrawingMode);
      canvas.classList.toggle("is-dragging", dragging);
    }

    function stepPhysics(dtStep) {
      if (!field) return;
      const prevPos = [pos[0], pos[1]];
      const prevS = field.s;
      const pausedInDemo = field.isDemonstratedPause();
      const atEnd = field.s >= field.duration - 1e-9;

      let stateTag = "replay";
      let statusLabel = "Replaying";
      let tone = "blue";

      if (dragging) {
        const nextPos = [dragTarget[0], dragTarget[1]];
        const vAct = [(nextPos[0] - prevPos[0]) / dtStep, (nextPos[1] - prevPos[1]) / dtStep];
        dragLastVel = vAct;
        field.updatePhase(prevPos, vAct, dtStep);
        pos = nextPos;

        const ds = field.s - prevS;
        const speed = Math.hypot(vAct[0], vAct[1]);
        if (pausedInDemo && !atEnd) {
          stateTag = "demo_pause";
          statusLabel = "Recorded pause — phase s(t) advancing";
          tone = "green";
        } else if (speed < 0.03) {
          stateTag = "held";
          statusLabel = "Held by user — phase s(t) frozen";
          tone = "amber";
        } else if (ds < -1e-4) {
          stateTag = "reverse";
          statusLabel = "Dragged backward — phase s(t) decreasing";
          tone = "red";
        } else {
          stateTag = "held";
          statusLabel = "External guidance — phase tracks motion";
          tone = "amber";
        }
      } else {
        const vCmd = field.gvf(prevPos);
        field.updatePhase(prevPos, vCmd, dtStep);
        pos = [prevPos[0] + vCmd[0] * dtStep, prevPos[1] + vCmd[1] * dtStep];

        const ref = field.reference();
        const distToRef = Math.hypot(ref[0] - pos[0], ref[1] - pos[1]);
        if (atEnd && distToRef < 0.01) {
          stateTag = "done";
          statusLabel = "Completed — press Replay or Reset";
          tone = "neutral";
          mode = "idle";
          updateControls();
        } else if (pausedInDemo && !atEnd) {
          stateTag = "demo_pause";
          statusLabel = "Recorded pause — dot waits while s(t) advances";
          tone = "green";
        } else if (distToRef > 0.04) {
          stateTag = "recover";
          statusLabel = "Recovering to path from current phase";
          tone = "blue";
        }
      }

      elapsed += dtStep;
      const lastTrail = trail[trail.length - 1];
      if (!lastTrail || Math.hypot(pos[0] - lastTrail[0], pos[1] - lastTrail[1]) > 0.005) {
        trail.push([pos[0], pos[1]]);
        if (trail.length > 1200) trail.shift();
      }

      chartHistory.push({ t: elapsed, s: field.s, state: stateTag });
      if (chartHistory.length > 3000) chartHistory.shift();

      updateReadout(statusLabel, tone);
    }

    function drawArrow(c, x1, y1, x2, y2, color, headLen) {
      const dx = x2 - x1;
      const dy = y2 - y1;
      const len = Math.hypot(dx, dy);
      if (len < 3) return;
      const ang = Math.atan2(dy, dx);
      c.save();
      c.strokeStyle = color;
      c.fillStyle = color;
      c.lineWidth = 2;
      c.beginPath();
      c.moveTo(x1, y1);
      c.lineTo(x2, y2);
      c.stroke();
      c.beginPath();
      c.moveTo(x2, y2);
      c.lineTo(x2 - headLen * Math.cos(ang - 0.45), y2 - headLen * Math.sin(ang - 0.45));
      c.lineTo(x2 - headLen * Math.cos(ang + 0.45), y2 - headLen * Math.sin(ang + 0.45));
      c.closePath();
      c.fill();
      c.restore();
    }

    /**
     * Build evenly spaced curved streamlines (matplotlib.pyplot.streamplot style)
     * via an occupancy mask + spiral boundary-inward seeding + bidirectional RK2.
     */
    function computeStreamlines(evalVel, opts) {
      const cfg = opts || {};
      const xMin = -WORLD_W * 0.5;
      const xMax = WORLD_W * 0.5;
      const yMin = -WORLD_H * 0.5;
      const yMax = WORLD_H * 0.5;
      const maskCols = cfg.maskCols || 34;
      const maskRows = cfg.maskRows || 22;
      const stepWorld = cfg.stepWorld || 0.028;
      const maxHalfSteps = cfg.maxHalfSteps || 48;

      const occupied = new Uint8Array(maskCols * maskRows);

      function cellOf(wx, wy) {
        const c = Math.floor(((wx - xMin) / (xMax - xMin)) * maskCols);
        const r = Math.floor(((wy - yMin) / (yMax - yMin)) * maskRows);
        if (c < 0 || c >= maskCols || r < 0 || r >= maskRows) return -1;
        return r * maskCols + c;
      }

      // Generate starting cells in concentric rings from outer boundary inward (like Matplotlib)
      const seeds = [];
      let left = 0;
      let right = maskCols - 1;
      let bottom = 0;
      let top = maskRows - 1;
      while (left <= right && bottom <= top) {
        for (let c = left; c <= right; c++) seeds.push([c, bottom]);
        for (let r = bottom + 1; r <= top; r++) seeds.push([right, r]);
        if (bottom < top) {
          for (let c = right - 1; c >= left; c--) seeds.push([c, top]);
        }
        if (left < right) {
          for (let r = top - 1; r > bottom; r--) seeds.push([left, r]);
        }
        left++;
        right--;
        bottom++;
        top--;
      }

      function traceDirection(x0, y0, sign, localVisited) {
        const pts = [];
        let x = x0;
        let y = y0;
        let prevCell = cellOf(x, y);

        for (let step = 0; step < maxHalfSteps; step++) {
          const v1 = evalVel(x, y);
          const s1 = Math.hypot(v1[0], v1[1]);
          if (!Number.isFinite(s1) || s1 < 1e-3) break;
          const ux1 = (sign * v1[0]) / s1;
          const uy1 = (sign * v1[1]) / s1;

          // RK2 midpoint evaluation
          const xm = x + 0.5 * stepWorld * ux1;
          const ym = y + 0.5 * stepWorld * uy1;
          if (xm < xMin || xm > xMax || ym < yMin || ym > yMax) break;

          const v2 = evalVel(xm, ym);
          const s2 = Math.hypot(v2[0], v2[1]);
          if (!Number.isFinite(s2) || s2 < 1e-3) break;
          const ux2 = (sign * v2[0]) / s2;
          const uy2 = (sign * v2[1]) / s2;

          const xn = x + stepWorld * ux2;
          const yn = y + stepWorld * uy2;
          if (xn < xMin || xn > xMax || yn < yMin || yn > yMax) {
            pts.push([Math.min(Math.max(xn, xMin), xMax), Math.min(Math.max(yn, yMin), yMax)]);
            break;
          }

          const nextCell = cellOf(xn, yn);
          if (nextCell < 0) break;
          if (nextCell !== prevCell) {
            if (occupied[nextCell] || localVisited.has(nextCell)) break;
            localVisited.add(nextCell);
            prevCell = nextCell;
          }

          x = xn;
          y = yn;
          pts.push([x, y]);
        }
        return pts;
      }

      const streamlines = [];
      for (let i = 0; i < seeds.length; i++) {
        const sc = seeds[i][0];
        const sr = seeds[i][1];
        const seedIdx = sr * maskCols + sc;
        if (occupied[seedIdx]) continue;

        const sx = xMin + ((sc + 0.5) / maskCols) * (xMax - xMin);
        const sy = yMin + ((sr + 0.5) / maskRows) * (yMax - yMin);
        const v0 = evalVel(sx, sy);
        if (Math.hypot(v0[0], v0[1]) < 1e-3) {
          occupied[seedIdx] = 1;
          continue;
        }

        const localVisited = new Set([seedIdx]);
        const fwd = traceDirection(sx, sy, +1, localVisited);
        const bwd = traceDirection(sx, sy, -1, localVisited);

        if (fwd.length + bwd.length < 3) {
          occupied[seedIdx] = 1;
          continue;
        }

        bwd.reverse();
        const line = bwd.concat([[sx, sy]], fwd);
        for (const cIdx of localVisited) occupied[cIdx] = 1;
        streamlines.push(line);
      }

      return streamlines;
    }

    function getClosestPointStreamlines() {
      if (cachedClosestStreams) return cachedClosestStreams;
      if (!field) return [];

      // Precompute velocity field gvf(x, y; s*(x)) on a 48x30 grid (matches paper's 2x2 streamplot)
      const nx = 48;
      const ny = 30;
      const xMin = -WORLD_W * 0.5;
      const xMax = WORLD_W * 0.5;
      const yMin = -WORLD_H * 0.5;
      const yMax = WORLD_H * 0.5;
      const uGrid = new Float64Array(nx * ny);
      const vGrid = new Float64Array(nx * ny);

      const savedS = field.s;
      for (let r = 0; r < ny; r++) {
        const wy = yMin + (r / (ny - 1)) * (yMax - yMin);
        for (let c = 0; c < nx; c++) {
          const wx = xMin + (c / (nx - 1)) * (xMax - xMin);
          field.setSFromPoint([wx, wy]);
          const g = field.gvf([wx, wy]);
          uGrid[r * nx + c] = g[0];
          vGrid[r * nx + c] = g[1];
        }
      }
      field.s = savedS;

      function sampleBilinear(wx, wy) {
        const fx = Math.min(Math.max(((wx - xMin) / (xMax - xMin)) * (nx - 1), 0), nx - 1.0001);
        const fy = Math.min(Math.max(((wy - yMin) / (yMax - yMin)) * (ny - 1), 0), ny - 1.0001);
        const c0 = Math.floor(fx);
        const r0 = Math.floor(fy);
        const tx = fx - c0;
        const ty = fy - r0;
        const i00 = r0 * nx + c0;
        const i10 = i00 + 1;
        const i01 = i00 + nx;
        const i11 = i01 + 1;
        const u = (1 - tx) * (1 - ty) * uGrid[i00] + tx * (1 - ty) * uGrid[i10] + (1 - tx) * ty * uGrid[i01] + tx * ty * uGrid[i11];
        const v = (1 - tx) * (1 - ty) * vGrid[i00] + tx * (1 - ty) * vGrid[i10] + (1 - tx) * ty * vGrid[i01] + tx * ty * vGrid[i11];
        return [u, v];
      }

      cachedClosestStreams = computeStreamlines(sampleBilinear, { maskCols: 30, maskRows: 19, stepWorld: 0.02, maxHalfSteps: 9 });
      return cachedClosestStreams;
    }

    /**
     * Build fixed-anchor short curved streamlets for live animation.
     * Anchors never move or pop across frames, so the flow rotates smoothly
     * with phase s(t) without any visual strobing or long cluttering lines.
     */
    function getLiveStreamlets() {
      if (!field) return [];
      if (cachedLiveStreams && Math.abs(field.s - cachedLivePhase) < 1e-6) {
        return cachedLiveStreams;
      }

      const ref = field.reference();
      const m = field.mvf();
      const den = m[0] * m[0] + m[1] * m[1];
      const zeroTangent = den < field.projectionEps;
      const k = field.k;

      function evalLive(wx, wy) {
        const sx = ref[0] - wx;
        const sy = ref[1] - wy;
        let cxVec = sx;
        let cyVec = sy;
        if (!zeroTangent) {
          const proj = (m[0] * sx + m[1] * sy) / den;
          cxVec = sx - proj * m[0];
          cyVec = sy - proj * m[1];
        }
        return [m[0] + k * cxVec, m[1] + k * cyVec];
      }

      const cols = 14;
      const rows = 9;
      const xMin = -0.88;
      const xMax = 0.88;
      const yMin = -0.45; // clear of bottom legend pill
      const yMax = 0.54;
      const halfSteps = 4;
      const maxStep = 0.0105; // ~32 px total curve length (~65% of cell spacing)

      const streamlets = [];
      for (let r = 0; r < rows; r++) {
        const gy = yMin + (r / (rows - 1)) * (yMax - yMin);
        for (let c = 0; c < cols; c++) {
          const gx = xMin + (c / (cols - 1)) * (xMax - xMin);
          const v0 = evalLive(gx, gy);
          const s0 = Math.hypot(v0[0], v0[1]);
          if (s0 < 0.02) continue;

          // Smoothly shorten streamlets very close to a pause/goal sink
          const ds = maxStep * (s0 / (s0 + 0.3));
          if (ds * halfSteps * 2 < 0.012) continue;

          const bwd = [];
          let bx = gx;
          let by = gy;
          for (let i = 0; i < halfSteps; i++) {
            const v1 = evalLive(bx, by);
            const n1 = Math.hypot(v1[0], v1[1]);
            if (n1 < 1e-3) break;
            const xm = bx - (0.5 * ds * v1[0]) / n1;
            const ym = by - (0.5 * ds * v1[1]) / n1;
            const v2 = evalLive(xm, ym);
            const n2 = Math.hypot(v2[0], v2[1]);
            if (n2 < 1e-3) break;
            bx -= (ds * v2[0]) / n2;
            by -= (ds * v2[1]) / n2;
            bwd.push([bx, by]);
          }
          bwd.reverse();

          const fwd = [];
          let fx = gx;
          let fy = gy;
          for (let i = 0; i < halfSteps; i++) {
            const v1 = evalLive(fx, fy);
            const n1 = Math.hypot(v1[0], v1[1]);
            if (n1 < 1e-3) break;
            const xm = fx + (0.5 * ds * v1[0]) / n1;
            const ym = fy + (0.5 * ds * v1[1]) / n1;
            const v2 = evalLive(xm, ym);
            const n2 = Math.hypot(v2[0], v2[1]);
            if (n2 < 1e-3) break;
            fx += (ds * v2[0]) / n2;
            fy += (ds * v2[1]) / n2;
            fwd.push([fx, fy]);
          }

          const line = bwd.concat([[gx, gy]], fwd);
          if (line.length >= 3) streamlets.push(line);
        }
      }

      cachedLivePhase = field.s;
      cachedLiveStreams = streamlets;
      return streamlets;
    }

    function renderVectorField() {
      if (!field || vfMode === "off") return;

      const isLive = vfMode === "live";
      const streams = isLive ? getLiveStreamlets() : getClosestPointStreamlines();
      const isPauseOrEnd = field.isDemonstratedPause() || field.s >= field.duration - 1e-9;

      // Calm, low-fatigue ink: slate normally, emerald on pause/goal sink, amber while held
      let strokeColor = "rgba(55, 65, 81, 0.44)";
      if (isLive) {
        if (dragging) {
          strokeColor = "rgba(180, 83, 9, 0.46)";
        } else if (isPauseOrEnd) {
          strokeColor = "rgba(4, 120, 87, 0.48)";
        }
      }

      ctx.save();
      ctx.strokeStyle = strokeColor;
      ctx.fillStyle = strokeColor;
      ctx.lineWidth = isLive ? 1.25 : 1.1;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";

      const headLen = isLive ? 5.6 : 5.8;

      for (let sIdx = 0; sIdx < streams.length; sIdx++) {
        const line = streams[sIdx];
        if (line.length < 2) continue;

        const pxPts = new Array(line.length);
        const cumLen = new Float64Array(line.length);
        pxPts[0] = worldToPx(line[0][0], line[0][1]);
        cumLen[0] = 0.0;
        for (let i = 1; i < line.length; i++) {
          pxPts[i] = worldToPx(line[i][0], line[i][1]);
          cumLen[i] = cumLen[i - 1] + Math.hypot(pxPts[i][0] - pxPts[i - 1][0], pxPts[i][1] - pxPts[i - 1][1]);
        }

        const totalPx = cumLen[line.length - 1];
        if (totalPx < 7) continue;

        // Stroke the short curved flow segment
        ctx.beginPath();
        ctx.moveTo(pxPts[0][0], pxPts[0][1]);
        for (let i = 1; i < pxPts.length; i++) {
          ctx.lineTo(pxPts[i][0], pxPts[i][1]);
        }
        ctx.stroke();

        if (isLive) {
          // One crisp arrowhead right at the forward tip of each short curved streamlet
          const p0 = pxPts[pxPts.length - 2];
          const p1 = pxPts[pxPts.length - 1];
          const dx = p1[0] - p0[0];
          const dy = p1[1] - p0[1];
          if (Math.hypot(dx, dy) < 1e-3) continue;
          const ang = Math.atan2(dy, dx);
          ctx.beginPath();
          ctx.moveTo(p1[0] + 0.35 * headLen * Math.cos(ang), p1[1] + 0.35 * headLen * Math.sin(ang));
          ctx.lineTo(p1[0] - 0.75 * headLen * Math.cos(ang - 0.48), p1[1] - 0.75 * headLen * Math.sin(ang - 0.48));
          ctx.lineTo(p1[0] - 0.75 * headLen * Math.cos(ang + 0.48), p1[1] - 0.75 * headLen * Math.sin(ang + 0.48));
          ctx.closePath();
          ctx.fill();
        } else {
          // One midpoint arrowhead on each bounded streamline in Initial s*(x) mode
          const targetLen = 0.5 * totalPx;
          let idx = 1;
          while (idx < pxPts.length - 1 && cumLen[idx] < targetLen) idx++;
          const p0 = pxPts[idx - 1];
          const p1 = pxPts[idx];
          const dx = p1[0] - p0[0];
          const dy = p1[1] - p0[1];
          if (Math.hypot(dx, dy) < 1e-3) continue;
          const ang = Math.atan2(dy, dx);
          const ax = 0.5 * (p0[0] + p1[0]);
          const ay = 0.5 * (p0[1] + p1[1]);
          ctx.beginPath();
          ctx.moveTo(ax + 0.5 * headLen * Math.cos(ang), ay + 0.5 * headLen * Math.sin(ang));
          ctx.lineTo(ax - 0.5 * headLen * Math.cos(ang - 0.52), ay - 0.5 * headLen * Math.sin(ang - 0.52));
          ctx.lineTo(ax - 0.5 * headLen * Math.cos(ang + 0.52), ay - 0.5 * headLen * Math.sin(ang + 0.52));
          ctx.closePath();
          ctx.fill();
        }
      }

      ctx.restore();
    }

    function renderMainCanvas() {
      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, cssW, cssH);

      // Subtle soft cream tint when vector field is active
      ctx.fillStyle = vfMode !== "off" && mode !== "draw_ready" && mode !== "drawing" ? "#FDF9E7" : "#FAFBFD";
      ctx.fillRect(0, 0, cssW, cssH);

      ctx.strokeStyle = vfMode !== "off" && mode !== "draw_ready" && mode !== "drawing" ? "rgba(180, 165, 120, 0.22)" : "#E5EAF2";
      ctx.lineWidth = 1;
      const gridStep = 0.25;
      for (let gx = -0.75; gx <= 0.75 + 1e-6; gx += gridStep) {
        const [px] = worldToPx(gx, 0);
        ctx.beginPath();
        ctx.moveTo(px, 0);
        ctx.lineTo(px, cssH);
        ctx.stroke();
      }
      for (let gy = -0.5; gy <= 0.5 + 1e-6; gy += gridStep) {
        const [, py] = worldToPx(0, gy);
        ctx.beginPath();
        ctx.moveTo(0, py);
        ctx.lineTo(cssW, py);
        ctx.stroke();
      }

      // Drawing mode preview
      if (mode === "draw_ready" || mode === "drawing") {
        if (rawStroke.length > 1) {
          ctx.lineCap = "round";
          ctx.lineJoin = "round";
          ctx.strokeStyle = "#2563EB";
          ctx.lineWidth = 3.5;
          ctx.beginPath();
          const [sx, sy] = worldToPx(rawStroke[0].x, rawStroke[0].y);
          ctx.moveTo(sx, sy);
          for (let i = 1; i < rawStroke.length; i++) {
            const [px, py] = worldToPx(rawStroke[i].x, rawStroke[i].y);
            ctx.lineTo(px, py);
          }
          ctx.stroke();

          const last = rawStroke[rawStroke.length - 1];
          const [lx, ly] = worldToPx(last.x, last.y);
          ctx.fillStyle = "#2563EB";
          ctx.beginPath();
          ctx.arc(lx, ly, 6, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.fillStyle = "#64748B";
          ctx.font = "500 15px 'Noto Sans', sans-serif";
          ctx.textAlign = "center";
          ctx.fillText("Press and drag in one stroke — try pausing ~2 s mid-way, then release", cssW * 0.5, cssH * 0.5);
        }
        ctx.restore();
        return;
      }

      if (!field) {
        ctx.restore();
        return;
      }

      // Live phase-modulated guiding vector field gvf(x, y; s(t)) across the workspace
      renderVectorField();

      // Demonstrated trajectory colored by phase s
      const pts = field.points;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.lineWidth = 4.5;
      const stride = Math.max(1, Math.floor(pts.length / 450));
      for (let i = 0; i < pts.length - stride; i += stride) {
        const j = Math.min(i + stride, pts.length - 1);
        const [x1, y1] = worldToPx(pts[i][0], pts[i][1]);
        const [x2, y2] = worldToPx(pts[j][0], pts[j][1]);
        ctx.strokeStyle = phaseColor(i / (pts.length - 1));
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      }

      // Subtle directional chevrons along the trajectory
      const chevronCount = 6;
      for (let c = 1; c <= chevronCount; c++) {
        const idx = Math.floor((c / (chevronCount + 1)) * (pts.length - 2));
        const d = field._delta[idx];
        const norm = Math.hypot(d[0], d[1]);
        if (norm < 1e-4) continue;
        const [px, py] = worldToPx(pts[idx][0], pts[idx][1]);
        const [px2, py2] = worldToPx(pts[idx][0] + (d[0] / norm) * 0.04, pts[idx][1] + (d[1] / norm) * 0.04);
        const ang = Math.atan2(py2 - py, px2 - px);
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(ang);
        ctx.strokeStyle = "rgba(15, 23, 42, 0.55)";
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(-5, -4);
        ctx.lineTo(2, 0);
        ctx.lineTo(-5, 4);
        ctx.stroke();
        ctx.restore();
      }

      // Recorded pause markers on the path
      for (const pm of pauseMarkers) {
        const [mx, my] = worldToPx(pm.x, pm.y);
        ctx.save();
        ctx.strokeStyle = "#10B981";
        ctx.fillStyle = "rgba(16, 185, 129, 0.14)";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(mx, my, 15, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = "#047857";
        ctx.font = "600 11px 'Noto Sans', sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(`pause ${pm.duration.toFixed(1)}s`, mx, my - 20);
        ctx.restore();
      }

      // Start & Goal markers
      const [startX, startY] = worldToPx(pts[0][0], pts[0][1]);
      const [goalX, goalY] = worldToPx(pts[pts.length - 1][0], pts[pts.length - 1][1]);
      ctx.fillStyle = "#1E293B";
      ctx.font = "600 11px 'Noto Sans', sans-serif";
      ctx.textAlign = "left";
      ctx.beginPath();
      ctx.arc(startX, startY, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillText("Start", startX + 8, startY - 6);

      if (Math.hypot(goalX - startX, goalY - startY) > 16) {
        ctx.strokeStyle = "#1E293B";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(goalX - 4.5, goalY - 4.5);
        ctx.lineTo(goalX + 4.5, goalY + 4.5);
        ctx.moveTo(goalX + 4.5, goalY - 4.5);
        ctx.lineTo(goalX - 4.5, goalY + 4.5);
        ctx.stroke();
        ctx.fillText("Goal", goalX + 8, goalY + 14);
      }

      // Actual executed trail
      if (trail.length > 1) {
        ctx.save();
        ctx.strokeStyle = "rgba(37, 99, 235, 0.45)";
        ctx.setLineDash([4, 4]);
        ctx.lineWidth = 2;
        ctx.beginPath();
        const [tx0, ty0] = worldToPx(trail[0][0], trail[0][1]);
        ctx.moveTo(tx0, ty0);
        for (let i = 1; i < trail.length; i++) {
          const [tx, ty] = worldToPx(trail[i][0], trail[i][1]);
          ctx.lineTo(tx, ty);
        }
        ctx.stroke();
        ctx.restore();
      }

      // Reference point X_d(s) and tether to actual pose X(t)
      const ref = field.reference();
      const [rx, ry] = worldToPx(ref[0], ref[1]);
      const [cx, cy] = worldToPx(pos[0], pos[1]);
      const sepPx = Math.hypot(rx - cx, ry - cy);

      if (sepPx > 4) {
        ctx.save();
        ctx.strokeStyle = "rgba(220, 38, 38, 0.55)";
        ctx.setLineDash([4, 3]);
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(rx, ry);
        ctx.stroke();
        ctx.restore();
      }

      // Visualize reference tangent mvf at X_d(s) and local gvf at X(t)
      if (vfMode !== "off") {
        const mvf = field.mvf();
        const mSpeed = Math.hypot(mvf[0], mvf[1]);
        if (mSpeed * mSpeed >= field.projectionEps) {
          const mScale = Math.min(0.2, mSpeed * 0.18) / mSpeed;
          const [mx, my] = worldToPx(ref[0] + mvf[0] * mScale, ref[1] + mvf[1] * mScale);
          drawArrow(ctx, rx, ry, mx, my, "rgba(220, 38, 38, 0.85)", 7.5);
        }
      }
      if (vfMode !== "off" || (!dragging && mode === "playing")) {
        const gvf = field.gvf(pos);
        const speed = Math.hypot(gvf[0], gvf[1]);
        if (speed > 0.04) {
          const scale = Math.min(0.2, speed * 0.18) / speed;
          const [ax, ay] = worldToPx(pos[0] + gvf[0] * scale, pos[1] + gvf[1] * scale);
          drawArrow(ctx, cx, cy, ax, ay, "rgba(29, 78, 216, 0.92)", 8.5);
        }
      }

      // Reference ring X_d(s)
      ctx.save();
      ctx.fillStyle = "#FFFFFF";
      ctx.strokeStyle = "#DC2626";
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.arc(rx, ry, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();

      // Current pose handle X(t)
      const isPauseNow = field.isDemonstratedPause() && field.s < field.duration - 1e-9;
      const dotColor = dragging ? "#D97706" : isPauseNow ? "#059669" : "#2563EB";
      const haloColor = dragging ? "rgba(217, 119, 6, 0.22)" : isPauseNow ? "rgba(5, 150, 105, 0.22)" : "rgba(37, 99, 235, 0.18)";

      ctx.save();
      ctx.fillStyle = haloColor;
      ctx.beginPath();
      ctx.arc(cx, cy, dragging ? 20 : 16, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = dotColor;
      ctx.strokeStyle = "#FFFFFF";
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(cx, cy, 9.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();

      // Compact in-canvas legend pill so streamlines stay legible underneath
      ctx.save();
      const legendW = vfMode !== "off" && cssW >= 480 ? 485 : 315;
      ctx.fillStyle = "rgba(255, 255, 255, 0.86)";
      ctx.beginPath();
      if (typeof ctx.roundRect === "function") {
        ctx.roundRect(8, cssH - 28, Math.min(legendW, cssW - 16), 22, 6);
      } else {
        ctx.rect(8, cssH - 28, Math.min(legendW, cssW - 16), 22);
      }
      ctx.fill();

      ctx.font = "500 11.5px 'Noto Sans', sans-serif";
      ctx.textAlign = "left";
      const lx = 14;
      const ly = cssH - 13;
      ctx.fillStyle = "#2563EB";
      ctx.beginPath();
      ctx.arc(lx + 5, ly - 4, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#334155";
      ctx.fillText("Current pose X(t) (drag me)", lx + 15, ly);

      const lx2 = lx + 180;
      ctx.fillStyle = "#FFFFFF";
      ctx.strokeStyle = "#DC2626";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(lx2 + 5, ly - 4, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#334155";
      ctx.fillText("Reference X_d(s)", lx2 + 15, ly);

      if (vfMode !== "off" && cssW >= 480) {
        const lx3 = lx2 + 128;
        drawArrow(ctx, lx3, ly - 4, lx3 + 16, ly - 4, "rgba(55, 65, 81, 0.8)", 5.5);
        ctx.fillStyle = "#334155";
        ctx.fillText(vfMode === "live" ? "Streamlines gvf(x; s)" : "Streamlines gvf(x; s*(x))", lx3 + 22, ly);
      }
      ctx.restore();

      ctx.restore();
    }

    function renderPhaseChart() {
      chartCtx.save();
      chartCtx.scale(dpr, dpr);
      chartCtx.clearRect(0, 0, chartCssW, chartCssH);

      chartCtx.fillStyle = "#FFFFFF";
      chartCtx.fillRect(0, 0, chartCssW, chartCssH);

      const padL = 48;
      const padR = 16;
      const padT = 18;
      const padB = 26;
      const plotW = Math.max(10, chartCssW - padL - padR);
      const plotH = Math.max(10, chartCssH - padT - padB);

      const T = field ? Math.max(field.duration, 0.5) : 6.0;
      const maxT = Math.max(T * 1.25, elapsed + 0.5);

      // Axes & grid
      chartCtx.strokeStyle = "#E2E8F0";
      chartCtx.lineWidth = 1;
      for (let k = 0; k <= 2; k++) {
        const y = padT + (k / 2) * plotH;
        chartCtx.beginPath();
        chartCtx.moveTo(padL, y);
        chartCtx.lineTo(padL + plotW, y);
        chartCtx.stroke();
      }
      chartCtx.strokeStyle = "#CBD5E1";
      chartCtx.beginPath();
      chartCtx.moveTo(padL, padT);
      chartCtx.lineTo(padL, padT + plotH);
      chartCtx.lineTo(padL + plotW, padT + plotH);
      chartCtx.stroke();

      // Diagonal reference s = t (dashed)
      const diagEnd = Math.min(T, maxT);
      chartCtx.save();
      chartCtx.strokeStyle = "#94A3B8";
      chartCtx.setLineDash([4, 4]);
      chartCtx.lineWidth = 1.2;
      chartCtx.beginPath();
      chartCtx.moveTo(padL, padT + plotH);
      chartCtx.lineTo(padL + (diagEnd / maxT) * plotW, padT + plotH - (diagEnd / T) * plotH);
      chartCtx.stroke();
      chartCtx.restore();

      // Colored segments for phase s(t) history
      if (chartHistory.length > 1) {
        const colorMap = {
          replay: "#2563EB",
          recover: "#2563EB",
          demo_pause: "#059669",
          held: "#D97706",
          reverse: "#DC2626",
          done: "#64748B",
        };
        chartCtx.lineWidth = 2.4;
        for (let i = 1; i < chartHistory.length; i++) {
          const prev = chartHistory[i - 1];
          const curr = chartHistory[i];
          const x1 = padL + (prev.t / maxT) * plotW;
          const y1 = padT + plotH - (prev.s / T) * plotH;
          const x2 = padL + (curr.t / maxT) * plotW;
          const y2 = padT + plotH - (curr.s / T) * plotH;
          chartCtx.strokeStyle = colorMap[curr.state] || "#2563EB";
          chartCtx.beginPath();
          chartCtx.moveTo(x1, y1);
          chartCtx.lineTo(x2, y2);
          chartCtx.stroke();
        }
      }

      // Labels
      chartCtx.fillStyle = "#475569";
      chartCtx.font = "500 11px 'Noto Sans', sans-serif";
      chartCtx.textAlign = "right";
      chartCtx.fillText(`${T.toFixed(1)}s`, padL - 6, padT + 4);
      chartCtx.fillText("0", padL - 6, padT + plotH + 4);

      chartCtx.textAlign = "left";
      chartCtx.fillText("Phase s(t) vs. elapsed time t", padL + 4, 12);

      chartCtx.textAlign = "right";
      chartCtx.fillText(`t (0 → ${maxT.toFixed(1)} s)`, padL + plotW, chartCssH - 6);

      chartCtx.restore();
    }

    function render() {
      renderMainCanvas();
      renderPhaseChart();
    }

    function animationLoop(nowMs) {
      if (lastFrameMs === null) lastFrameMs = nowMs;
      const rawDt = Math.min(Math.max((nowMs - lastFrameMs) / 1000.0, 0.0), 0.05);
      lastFrameMs = nowMs;

      if (mode === "drawing" && rawStroke.length > 0) {
        const tSec = (nowMs - drawStartMs) / 1000.0;
        rawStroke.push({ t: tSec, x: drawLastWorld[0], y: drawLastWorld[1] });
        if (elTime) elTime.textContent = `${tSec.toFixed(2)} s`;
        if (elDuration) elDuration.textContent = `${tSec.toFixed(2)} s`;
        renderMainCanvas();
      } else if (mode === "playing" || dragging) {
        accumulator += rawDt;
        while (accumulator >= CONTROL_DT) {
          stepPhysics(CONTROL_DT);
          accumulator -= CONTROL_DT;
        }
        render();
      }

      window.requestAnimationFrame(animationLoop);
    }

    // Pointer interaction handlers (Mouse & Touch)
    canvas.addEventListener("pointerdown", (ev) => {
      ev.preventDefault();
      const w = pointerWorld(ev);

      if (mode === "draw_ready") {
        activePointerId = ev.pointerId;
        canvas.setPointerCapture(ev.pointerId);
        mode = "drawing";
        drawStartMs = performance.now();
        drawLastWorld = [w[0], w[1]];
        rawStroke = [{ t: 0.0, x: w[0], y: w[1] }];
        updateControls();
        updateReadout("Drawing… pause ~2 s mid-stroke to record a stop", "blue");
        setHint("Keep holding the button to record a pause, then continue and release.", false);
        render();
        return;
      }

      if (!field || mode === "drawing") return;

      // Check proximity to current dot (generous 38 px hit radius for desktop & touch)
      const [cx, cy] = worldToPx(pos[0], pos[1]);
      const [px, py] = worldToPx(w[0], w[1]);
      if (Math.hypot(px - cx, py - cy) <= 38) {
        dragging = true;
        activePointerId = ev.pointerId;
        canvas.setPointerCapture(ev.pointerId);
        dragTarget = [w[0], w[1]];
        if (mode === "idle" || mode === "paused") {
          mode = "playing";
        }
        updateControls();
        render();
      }
    });

    canvas.addEventListener("pointermove", (ev) => {
      if (activePointerId !== ev.pointerId) return;
      const w = pointerWorld(ev);

      if (mode === "drawing") {
        const tSec = (performance.now() - drawStartMs) / 1000.0;
        const dist = Math.hypot(w[0] - drawLastWorld[0], w[1] - drawLastWorld[1]);
        if (dist >= JITTER_DEADZONE) {
          drawLastWorld = [w[0], w[1]];
          rawStroke.push({ t: tSec, x: w[0], y: w[1] });
        }
        return;
      }

      if (dragging) {
        dragTarget = [w[0], w[1]];
      }
    });

    function finishPointer(ev) {
      if (activePointerId !== ev.pointerId) return;
      if (canvas.hasPointerCapture(ev.pointerId)) {
        canvas.releasePointerCapture(ev.pointerId);
      }
      activePointerId = null;

      if (mode === "drawing") {
        const tSec = (performance.now() - drawStartMs) / 1000.0;
        rawStroke.push({ t: tSec, x: drawLastWorld[0], y: drawLastWorld[1] });
        const res = resampleStroke(rawStroke, DEFAULT_DT);
        if (!res.ok) {
          rawStroke = [];
          mode = "draw_ready";
          updateControls();
          updateReadout("No motion detected — draw again", "amber");
          setHint("You clicked without moving. Press and drag across the canvas to record a trajectory.", true);
          render();
          return;
        }
        loadDemo(res.points, res.dt, "Custom");
        mode = "playing";
        updateControls();
        setHint("Replaying your drawing! Grab the blue dot anytime to hold, drag backward, or push off-path.", false);
        render();
        return;
      }

      if (dragging) {
        dragging = false;
        updateControls();
        render();
      }
    }

    canvas.addEventListener("pointerup", finishPointer);
    canvas.addEventListener("pointercancel", finishPointer);

    // Control button listeners
    if (btnPlay) {
      btnPlay.addEventListener("click", () => {
        if (!field) return;
        if (mode === "playing") {
          mode = "paused";
          updateControls();
          updateReadout("Paused", "neutral");
        } else {
          if (field.s >= field.duration - 1e-6) {
            resetPlayback(true);
            return;
          }
          mode = "playing";
          lastFrameMs = null;
          updateControls();
          updateReadout("Replaying", "blue");
        }
      });
    }

    if (btnReset) {
      btnReset.addEventListener("click", () => {
        if (!field) return;
        resetPlayback(false);
        setHint("Reset to start with the same trajectory. Press Play or grab the dot.", false);
      });
    }

    if (btnDraw) {
      btnDraw.addEventListener("click", () => {
        dragging = false;
        rawStroke = [];
        mode = "draw_ready";
        updateControls();
        updateReadout("Draw mode — press and drag one stroke", "blue");
        setHint("Draw a single stroke on the canvas. Try pausing for 2 s in the middle before continuing.", false);
        render();
      });
    }

    if (btnFigure8) {
      btnFigure8.addEventListener("click", () => {
        const fig8 = makeFigureEight(DEFAULT_DT, 6.0);
        loadDemo(fig8.points, fig8.dt, fig8.name);
        setHint("Loaded Figure-eight. Press Play, then grab the dot to hold, reverse, or push laterally.", false);
      });
    }

    for (const btn of vfModeButtons) {
      btn.addEventListener("click", () => {
        const m = btn.getAttribute("data-pmds-vf-mode");
        if (m === "live" || m === "closest" || m === "off") {
          vfMode = m;
          updateControls();
          render();
        }
      });
    }

    // Initialize with default Figure-eight
    const initial = makeFigureEight(DEFAULT_DT, 6.0);
    loadDemo(initial.points, initial.dt, initial.name);
    resizeCanvases();
    window.addEventListener("resize", resizeCanvases);
    window.requestAnimationFrame(animationLoop);

    return {
      getField: () => field,
      getPosition: () => [pos[0], pos[1]],
      getElapsed: () => elapsed,
      reset: () => resetPlayback(false),
    };
  }

  if (typeof document !== "undefined") {
    document.addEventListener("DOMContentLoaded", () => {
      document.querySelectorAll("[data-pmds-playground]").forEach((el) => mount(el));
    });
  }

  return {
    WORLD_W,
    WORLD_H,
    DEFAULT_DT,
    DEFAULT_K,
    DEFAULT_EPS,
    CONTROL_DT,
    PlanarPMDS,
    makeFigureEight,
    resampleStroke,
    mount,
  };
});
