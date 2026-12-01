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
  let compatibility = false;
  let initialized = false;
  let pendingState;

  let ctx = null;
  let input = null;
  let voiceFilters = [];
  let voiceTrim = null;
  let plainGain = null;
  let leveledGain = null;

  const tracked = new Set();
  const state = new WeakMap();
  const supportPorts = new Map();
  let supportQueued = false;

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

  function canUseWebAudio(el, resource) {
    if (compatibility) return false;
    if (el.srcObject || el.crossOrigin) return true;
    try {
      const url = new URL(resource, document.baseURI);
      return url.protocol === 'data:' || url.origin === location.origin;
    } catch {
      return false;
    }
  }

  function applyFallback(el, st) {
    if (st.base === null) st.base = el.volume;
    const target = st.base * Math.min(1, volume);
    st.lastSet = target;
    if (Math.abs(el.volume - target) > EPS) el.volume = target;
  }

  function onPageVolumeChange(el, st) {
    scheduleSupport();
    if (st.base === null) return;
    if (st.lastSet !== null && Math.abs(el.volume - st.lastSet) < EPS) return;
    st.base = el.volume;
    applyFallback(el, st);
  }

  function supportFor(el, st) {
    if (el.readyState < HTMLMediaElement.HAVE_METADATA) return '';
    const resource = el.srcObject || el.currentSrc;
    if (!resource) return '';
    if (canUseWebAudio(el, resource) && st.failedResource !== resource) return 'full';
    // A media element already connected to Web Audio cannot return to direct playback.
    return st.source ? 'blocked' : 'limited';
  }

  function apply(el, st) {
    if (!initialized) return;
    const support = supportFor(el, st);
    if (!support) return;

    if (support === 'full' && !st.source && !untouched()) {
      try {
        const graphInput = ensureGraph();
        st.source = ctx.createMediaElementSource(el);
        st.source.connect(graphInput);
        st.connected = true;
        if (st.base !== null) {
          const base = st.base;
          st.base = null;
          st.lastSet = null;
          if (Math.abs(el.volume - base) > EPS) el.volume = base;
        }
      } catch {
        st.failedResource = el.srcObject || el.currentSrc;
      }
    }
    if (st.source) {
      if (!st.connected) {
        st.source.connect(input);
        st.connected = true;
      }
      resumeAudio();
    } else if (st.base !== null || (!untouched() && (support === 'limited' || st.failedResource))) {
      applyFallback(el, st);
    }
  }

  function prepare(el) {
    const existing = state.get(el);
    if (existing) return existing;

    const st = { source: null, connected: false, failedResource: null, base: null, lastSet: null };
    state.set(el, st);
    for (const type of ['play', 'playing', 'loadedmetadata', 'emptied', 'pause', 'ended']) {
      el.addEventListener(type, () => {
        if (type === 'emptied') st.failedResource = null;
        if ((type === 'pause' || type === 'ended') && !el.isConnected) forget(el);
        else track(el);
      });
    }
    el.addEventListener('volumechange', () => onPageVolumeChange(el, st));
    return st;
  }

  function track(el) {
    tracked.add(el);
    apply(el, prepare(el));
    scheduleSupport();
  }

  function forget(el) {
    tracked.delete(el);
    const st = state.get(el);
    if (st?.source && st.connected) {
      st.source.disconnect();
      st.connected = false;
    }
    scheduleSupport();
  }

  function supportSnapshot() {
    const playing = new Set();
    const idle = new Set();
    for (const el of tracked) {
      if (!el.isConnected && (el.paused || el.ended)) continue;
      const support = supportFor(el, state.get(el));
      if (!support) continue;
      const active = !el.paused && !el.ended && !el.muted;
      (active ? playing : idle).add(support);
    }
    return { playing: [...playing], idle: [...idle] };
  }

  function publishSupport(port, snapshot) {
    try {
      port.postMessage(snapshot);
    } catch {
      supportPorts.delete(port.name);
    }
  }

  function scheduleSupport() {
    if (supportQueued || !supportPorts.size) return;
    supportQueued = true;
    queueMicrotask(() => {
      supportQueued = false;
      if (!supportPorts.size) return;
      const snapshot = supportSnapshot();
      for (const port of supportPorts.values()) publishSupport(port, snapshot);
    });
  }

  function watchSupport(name) {
    if (!initialized || supportPorts.has(name)) return;
    const port = browser.runtime.connect({ name });
    supportPorts.set(name, port);
    port.onDisconnect.addListener(() => supportPorts.delete(name));
    for (const el of document.querySelectorAll('audio, video')) track(el);
    publishSupport(port, supportSnapshot());
  }

  function announceFrame() {
    if (initialized) browser.runtime.sendMessage({ type: 'media-ready' }).catch(() => {});
  }

  function applyAll() {
    updateGraph();
    for (const el of document.querySelectorAll('audio, video')) {
      prepare(el);
      tracked.add(el);
    }
    for (const el of tracked) {
      if (!el.isConnected && el.paused) {
        forget(el);
        continue;
      }
      apply(el, state.get(el));
    }
    scheduleSupport();
  }

  function setState(next) {
    volume = clamp(next.volume);
    level = next.level === true;
    voice = next.voice === true;
    applyAll();
  }

  const onMediaEvent = (e) => {
    if (e.target instanceof HTMLMediaElement && !state.has(e.target)) track(e.target);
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

  window.addEventListener('pagehide', () => {
    for (const port of supportPorts.values()) port.disconnect();
    supportPorts.clear();
  });
  window.addEventListener('pageshow', announceFrame);

  browser.runtime.onMessage.addListener((msg) => {
    if (msg?.type === 'set-state') {
      if (initialized) setState(msg);
      else pendingState = msg;
    } else if (msg?.type === 'ping') {
      return Promise.resolve(true);
    } else if (msg?.type === 'watch-media' && typeof msg.name === 'string') {
      watchSupport(msg.name);
    }
  });

  browser.runtime.sendMessage({ type: 'get-state' })
    .catch(() => null)
    .then((s) => {
      compatibility = s?.compatibility === true;
      initialized = true;
      const initial = pendingState ?? s;
      pendingState = null;
      if (initial && (initial.volume !== 1 || initial.level || initial.voice)) setState(initial);
      announceFrame();
    });
})();
