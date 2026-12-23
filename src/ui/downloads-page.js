import { initializeDownloadManager } from './downloads-manager.js';

const api = globalThis.browser ?? globalThis.chrome;
const manager = initializeDownloadManager(document.getElementById('downloads-manager'), api);
window.addEventListener('pagehide', () => manager.dispose(), { once: true });
