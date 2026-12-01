'use strict';

const MAX_VOLUME = 5;
const SETTINGS = ['volume', 'level', 'voice'];

const tabKey = (tabId) => `tab:${tabId}`;
const siteKey = (host) => `site:${host}`;
const compatibilityKey = (host) => `compatibility:${host}`;
const clamp = (v) => (Number.isFinite(v) ? Math.min(MAX_VOLUME, Math.max(0, v)) : 1);

const normalize = (s) => ({
  volume: clamp(s?.volume),
  level: s?.level === true,
  voice: s?.voice === true,
  site: typeof s?.site === 'string' ? s.site : null,
});
const settingsOf = ({ volume, level, voice }) => ({ volume, level, voice });
const isDefault = (s) => s.volume === 1 && !s.level && !s.voice && !s.site;
const sameState = (a, b) => SETTINGS.every((k) => a[k] === b[k]) && a.site === b.site;

function siteOf(url) {
  try {
    const { protocol, hostname } = new URL(url);
    if (protocol !== 'http:' && protocol !== 'https:') return null;
    return hostname.replace(/^www\./, '') || null;
  } catch {
    return null;
  }
}

let queue = Promise.resolve();
function serial(task) {
  const run = queue.then(task);
  queue = run.catch(() => {});
  return run;
}

async function readTab(tabId) {
  const key = tabKey(tabId);
  const data = await browser.storage.session.get(key);
  return normalize(data[key]);
}

async function writeTab(tabId, state) {
  if (isDefault(state)) await browser.storage.session.remove(tabKey(tabId));
  else await browser.storage.session.set({ [tabKey(tabId)]: state });
}

async function readAllTabs() {
  const data = await browser.storage.session.get(null);
  const result = {};
  for (const [key, value] of Object.entries(data)) {
    if (key.startsWith('tab:')) result[key.slice(4)] = normalize(value);
  }
  return result;
}

async function readSite(host) {
  if (!host) return null;
  const key = siteKey(host);
  const data = await browser.storage.local.get(key);
  return data[key] ? normalize(data[key]) : null;
}

async function readCompatibility(host) {
  if (!host) return false;
  const key = compatibilityKey(host);
  const data = await browser.storage.local.get(key);
  return data[key] === true;
}

async function siteOfTab(tabId) {
  const tab = await browser.tabs.get(tabId).catch(() => null);
  return tab ? siteOf(tab.url) : null;
}

async function applyToTab(tabId, state) {
  await writeTab(tabId, state);
  updateBadge(tabId, state);
  await browser.tabs.sendMessage(tabId, { type: 'set-state', ...settingsOf(state) }).catch(() => {});
}

function updateBadge(tabId, { volume, level, voice }) {
  const pct = Math.round(volume * 100);
  const text = pct !== 100 ? String(pct) : level || voice ? '≈' : '';
  const ignore = () => {};
  browser.action.setBadgeText({ tabId, text }).catch(ignore);
  browser.action.setBadgeTextColor({ tabId, color: '#ffffff' }).catch(ignore);
  browser.action
    .setBadgeBackgroundColor({ tabId, color: pct > 100 ? '#d9480f' : '#5b5bd6' })
    .catch(ignore);
}

const updateTab = (tabId, patch) =>
  serial(async () => {
    const tab = await browser.tabs.get(tabId);
    const state = normalize({ ...(await readTab(tabId)), ...patch });
    const host = siteOf(tab.url);
    if (host && (await readSite(host))) {
      state.site = host;
      await browser.storage.local.set({ [siteKey(host)]: settingsOf(state) });
    }
    await applyToTab(tabId, state);
    return state;
  });

const onPageLoad = (tabId, url) =>
  serial(async () => {
    const current = await readTab(tabId);
    const host = siteOf(url);
    const remembered = await readSite(host);

    let next;
    if (remembered) {
      next = normalize({ ...remembered, site: host });
    } else if (current.site && current.site !== host) {
      next = normalize(null);
    } else {
      next = { ...current, site: null };
    }

    if (sameState(next, current)) updateBadge(tabId, next);
    else await applyToTab(tabId, next);
    return next;
  });

const rememberSite = (tabId, remember) =>
  serial(async () => {
    const host = await siteOfTab(tabId);
    if (!host) return { host: null, remembered: false };
    const state = await readTab(tabId);
    if (remember) {
      await browser.storage.local.set({ [siteKey(host)]: settingsOf(state) });
      state.site = host;
    } else {
      await browser.storage.local.remove(siteKey(host));
      state.site = null;
    }
    await writeTab(tabId, state);
    return { host, remembered: remember };
  });

const siteInfo = (tabId) =>
  serial(async () => {
    const host = await siteOfTab(tabId);
    const [remembered, compatibility] = await Promise.all([readSite(host), readCompatibility(host)]);
    return { host, remembered: Boolean(remembered), compatibility };
  });

const setCompatibility = (tabId, expectedHost, enabled) =>
  serial(async () => {
    const host = await siteOfTab(tabId);
    if (!host || host !== expectedHost) throw new Error('Вкладка перешла на другой сайт');

    const key = compatibilityKey(host);
    if (enabled) await browser.storage.local.set({ [key]: true });
    else await browser.storage.local.remove(key);
  });

async function pageState(tabId, sender) {
  const topFrame = sender.frameId === 0;
  const host = siteOf(topFrame ? sender.url : sender.tab.url);
  const state = await (topFrame ? onPageLoad(tabId, sender.url) : serial(() => readTab(tabId)));
  return { ...settingsOf(state), compatibility: await readCompatibility(host) };
}

browser.runtime.onMessage.addListener((msg, sender) => {
  switch (msg?.type) {
    case 'get-state': {
      const tabId = sender.tab?.id;
      if (tabId === undefined) return Promise.resolve(settingsOf(normalize(null)));
      return pageState(tabId, sender);
    }
    case 'get-states':
      return serial(readAllTabs);
    case 'set-state': {
      const patch = {};
      for (const key of SETTINGS) if (key in msg) patch[key] = msg[key];
      return updateTab(msg.tabId, patch);
    }
    case 'get-site':
      return siteInfo(msg.tabId);
    case 'remember-site':
      return rememberSite(msg.tabId, msg.remember === true);
    case 'set-compatibility':
      return setCompatibility(msg.tabId, msg.host, msg.enabled === true).then(() =>
        browser.tabs.reload(msg.tabId),
      );
  }
});

browser.tabs.onUpdated.addListener(
  async (tabId, changeInfo) => {
    if (!changeInfo.status) return;
    const state = await readTab(tabId);
    if (!isDefault(state)) updateBadge(tabId, state);
  },
  { properties: ['status'] },
);

browser.tabs.onRemoved.addListener((tabId) => {
  serial(() => browser.storage.session.remove(tabKey(tabId))).catch(() => {});
});
