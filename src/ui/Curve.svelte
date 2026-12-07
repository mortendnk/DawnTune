<script lang="ts">
  /**
   * Frequency response: measurement (grey), target (dashed), result (accent), EQ curve (thin).
   * Bands draggable as points (freq/gain), mouse wheel or two-finger pinch = Q.
   */
  import { app } from '../app/state.svelte';
  import { t } from '../i18n/index.svelte';
  import { FreqGrid, logFreqs, responseDb, addBandDb } from '../core/dsp';
  import type { Band } from '../core/types';
  import { resample } from '../io/import';

  let width = $state(800);
  let height = $state(380);
  const PAD = { l: 36, r: 12, t: 12, b: 26 };
  const F_MIN = 20, F_MAX = 20000, DB = 15;
  const N = 240;
  const freqs = logFreqs(N);
  const grid = new FreqGrid(freqs);

  const iw = $derived(Math.max(10, width - PAD.l - PAD.r));
  const ih = $derived(Math.max(10, height - PAD.t - PAD.b));
  const x = (f: number) => PAD.l + (Math.log(f / F_MIN) / Math.log(F_MAX / F_MIN)) * iw;
  const y = (db: number) => PAD.t + ((DB - db) / (2 * DB)) * ih;
  const fOfX = (px: number) => F_MIN * Math.pow(F_MAX / F_MIN, (px - PAD.l) / iw);
  const dbOfY = (py: number) => DB - ((py - PAD.t) / ih) * 2 * DB;

  const eq = $derived(responseDb(app.current.bands, grid));

  /** Measurement/target on the display grid; the target is aligned to the measurement mean over 100 Hz–10 kHz. */
  const curves = $derived.by(() => {
    const c = app.current;
    if (!c.measurement || !app.grid.length) return null;
    const m = resample(app.grid, c.measurement, Array.from(freqs));
    let t: number[] | null = null;
    if (c.target) {
      const tt = Array.from(c.target);
      if (c.opts.bassBoost) {
        const bb = new Float64Array(app.grid.length);
        addBandDb({ type: 'LS', freq: 105, gain: c.opts.bassBoost, q: 0.7 }, new FreqGrid(Float64Array.from(app.grid)), bb);
        bb.forEach((v, i) => (tt[i] = (tt[i] as number) + v));
      }
      if (c.opts.tilt) app.grid.forEach((f, i) => (tt[i] = (tt[i] as number) + (c.opts.tilt as number) * Math.log2(f / 1000)));
      t = resample(app.grid, tt, Array.from(freqs));
      let s = 0, k = 0;
      freqs.forEach((f, i) => { if (f >= 100 && f <= 10000) { s += (m[i] as number) - (t![i] as number); k++; } });
      const off = s / k;
      t = t.map((v) => v + off);
    }
    const res = m.map((v, i) => v + (eq[i] as number));
    return { m, t, res };
  });

  function path(vals: ArrayLike<number>): string {
    let d = '';
    for (let i = 0; i < N; i++) {
      const yy = Math.max(-200, Math.min(height + 200, y(vals[i] as number)));
      d += `${i ? 'L' : 'M'}${x(freqs[i] as number).toFixed(1)},${yy.toFixed(1)}`;
    }
    return d;
  }
  const zeroY = $derived(y(0));
  const eqArea = $derived(`${path(eq)}L${x(F_MAX).toFixed(1)},${zeroY}L${x(F_MIN).toFixed(1)},${zeroY}Z`);
  const selectedArea = $derived.by(() => {
    const b = app.current.bands[app.selected];
    if (!b) return '';
    const one = new Float64Array(N);
    addBandDb(b, grid, one);
    return `${path(one)}L${x(F_MAX).toFixed(1)},${zeroY}L${x(F_MIN).toFixed(1)},${zeroY}Z`;
  });

  const handleY = (b: Band) => y(b.type === 'LP' || b.type === 'HP' ? 0 : b.gain);

  const FGRID = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];
  const fLabel = (f: number) => (f >= 1000 ? `${f / 1000}k` : `${f}`);

  // ---- Interaktion ----------------------------------------------------------------------------------------------
  let svg: SVGSVGElement | undefined = $state();
  let drag: { i: number; id: number; moved: boolean } | null = null;
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- pure gesture bookkeeping, not reactive
  const pointers = new Map<number, { x: number; y: number }>();
  let pinch: { d0: number; q0: number } | null = null;

  function local(e: PointerEvent | WheelEvent): { px: number; py: number } {
    const r = svg!.getBoundingClientRect();
    return { px: e.clientX - r.left, py: e.clientY - r.top };
  }

  function onHandleDown(e: PointerEvent, i: number) {
    e.stopPropagation();
    e.preventDefault();
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    // Second finger: pinch applies to the already selected band, not the one under the second finger
    if (pointers.size === 2) { startPinch(); return; }
    app.selected = i;
    drag = { i, id: e.pointerId, moved: false };
    svg?.setPointerCapture(e.pointerId);
  }
  function onBgDown(e: PointerEvent) {
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) startPinch();
  }
  function startPinch() {
    const [a, b] = [...pointers.values()] as [{ x: number; y: number }, { x: number; y: number }];
    const band = app.current.bands[app.selected];
    if (!band) return;
    if (drag?.moved) app.commit();
    drag = null;
    app.beginEdit();
    pinch = { d0: Math.hypot(a.x - b.x, a.y - b.y), q0: band.q };
  }
  function onMove(e: PointerEvent) {
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch && pointers.size === 2) {
      const [a, b] = [...pointers.values()] as [{ x: number; y: number }, { x: number; y: number }];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      app.setBand(app.selected, { q: pinch.q0 * (pinch.d0 / Math.max(10, d)) }, false);
      return;
    }
    if (!drag || e.pointerId !== drag.id) return;
    const { px, py } = local(e);
    const b = app.current.bands[drag.i];
    if (!drag.moved) { drag.moved = true; app.beginEdit(); } // undo point only on real movement
    if (!b) return;
    const patch: Partial<Band> = { freq: fOfX(px) };
    if (b.type !== 'LP' && b.type !== 'HP') patch.gain = dbOfY(py);
    app.setBand(drag.i, patch, false);
  }
  function onUp(e: PointerEvent) {
    pointers.delete(e.pointerId);
    if (pinch && pointers.size < 2) { pinch = null; app.commit(); }
    if (drag && e.pointerId === drag.id) {
      if (drag.moved) app.commit();
      drag = null;
    }
  }

  let wheelTimer: ReturnType<typeof setTimeout> | null = null;
  const WHEEL_RADIUS = 40;
  /** Mouse wheel = Q, but only near a band point (otherwise scroll normally). The band stays selected during a wheel gesture. */
  function onWheel(e: WheelEvent) {
    let i = wheelTimer ? app.selected : -1;
    if (i < 0) {
      const { px, py } = local(e);
      let best = WHEEL_RADIUS;
      app.current.bands.forEach((b, k) => {
        const d = Math.hypot(x(b.freq) - px, Math.max(PAD.t, Math.min(PAD.t + ih, handleY(b))) - py);
        if (d < best) { best = d; i = k; }
      });
    }
    const b = app.current.bands[i];
    if (!b) return;
    e.preventDefault();
    app.selected = i;
    if (!wheelTimer) app.beginEdit();
    else clearTimeout(wheelTimer);
    const factor = Math.exp(-e.deltaY * (e.shiftKey ? 0.004 : 0.0015));
    app.setBand(i, { q: b.q * factor }, false);
    wheelTimer = setTimeout(() => { wheelTimer = null; app.commit(); }, 350);
  }
  // register non-passive so preventDefault stops page scrolling
  $effect(() => {
    const el = svg;
    if (!el) return;
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  });
</script>

<div class="wrap" bind:clientWidth={width} bind:clientHeight={height}>
  <svg
    bind:this={svg}
    {width}
    {height}
    role="application"
    aria-label={t('curve.aria')}
    onpointerdown={onBgDown}
    onpointermove={onMove}
    onpointerup={onUp}
    onpointercancel={onUp}
  >
    <!-- Raster -->
    {#each FGRID as f (f)}
      <line class="grid" x1={x(f)} x2={x(f)} y1={PAD.t} y2={PAD.t + ih} />
      <text class="axis" x={x(f)} y={height - 8} text-anchor="middle">{fLabel(f)}</text>
    {/each}
    {#each [-15, -10, -5, 0, 5, 10, 15] as d (d)}
      <line class="grid" class:zero={d === 0} x1={PAD.l} x2={PAD.l + iw} y1={y(d)} y2={y(d)} />
      <text class="axis" x={PAD.l - 8} y={y(d) + 4} text-anchor="end">{d > 0 ? `+${d}` : d}</text>
    {/each}

    <clipPath id="plot"><rect x={PAD.l} y={PAD.t} width={iw} height={ih} /></clipPath>
    <g clip-path="url(#plot)">
      {#if curves}
        <path class="meas" d={path(curves.m)} />
        {#if curves.t}<path class="target" d={path(curves.t)} />{/if}
        <path class="eq thin" d={path(eq)} />
        <path class="result" d={path(curves.res)} />
      {:else}
        <path class="eqarea" d={eqArea} />
        <path class="result" d={path(eq)} />
      {/if}
      <path class="sel" d={selectedArea} />
    </g>

    {#each app.current.bands as b, i (i)}
      {@const hx = x(b.freq)}
      {@const hy = Math.max(PAD.t, Math.min(PAD.t + ih, handleY(b)))}
      <g
        class="handle"
        class:active={i === app.selected}
        transform="translate({hx},{hy})"
        role="slider"
        aria-label={t('curve.band', { n: i + 1 })}
        aria-valuenow={b.freq}
        tabindex="-1"
        onpointerdown={(e) => onHandleDown(e, i)}
      >
        <circle r="13" class="hit" />
        <circle r={i === app.selected ? 9 : 7.5} class="dot" />
        <text y="3.6" text-anchor="middle">{i + 1}</text>
      </g>
    {/each}
  </svg>
  {#if curves}
    <div class="legend">
      <span><i class="l meas"></i>{t('curve.measurement')}</span>
      {#if curves.t}<span><i class="l target"></i>{t('curve.target')}</span>{/if}
      <span><i class="l result"></i>{t('curve.result')}</span>
      <span><i class="l eq"></i>{t('curve.eq')}</span>
    </div>
  {/if}
</div>

<style>
  .wrap { position: relative; width: 100%; height: 100%; min-height: 260px; touch-action: none; user-select: none; }
  svg { display: block; position: absolute; inset: 0; }
  .grid { stroke: var(--line); stroke-width: 1; }
  .grid.zero { stroke: var(--faint); }
  .axis { fill: var(--faint); font-size: 11px; }
  path { fill: none; stroke-linejoin: round; transition: d 0.28s cubic-bezier(0.2, 0.7, 0.2, 1); }
  .meas { stroke: var(--meas); stroke-width: 1.5; opacity: 0.8; }
  .target { stroke: var(--target); stroke-width: 1.4; stroke-dasharray: 5 4; opacity: 0.8; }
  .result { stroke: var(--accent); stroke-width: 2.6; }
  .eq.thin { stroke: var(--accent); stroke-width: 1; opacity: 0.55; }
  .eqarea { fill: var(--accent); opacity: 0.08; stroke: none; }
  .sel { fill: var(--accent); opacity: 0.12; stroke: var(--accent); stroke-width: 0.8; stroke-opacity: 0.5; }
  .handle { cursor: grab; }
  .handle:active { cursor: grabbing; }
  .hit { fill: transparent; }
  .dot { fill: var(--surface); stroke: var(--accent); stroke-width: 2; transition: r 0.15s; }
  .handle.active .dot { fill: var(--accent); }
  .handle text { font-size: 9.5px; font-weight: 600; fill: var(--fg); pointer-events: none; }
  .handle.active text { fill: var(--accent-ink); }
  .legend { position: absolute; right: 16px; top: 14px; display: flex; gap: 12px; font-size: 11.5px; color: var(--muted); pointer-events: none; }
  .legend span { display: inline-flex; align-items: center; gap: 5px; }
  .l { display: inline-block; width: 16px; height: 0; border-top: 2px solid; }
  .l.meas { border-color: var(--meas); }
  .l.target { border-color: var(--target); border-top-style: dashed; }
  .l.result { border-color: var(--accent); border-top-width: 3px; }
  .l.eq { border-color: var(--accent); border-top-width: 1px; opacity: 0.6; }
</style>
