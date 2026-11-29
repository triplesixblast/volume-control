'use strict';

(() => {
  const MAX_VOLUME = 5;
  const EPS = 1e-4;
  const FADE = 0.015;

  const VOICE_FILTERS = [
    { type: 'highpass', Q: -3, on: { frequency: 90 }, off: { frequency: 10 } },
    { type: 'highpass', Q: -3, on: { frequency: 90 }, off: { frequency: 10 } },
    { type: 'peaking', frequency: 300, Q: 1, on: { gain: -3 }, off: { gain: 0 } },
    { type: 'peaking', frequency: 3000, Q: 0.9, on: { gain: 5 }, off: { gain: 0 } },
    { type: 'lowpass', Q: -3, on: { frequency: 9000 }, off: { frequency: 20000 } },
  ];
  const VOICE_TRIM = 0.8;

  const LEVELER = { threshold: -30, knee: 10, ratio: 5, attack: 0.005, release: 0.25 };
  const LIMITER = { threshold: -1, knee: 0, ratio: 20, attack: 0.001, release: 0.1 };

  let volume = 1;
  let level = false;
  let voice = false;

  let ctx = null;
  let input = null;
  let voiceFilters = [];
  let voiceTrim = null;
  let plainGain = null;
  let leveledGain = null;

  const tracked = new Set();
  const state = new WeakMap();

  const clamp = (v) => (Number.isFinite(v) ? Math.min(MAX_VOLUME, Math.max(0, v)) : 1);
  const untouched = () => volume === 1 && !level && !voice;

  function makeCompressor(settings) {
    const node = ctx.createDynamicsCompressor();
    for (const [name, value] of Object.entries(settings)) node[name].value = value;
    return node;
  }

  function setParams(node, params, smooth) {
    for (const [name, value] of Object.entries(params)) {
      const v = name === 'frequency' ? Math.min(value, ctx.sampleRate * 0.45) : value;
      if (smooth) node[name].setTargetAtTime(v, ctx.currentTime, FADE);
      else node[name].value = v;
    }
  }

  function ensureGraph() {
    if (ctx) return input;
    ctx = new AudioContext();
    input = ctx.createGain();

    voiceFilters = VOICE_FILTERS.map((spec) => {
      const filter = ctx.createBiquadFilter();
      filter.type = spec.type;
      filter.Q.value = spec.Q;
      if (spec.frequency) filter.frequency.value = spec.frequency;
      return filter;
    });
    let tail = input;
    for (const filter of voiceFilters) tail = tail.connect(filter);
    voiceTrim = ctx.createGain();
    tail.connect(voiceTrim);

    plainGain = ctx.createGain();
    voiceTrim.connect(plainGain).connect(ctx.destination);

    leveledGain = ctx.createGain();
    voiceTrim
      .connect(makeCompressor(LEVELER))
      .connect(leveledGain)
      .connect(makeCompressor(LIMITER))
      .connect(ctx.destination);

    updateGraph(false);
    return input;
  }

  function updateGraph(smooth = true) {
    if (!ctx) return;
    VOICE_FILTERS.forEach((spec, i) => {
      setParams(voiceFilters[i], voice ? spec.on : spec.off, smooth);
    });
    setParams(voiceTrim, { gain: voice ? VOICE_TRIM : 1 }, smooth);
    setParams(plainGain, { gain: level ? 0 : volume }, smooth);
    setParams(leveledGain, { gain: level ? volume : 0 }, smooth);
  }

  function resumeAudio() {
    if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {});
  }

  function canUseWebAudio(el) {
    if (el.srcObject) return true;
    const src = el.currentSrc || el.src;
    if (!src) return undefined;
    if (el.crossOrigin) return true;
    try {
      const url = new URL(src, document.baseURI);
      return url.protocol === 'data:' || url.origin === location.origin;
    } catch {
      return false;
    }
  }

  function attach(el) {
    const webAudio = canUseWebAudio(el);
    if (webAudio === undefined) return null;

    if (webAudio) {
      try {
        const graphInput = ensureGraph();
        const source = ctx.createMediaElementSource(el);
        source.connect(graphInput);
        el.addEventListener('ended', () => {
          if (!el.isConnected) forget(el);
        });
        return { source, connected: true };
      } catch {}
    }

    const st = { source: null, base: el.volume, lastSet: null };
    el.addEventListener('volumechange', () => onPageVolumeChange(el, st));
    return st;
  }

  function applyFallback(el, st) {
    const target = Math.min(1, st.base * volume);
    st.lastSet = target;
    if (Math.abs(el.volume - target) > EPS) el.volume = target;
  }

  function onPageVolumeChange(el, st) {
    if (st.lastSet !== null && Math.abs(el.volume - st.lastSet) < EPS) return;
    st.base = el.volume;
    applyFallback(el, st);
  }

  function apply(el) {
    let st = state.get(el);
    if (!st) {
      if (untouched()) return;
      st = attach(el);
      if (!st) return;
      state.set(el, st);
    }

    if (st.source) {
      if (!st.connected) {
        st.source.connect(input);
        st.connected = true;
      }
      resumeAudio();
    } else {
      applyFallback(el, st);
    }
  }

  function track(el) {
    tracked.add(el);
    apply(el);
  }

  function forget(el) {
    tracked.delete(el);
    const st = state.get(el);
    if (st?.source && st.connected) {
      st.source.disconnect();
      st.connected = false;
    }
  }

  function scan() {
    for (const el of document.querySelectorAll('audio, video')) tracked.add(el);
  }

  function applyAll() {
    updateGraph();
    for (const el of tracked) {
      if (!el.isConnected && el.paused) {
        forget(el);
        continue;
      }
      apply(el);
    }
  }

  function setState(next) {
    volume = clamp(next.volume);
    level = next.level === true;
    voice = next.voice === true;
    scan();
    applyAll();
  }

  const onMediaEvent = (e) => {
    if (e.target instanceof HTMLMediaElement) track(e.target);
  };
  for (const type of ['play', 'playing', 'loadedmetadata']) {
    window.addEventListener(type, onMediaEvent, true);
  }

  window.addEventListener('volumecontrol:play', (e) => {
    if (e.detail instanceof HTMLMediaElement) track(e.detail);
  });

  for (const type of ['pointerdown', 'keydown']) {
    window.addEventListener(type, resumeAudio, { capture: true, passive: true });
  }

  browser.runtime.onMessage.addListener((msg) => {
    if (msg?.type === 'set-state') {
      setState(msg);
    } else if (msg?.type === 'ping') {
      return Promise.resolve(true);
    }
  });

  browser.runtime.sendMessage({ type: 'get-state' }).then(
    (s) => {
      if (s && (s.volume !== volume || s.level !== level || s.voice !== voice)) setState(s);
    },
    () => {},
  );
})();
