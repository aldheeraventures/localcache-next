'use strict';

// Deliberately opens the manager in a tab. No tabs permission is requested:
// the extension only creates a tab for its own packaged page.
chrome.action.onClicked.addListener(() => {
  chrome.tabs.create({ url: chrome.runtime.getURL('manager.html') });
});
