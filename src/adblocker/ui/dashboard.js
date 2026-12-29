const $ = (id) => document.getElementById(id);
let settings = null;
let currentDomain = null;
let metadata = null;

const viewNames = {
  overview: 'Overview',
  filters: 'Filter lists',
  allowlist: 'Allowlist',
  about: 'About & credits'
};

function supportedDomain(value) {
  if (typeof value !== 'string' || value.length > 253 || /[\/?#:@\s]/.test(value.trim())) return null;
  try {
    const host = new URL('https://' + value.trim()).hostname.toLowerCase();
    if (host !== value.trim().toLowerCase() || !host.includes('.') || /^\d+(?:\.\d+){3}$/.test(host)) return null;
    if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.onion')) return null;
    const labels = host.split('.');
    if (labels.some((label) => !label || label.length > 63 || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label))) return null;
    return host;
  } catch {
    return null;
  }
}

function isAllowed(domain) {
  return Boolean(domain && settings?.allowlist?.some((item) => domain === item || domain.endsWith('.' + item)));
}

async function send(type, fields = {}) {
  const response = await chrome.runtime.sendMessage({ type, ...fields });
  if (!response?.ok) throw new Error(response?.error || 'The change could not be saved.');
  settings = response.settings || settings;
  render();
  return response;
}

function showFeedback(id, message) {
  $(id).textContent = message;
}

function setView(name) {
  document.querySelectorAll('.nav-item[data-view]').forEach((item) => item.classList.toggle('is-active', item.dataset.view === name));
  document.querySelectorAll('.view').forEach((view) => view.classList.toggle('is-visible', view.id === 'view-' + name));
  $('page-title').textContent = viewNames[name] || 'Overview';
}

function renderAllowlist() {
  const list = $('allowlist-items');
  list.replaceChildren();
  $('allowlist-count').textContent = String(settings.allowlist.length);
  $('allowlist-empty').hidden = settings.allowlist.length > 0;
  for (const domain of settings.allowlist) {
    const row = document.createElement('div');
    row.className = 'allowlist-row';
    const name = document.createElement('span');
    name.textContent = domain;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'button button-small button-secondary';
    remove.textContent = 'Remove';
    remove.setAttribute('aria-label', 'Remove ' + domain + ' from allowlist');
    remove.addEventListener('click', async () => {
      remove.disabled = true;
      try {
        await send('SET_SITE_ALLOWED', { domain, allowed: false });
        showFeedback('allowlist-feedback', 'Protection resumed on ' + domain + '.');
      } catch (error) {
        remove.disabled = false;
        showFeedback('allowlist-feedback', error.message);
      }
    });
    row.append(name, remove);
    list.append(row);
  }
}

function render() {
  if (!settings) return;
  $('overview-toggle').checked = settings.enabled;
  $('header-status').textContent = settings.enabled ? 'PROTECTION ACTIVE' : 'PROTECTION PAUSED';
  $('header-status').classList.toggle('is-paused', !settings.enabled);
  $('overview-title').textContent = settings.enabled ? 'Your browser is protected' : 'Protection is paused';
  $('overview-description').textContent = settings.enabled
    ? 'Packaged ad and tracker filters are active on supported websites.'
    : 'Network blocking and cosmetic filtering are paused.';
  $('easylist-toggle').checked = settings.lists.easylist;
  $('easyprivacy-toggle').checked = settings.lists.easyprivacy;
  const allowed = isAllowed(currentDomain);
  $('current-domain').textContent = currentDomain || 'No website detected';
  $('current-site-status').textContent = !currentDomain ? 'UNAVAILABLE' : allowed ? 'ALLOWED' : settings.enabled ? 'PROTECTED' : 'PAUSED';
  $('current-site-toggle').textContent = allowed ? 'Resume protection here' : 'Allow this website';
  $('current-site-toggle').disabled = !currentDomain;
  $('current-site-description').textContent = !currentDomain
    ? 'Open the dashboard from the extension toolbar on a regular website.'
    : allowed
      ? 'This website is excluded from ad and tracker filtering.'
      : 'The selected filter lists apply to this website.';
  $('allow-current-site').disabled = !currentDomain || allowed;
  $('allow-current-site').textContent = currentDomain ? 'Allow ' + currentDomain : 'Allow the current website';
  renderAllowlist();
}

function renderMetadata() {
  if (!metadata) return;
  const ads = Number(metadata.network?.easylist?.compiledRules || 0);
  const trackers = Number(metadata.network?.easyprivacy?.compiledRules || 0);
  const cosmetics = Number(metadata.cosmetics?.enforcedRules || 0);
  $('stat-ads').textContent = ads.toLocaleString();
  $('stat-trackers').textContent = trackers.toLocaleString();
  $('stat-cosmetics').textContent = cosmetics.toLocaleString();
  $('easylist-detail-count').textContent = ads.toLocaleString() + ' network rules';
  $('easyprivacy-detail-count').textContent = trackers.toLocaleString() + ' network rules';
}

async function addDomain(domain) {
  const normalized = supportedDomain(domain);
  if (!normalized) throw new Error('Enter a valid public website domain, such as example.com.');
  if (settings.allowlist.includes(normalized)) throw new Error(normalized + ' is already allowlisted.');
  await send('SET_SITE_ALLOWED', { domain: normalized, allowed: true });
  return normalized;
}

document.querySelectorAll('.nav-item[data-view]').forEach((item) => {
  item.addEventListener('click', () => setView(item.dataset.view));
});

$('overview-toggle').addEventListener('change', async (event) => {
  const input = event.currentTarget;
  input.disabled = true;
  try {
    await send('SET_GLOBAL_ENABLED', { enabled: input.checked });
  } catch (error) {
    input.checked = !input.checked;
    showFeedback('filter-feedback', error.message);
  } finally {
    input.disabled = false;
  }
});

$('easylist-toggle').addEventListener('change', async (event) => {
  const input = event.currentTarget;
  input.disabled = true;
  try {
    await send('SET_LIST_ENABLED', { list: 'easylist', enabled: input.checked });
    showFeedback('filter-feedback', input.checked ? 'EasyList enabled.' : 'EasyList disabled.');
  } catch (error) {
    input.checked = !input.checked;
    showFeedback('filter-feedback', error.message);
  } finally {
    input.disabled = false;
  }
});

$('easyprivacy-toggle').addEventListener('change', async (event) => {
  const input = event.currentTarget;
  input.disabled = true;
  try {
    await send('SET_LIST_ENABLED', { list: 'easyprivacy', enabled: input.checked });
    showFeedback('filter-feedback', input.checked ? 'EasyPrivacy enabled.' : 'EasyPrivacy disabled.');
  } catch (error) {
    input.checked = !input.checked;
    showFeedback('filter-feedback', error.message);
  } finally {
    input.disabled = false;
  }
});

$('current-site-toggle').addEventListener('click', async () => {
  if (!currentDomain) return;
  const allowed = isAllowed(currentDomain);
  try {
    await send('SET_SITE_ALLOWED', { domain: currentDomain, allowed: !allowed });
    showFeedback('allowlist-feedback', allowed ? 'Protection resumed on ' + currentDomain + '.' : currentDomain + ' is now allowlisted.');
  } catch (error) {
    showFeedback('allowlist-feedback', error.message);
  }
});

$('allow-current-site').addEventListener('click', async () => {
  try {
    await addDomain(currentDomain);
    showFeedback('allowlist-feedback', currentDomain + ' is now allowlisted.');
  } catch (error) {
    showFeedback('allowlist-feedback', error.message);
  }
});

$('add-domain').addEventListener('click', async () => {
  const button = $('add-domain');
  button.disabled = true;
  try {
    const domain = await addDomain($('domain-input').value);
    $('domain-input').value = '';
    showFeedback('allowlist-feedback', domain + ' added to the allowlist.');
  } catch (error) {
    showFeedback('allowlist-feedback', error.message);
  } finally {
    button.disabled = false;
  }
});

$('domain-input').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') $('add-domain').click();
});

async function initialize() {
  const response = await chrome.runtime.sendMessage({ type: 'GET_STATE' });
  if (!response?.ok) throw new Error(response?.error || 'Could not load protection settings.');
  settings = response.settings;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.url) {
    try {
      const url = new URL(tab.url);
      if (url.protocol === 'http:' || url.protocol === 'https:') currentDomain = url.hostname.toLowerCase();
    } catch { /* Browser-internal tabs are not allowlist targets. */ }
  }
  const metadataResponse = await fetch(chrome.runtime.getURL('filters/metadata.json'));
  metadata = await metadataResponse.json();
  render();
  renderMetadata();
}

initialize().catch((error) => {
  $('header-status').textContent = 'ERROR';
  $('overview-title').textContent = 'Unable to load dashboard';
  $('overview-description').textContent = error.message;
});
