const SETTINGS_KEY = 'localcache.adblock.settings.v2';
const $ = (id) => document.getElementById(id);
let settings = null;
let currentDomain = null;

function isWebUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

function isAllowed(domain) {
  return Boolean(domain && settings?.allowlist?.some((item) => domain === item || domain.endsWith('.' + item)));
}

async function message(type, fields = {}) {
  const response = await chrome.runtime.sendMessage({ type, ...fields });
  if (!response?.ok) throw new Error(response?.error || 'The change could not be saved.');
  settings = response.settings || settings;
  return response;
}

function render() {
  if (!settings) return;
  $('global-toggle').checked = settings.enabled;
  $('protection-title').textContent = settings.enabled ? 'Protection is on' : 'Protection is paused';
  $('protection-description').textContent = settings.enabled
    ? 'Your selected filter lists are protecting supported websites.'
    : 'Network and cosmetic ad blocking are paused.';
  $('status-pill').textContent = settings.enabled ? 'ACTIVE' : 'PAUSED';
  $('status-pill').classList.toggle('is-paused', !settings.enabled);
  const allowed = isAllowed(currentDomain);
  $('current-domain').textContent = currentDomain || 'No website detected';
  $('site-status').textContent = !currentDomain ? 'UNAVAILABLE' : allowed ? 'ALLOWED' : settings.enabled ? 'PROTECTED' : 'PAUSED';
  $('site-toggle').disabled = !currentDomain;
  $('site-toggle').textContent = allowed ? 'Resume protection here' : 'Allow this website';
  $('site-description').textContent = !currentDomain
    ? 'Open a regular website to manage its protection.'
    : allowed
      ? 'This website is excluded from network and cosmetic filtering.'
      : 'Ad and tracker rules apply to this website.';
}

async function loadMetadata() {
  try {
    const response = await fetch(chrome.runtime.getURL('filters/metadata.json'));
    const metadata = await response.json();
    $('easylist-count').textContent = Number(metadata.network?.easylist?.compiledRules || 0).toLocaleString();
    $('easyprivacy-count').textContent = Number(metadata.network?.easyprivacy?.compiledRules || 0).toLocaleString();
  } catch {
    $('easylist-count').textContent = 'Available';
    $('easyprivacy-count').textContent = 'Available';
  }
}

async function initialize() {
  const state = await chrome.runtime.sendMessage({ type: 'GET_STATE' });
  if (!state?.ok) throw new Error(state?.error || 'Could not load protection settings.');
  settings = state.settings;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab && isWebUrl(tab.url)) currentDomain = new URL(tab.url).hostname.toLowerCase();
  render();
  await loadMetadata();
}

$('global-toggle').addEventListener('change', async (event) => {
  const checkbox = event.currentTarget;
  checkbox.disabled = true;
  try {
    await message('SET_GLOBAL_ENABLED', { enabled: checkbox.checked });
    $('feedback').textContent = checkbox.checked ? 'Protection enabled.' : 'Protection paused.';
    render();
  } catch (error) {
    checkbox.checked = !checkbox.checked;
    $('feedback').textContent = error.message;
  } finally {
    checkbox.disabled = false;
  }
});

$('site-toggle').addEventListener('click', async () => {
  if (!currentDomain) return;
  const allowed = isAllowed(currentDomain);
  $('site-toggle').disabled = true;
  try {
    await message('SET_SITE_ALLOWED', { domain: currentDomain, allowed: !allowed });
    $('feedback').textContent = allowed ? 'Protection resumed on this website.' : 'This website is now allowlisted.';
    render();
  } catch (error) {
    $('feedback').textContent = error.message;
  } finally {
    $('site-toggle').disabled = false;
  }
});

$('open-dashboard').addEventListener('click', (event) => {
  event.preventDefault();
  chrome.runtime.openOptionsPage();
  window.close();
});

initialize().catch((error) => {
  $('status-pill').textContent = 'ERROR';
  $('protection-title').textContent = 'Could not load settings';
  $('protection-description').textContent = error.message;
});
