'use strict';

const MAX_PCT = 500;
const WHEEL_STEP = 5;
const DEFAULT_STATE = { volume: 1, level: false, voice: false };

function setupBlock(block, initialTab, initialState, onRender = () => {}) {
  const slider = block.querySelector('.slider');
  const output = block.querySelector('.value');
  const presets = [...block.querySelectorAll('.presets button')];
  const toggles = [...block.querySelectorAll('input[data-setting]')];
  const title = block.querySelector('.title');
  const favicon = block.querySelector('.favicon');
  const mute = block.querySelector('.mute');
  const note = block.querySelector('.media-note');
  const error = block.querySelector('.control-error');
  const unavailableNote = block.querySelector('#unavailable');
  const ports = new Map();

  let tab;
  let state = { ...initialState };
  let reachable = null;
  let compatibility = false;
  let mutePending = false;
  let max = MAX_PCT;
  let probing = 0;

  favicon.addEventListener('load', () => favicon.classList.add('loaded'));
  favicon.addEventListener('error', () => favicon.removeAttribute('src'));

  function showError(message) {
    error.textContent = message;
    error.hidden = !message;
  }

  function render() {
    const snapshots = [...ports.values()].filter(Boolean);
    const playing = snapshots.flatMap((s) => s.playing);
    const support = new Set(playing.length ? playing : snapshots.flatMap((s) => s.idle));
    const full = support.has('full');
    const blocked = support.has('blocked');
    const limited = compatibility || (!full && (support.has('limited') || blocked));
    const unavailable = reachable === false;
    const muted = tab.mutedInfo?.muted === true;
    max = limited ? 100 : MAX_PCT;

    const pct = muted ? 0 : Math.min(max, Math.round(state.volume * 100));
    slider.max = max;
    slider.value = pct;
    slider.disabled = unavailable || muted;
    output.textContent = `${pct}%`;
    block.classList.toggle('boost', pct > 100);
    block.classList.toggle('limited', limited);
    block.classList.toggle('disabled', unavailable);

    for (const button of presets) {
      const value = Number(button.dataset.value);
      button.disabled = slider.disabled || value > max;
      button.classList.toggle('active', value === pct);
    }
    for (const toggle of toggles) {
      toggle.disabled = unavailable || limited;
      toggle.checked = !limited && state[toggle.dataset.setting] === true;
    }

    let message = '';
    if (unavailable && !unavailableNote) {
      message = 'Регулировка громкости недоступна на этой странице.';
    } else if (blocked) {
      message = 'Если звук пропал после смены источника, включите режим совместимости для сайта.';
    } else if (compatibility) {
      message = 'Режим совместимости · до 100%, без эффектов';
    } else if (limited) {
      message = 'Плеер поддерживает громкость до 100%. Эффекты недоступны.';
    } else if (full && support.has('limited')) {
      message = 'Часть плееров поддерживает громкость до 100% и работает без эффектов.';
    } else if (full && block.id === 'current') {
      message = 'Усиление и эффекты доступны.';
    }
    if (note.textContent !== message) note.textContent = message;
    note.hidden = !message;

    mute.disabled = mutePending;
    mute.textContent = muted ? '🔇' : '🔊';
    mute.title = muted ? 'Включить звук' : 'Выключить звук';
    mute.setAttribute('aria-pressed', String(muted));
    if (unavailableNote) unavailableNote.hidden = !unavailable;
    onRender(unavailable);
  }

  function setTab(next) {
    const navigated = tab?.url !== next.url;
    if (tab?.favIconUrl !== next.favIconUrl) {
      favicon.classList.remove('loaded');
      if (next.favIconUrl) favicon.src = next.favIconUrl;
      else favicon.removeAttribute('src');
    }
    tab = next;
    title.textContent = tab.title || tab.url || 'Без названия';
    title.title = title.textContent;
    slider.setAttribute('aria-label', `Громкость — ${title.textContent}`);
    mute.setAttribute('aria-label', `Выключить звук — ${title.textContent}`);
    render();
    return navigated;
  }

  function setSettings(patch) {
    const previous = state;
    const updated = { ...state, ...patch };
    state = updated;
    showError('');
    render();
    browser.runtime.sendMessage({ type: 'set-state', tabId: tab.id, ...patch }).catch(() => {
      for (const key of Object.keys(patch)) {
        if (state[key] === updated[key]) state[key] = previous[key];
      }
      showError('Не удалось изменить настройки вкладки.');
      render();
    });
  }

  function setVolume(pct) {
    if (slider.disabled) return;
    pct = Math.max(0, Math.min(max, Math.round(pct)));
    if (pct === Math.round(state.volume * 100)) return;
    setSettings({ volume: pct / 100 });
  }

  slider.addEventListener('input', () => setVolume(Number(slider.value)));
  slider.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (e.deltaY) setVolume(Number(slider.value) + (e.deltaY < 0 ? WHEEL_STEP : -WHEEL_STEP));
  }, { passive: false });
  for (const button of presets) {
    button.addEventListener('click', () => setVolume(Number(button.dataset.value)));
  }
  for (const toggle of toggles) {
    toggle.addEventListener('change', () => setSettings({ [toggle.dataset.setting]: toggle.checked }));
  }

  mute.addEventListener('click', async () => {
    mutePending = true;
    showError('');
    render();
    try {
      setTab(await browser.tabs.update(tab.id, { muted: !tab.mutedInfo?.muted }));
    } catch {
      showError('Не удалось переключить звук вкладки.');
    } finally {
      mutePending = false;
      render();
    }
  });

  setTab(initialTab);

  return {
    block,
    setTab,
    showError,
    setCompatibility(enabled) {
      compatibility = enabled;
      render();
    },
    setState(next) {
      state = { ...next };
      render();
    },
    watchMedia(name) {
      browser.tabs.sendMessage(tab.id, { type: 'watch-media', name }).catch(() => {});
    },
    async probe() {
      const request = ++probing;
      const available = await browser.tabs.sendMessage(tab.id, { type: 'ping' }, { frameId: 0 })
        .then(Boolean, () => false);
      if (request !== probing) return false;
      reachable = available || ports.size > 0;
      render();
      return reachable;
    },
    addPort(port) {
      ports.set(port, null);
      port.onMessage.addListener((snapshot) => {
        if (!ports.has(port)) return;
        ports.set(port, snapshot);
        reachable = true;
        render();
      });
      port.onDisconnect.addListener(() => {
        ports.delete(port);
        render();
      });
    },
    disconnect() {
      for (const port of ports.keys()) port.disconnect();
      ports.clear();
    },
  };
}

function setupSiteControls() {
  const details = document.getElementById('settings');
  const summary = document.getElementById('settings-active');
  const remember = document.getElementById('remember-site');
  const compatibility = document.getElementById('compatibility');
  const siteRow = document.getElementById('site-row');
  const compatibilityRow = document.getElementById('compatibility-row');
  const labels = { level: 'Выравнивание', voice: 'Голос' };

  let info;
  let unavailable = false;
  let switching = false;
  let request = 0;
  let controller;

  function render(isUnavailable = unavailable) {
    unavailable = isUnavailable;
    remember.disabled = unavailable;
    compatibility.disabled = unavailable || switching;

    const active = [...details.querySelectorAll('input[data-setting]:checked:not(:disabled)')]
      .map((input) => labels[input.dataset.setting]);
    if (info?.host && remember.checked) active.push('Запомнено');
    if (info?.host && compatibility.checked) active.push('Совместимость');
    summary.textContent = active.join(' · ');
  }

  async function refresh(tabId) {
    const version = ++request;
    const next = await browser.runtime.sendMessage({ type: 'get-site', tabId }).catch(() => null);
    if (version !== request) return;
    info = next;
    siteRow.hidden = !info?.host;
    compatibilityRow.hidden = !info?.host;
    document.getElementById('site-name').textContent = info?.host || '';
    remember.checked = info?.remembered === true;
    compatibility.checked = info?.compatibility === true;
    controller.setCompatibility(compatibility.checked);
  }

  details.addEventListener('change', () => render());

  return {
    render,
    refresh,
    bind(tabId, current) {
      controller = current;
      remember.addEventListener('change', async () => {
        const previous = info;
        try {
          const saved = await browser.runtime.sendMessage({
            type: 'remember-site', tabId, remember: remember.checked,
          });
          if (info === previous && saved.host === previous.host) info.remembered = saved.remembered;
        } catch {
          if (info === previous) remember.checked = info.remembered;
          controller.showError('Не удалось изменить запоминание сайта.');
          render();
        }
      });
      compatibility.addEventListener('change', async () => {
        const previous = info;
        const enabled = compatibility.checked;
        switching = true;
        controller.showError('');
        render();
        try {
          await browser.runtime.sendMessage({
            type: 'set-compatibility', tabId, host: previous.host, enabled,
          });
          if (info === previous) {
            info.compatibility = enabled;
            controller.setCompatibility(enabled);
          }
        } catch {
          await refresh(tabId);
          controller.showError('Не удалось применить режим совместимости. Обновите вкладку и проверьте настройки.');
        } finally {
          switching = false;
          render();
        }
      });
    },
  };
}

async function init() {
  const [active] = await browser.tabs.query({ active: true, currentWindow: true });
  if (!active) return;

  const name = `volume-control-media:${crypto.randomUUID()}`;
  const list = document.getElementById('others');
  const section = document.getElementById('others-section');
  const template = document.getElementById('row-template');
  const site = setupSiteControls();
  const controllers = new Map();
  const currentId = active.id;
  const needsProbe = new Set();
  let refreshing = false;
  let refreshNeeded = false;
  let initial = true;

  function watch(controller) {
    controller.watchMedia(name);
    return controller.probe();
  }

  browser.runtime.onConnect.addListener((port) => {
    if (port.name !== name) return;
    const controller = controllers.get(port.sender?.tab?.id);
    if (controller) controller.addPort(port);
    else port.disconnect();
  });
  browser.runtime.onMessage.addListener((msg, sender) => {
    if (msg?.type === 'media-ready') {
      const controller = controllers.get(sender.tab?.id);
      if (controller) watch(controller);
    }
  });

  async function renderTabs() {
    const [tabs, states] = await Promise.all([
      browser.tabs.query({}),
      browser.runtime.sendMessage({ type: 'get-states' }),
    ]);
    const saved = states ?? {};
    const visible = tabs.filter((tab) =>
      tab.id === currentId || tab.audible || tab.mutedInfo?.muted || saved[tab.id],
    );
    const visibleIds = new Set(visible.map((tab) => tab.id));
    for (const [id, controller] of controllers) {
      if (visibleIds.has(id)) continue;
      controller.disconnect();
      if (id !== currentId) controller.block.remove();
      controllers.delete(id);
    }

    const probes = new Set(needsProbe);
    needsProbe.clear();
    const others = visible.filter((tab) => tab.id !== currentId)
      .sort((a, b) => a.windowId - b.windowId || a.index - b.index);
    const activeTab = visible.find((tab) => tab.id === currentId);
    if (activeTab) {
      const existing = controllers.get(currentId);
      const controller = existing ?? setupBlock(
        document.getElementById('current'), activeTab, saved[currentId] ?? DEFAULT_STATE, site.render,
      );
      const navigated = existing?.setTab(activeTab);
      controllers.set(currentId, controller);

      if (!existing) site.bind(currentId, controller);
      if (navigated || probes.has(currentId) || !existing) {
        if (existing) controller.setState(saved[currentId] ?? DEFAULT_STATE);
        site.refresh(currentId);
        watch(controller).then((reachable) => {
          if (initial && reachable) controller.block.querySelector('.slider').focus();
          initial = false;
        });
      }
    }

    for (const [index, tab] of others.entries()) {
      let controller = controllers.get(tab.id);
      if (controller) {
        const navigated = controller.setTab(tab);
        if (navigated || probes.has(tab.id)) {
          controller.setState(saved[tab.id] ?? DEFAULT_STATE);
          watch(controller);
        }
      } else {
        const row = template.content.firstElementChild.cloneNode(true);
        controller = setupBlock(row, tab, saved[tab.id] ?? DEFAULT_STATE);
        row.querySelector('.tab-info').addEventListener('click', async () => {
          try {
            const activated = await browser.tabs.update(tab.id, { active: true });
            await browser.windows.update(activated.windowId, { focused: true });
            window.close();
          } catch {
            refresh();
          }
        });
        controllers.set(tab.id, controller);
        watch(controller);
      }
      if (list.children[index] !== controller.block) {
        list.insertBefore(controller.block, list.children[index] ?? null);
      }
    }
    section.hidden = others.length === 0;
  }

  async function refresh() {
    refreshNeeded = true;
    if (refreshing) return;
    refreshing = true;
    try {
      while (refreshNeeded) {
        refreshNeeded = false;
        await renderTabs();
      }
    } catch (e) {
      console.error('Не удалось обновить список вкладок', e);
    } finally {
      refreshing = false;
    }
  }

  browser.tabs.onUpdated.addListener((tabId, change) => {
    if (change.url !== undefined || change.status === 'complete') needsProbe.add(tabId);
    refresh();
  }, { properties: ['audible', 'mutedInfo', 'title', 'favIconUrl', 'url', 'status'] });
  browser.tabs.onRemoved.addListener(refresh);
  browser.tabs.onMoved.addListener(refresh);
  browser.tabs.onAttached.addListener(refresh);
  await refresh();
}

init().catch((e) => console.error(e));
