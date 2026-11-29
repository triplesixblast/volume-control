'use strict';

const MAX_PCT = 500;
const WHEEL_STEP = 5;
const DEFAULT_STATE = { volume: 1, level: false, voice: false };

function createSender(tabId) {
  let pending = null;
  let busy = false;
  return async (patch) => {
    pending = { ...pending, ...patch };
    if (busy) return;
    busy = true;
    while (pending) {
      const changes = pending;
      pending = null;
      try {
        await browser.runtime.sendMessage({ type: 'set-state', tabId, ...changes });
      } catch (e) {
        console.error('Не удалось изменить настройки вкладки', e);
      }
    }
    busy = false;
  };
}

function setFavicon(img, url) {
  if (!url) return;
  img.addEventListener('load', () => img.classList.add('loaded'));
  img.addEventListener('error', () => img.removeAttribute('src'));
  img.src = url;
}

function setupBlock(block, tab, state) {
  const slider = block.querySelector('.slider');
  const output = block.querySelector('.value');
  const presets = block.querySelectorAll('.presets button');
  const send = createSender(tab.id);

  const title = block.querySelector('.title');
  title.textContent = tab.title || tab.url || 'Без названия';
  title.title = title.textContent;
  setFavicon(block.querySelector('.favicon'), tab.favIconUrl);

  const renderVolume = (pct) => {
    slider.value = pct;
    output.textContent = `${pct}%`;
    block.classList.toggle('boost', pct > 100);
    for (const button of presets) {
      button.classList.toggle('active', Number(button.dataset.value) === pct);
    }
  };

  const setVolume = (pct) => {
    pct = Math.max(0, Math.min(MAX_PCT, Math.round(pct)));
    renderVolume(pct);
    send({ volume: pct / 100 });
  };

  slider.addEventListener('input', () => setVolume(Number(slider.value)));
  slider.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      setVolume(Number(slider.value) + (e.deltaY < 0 ? WHEEL_STEP : -WHEEL_STEP));
    },
    { passive: false },
  );
  for (const button of presets) {
    button.addEventListener('click', () => setVolume(Number(button.dataset.value)));
  }

  for (const toggle of block.querySelectorAll('input[data-setting]')) {
    const setting = toggle.dataset.setting;
    toggle.checked = state[setting] === true;
    toggle.addEventListener('change', () => send({ [setting]: toggle.checked }));
  }

  renderVolume(Math.round(state.volume * 100));
}

async function setupSiteMemory(tab) {
  const info = await browser.runtime.sendMessage({ type: 'get-site', tabId: tab.id });
  if (!info?.host) return;

  const checkbox = document.getElementById('remember-site');
  document.getElementById('site-name').textContent = info.host;
  checkbox.checked = info.remembered;
  checkbox.addEventListener('change', () => {
    browser.runtime
      .sendMessage({ type: 'remember-site', tabId: tab.id, remember: checkbox.checked })
      .catch((e) => console.error('Не удалось запомнить сайт', e));
  });
  document.getElementById('site-row').hidden = false;
}

function setupSettingsSummary() {
  const details = document.getElementById('settings');
  const output = document.getElementById('settings-active');
  const siteRow = document.getElementById('site-row');
  const remember = document.getElementById('remember-site');
  const labels = { level: 'Выравнивание', voice: 'Голос' };

  const update = () => {
    const active = [...details.querySelectorAll('input[data-setting]:checked')].map(
      (input) => labels[input.dataset.setting],
    );
    if (!siteRow.hidden && remember.checked) active.push('Запомнено');
    output.textContent = active.join(' · ');
  };

  details.addEventListener('change', update);
  update();
}

async function renderOthers(current, states) {
  const audible = await browser.tabs.query({ audible: true });
  const ids = new Set(audible.map((t) => t.id));
  for (const id of Object.keys(states)) ids.add(Number(id));
  ids.delete(current.id);
  if (ids.size === 0) return;

  const tabs = (await Promise.all([...ids].map((id) => browser.tabs.get(id).catch(() => null))))
    .filter(Boolean)
    .sort((a, b) => a.windowId - b.windowId || a.index - b.index);
  if (tabs.length === 0) return;

  const list = document.getElementById('others');
  const template = document.getElementById('row-template');
  for (const tab of tabs) {
    const row = template.content.firstElementChild.cloneNode(true);
    setupBlock(row, tab, states[tab.id] ?? DEFAULT_STATE);
    row.querySelector('.tab-info').addEventListener('click', async () => {
      await browser.tabs.update(tab.id, { active: true });
      await browser.windows.update(tab.windowId, { focused: true });
      window.close();
    });
    list.append(row);
  }
  document.getElementById('others-section').hidden = false;
}

async function init() {
  const [current] = await browser.tabs.query({ active: true, currentWindow: true });
  const states = (await browser.runtime.sendMessage({ type: 'get-states' })) ?? {};

  const block = document.getElementById('current');
  setupBlock(block, current, states[current.id] ?? DEFAULT_STATE);
  await setupSiteMemory(current);
  setupSettingsSummary();

  const reachable = await browser.tabs
    .sendMessage(current.id, { type: 'ping' }, { frameId: 0 })
    .then(Boolean, () => false);

  if (reachable) {
    block.querySelector('.slider').focus();
  } else {
    block.classList.add('disabled');
    for (const el of block.querySelectorAll('input, button')) el.disabled = true;
    document.getElementById('unavailable').hidden = false;
  }

  await renderOthers(current, states);
}

init().catch((e) => console.error(e));
