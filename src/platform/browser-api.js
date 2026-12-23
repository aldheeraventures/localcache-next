const api = globalThis.browser ?? globalThis.chrome;

if (!api?.runtime || !api?.storage || !api?.tabs || !api?.permissions) {
  throw new Error('LocalCache could not find the required WebExtensions runtime, storage, tabs and permissions APIs.');
}

// Scripting and declarative network blocking are separate capabilities. Some
// targets expose DNR while limiting scripting, and the UI must still load.
export const hasScriptingApi = typeof api.scripting?.getRegisteredContentScripts === 'function'
  && typeof api.scripting?.registerContentScripts === 'function'
  && typeof api.scripting?.unregisterContentScripts === 'function';

// Network protection is an optional capability, not a boot requirement. Browsers
// without the documented DNR surface must still load the UI and report it as unavailable.

export const browserApi = api;

export function isExtensionContextValid() {
  return Boolean(api.runtime?.id);
}

export async function sendMessage(message) {
  return api.runtime.sendMessage(message);
}

export async function getActiveTab() {
  const tabs = await api.tabs.query({ active: true, lastFocusedWindow: true });
  return tabs[0] ?? null;
}
