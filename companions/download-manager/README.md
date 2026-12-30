# LocalCache Downloads Manager

A separately installable Chrome Manifest V3 companion for managing download activity already handled by Chrome. It is intentionally separate from LocalCache Ad Blocker so the ad blocker does not acquire download-related permissions or unrelated UI.

## Included

- Recent browser download history (up to 100 records).
- Local filename/hostname search and status filters.
- Active, completed and interrupted counts with progress refresh while the manager tab is visible.
- Pause, resume and cancel controls when Chrome reports the action is available.
- Show a completed file in its folder.
- Remove one or all completed entries from Chrome's download history, with confirmation for bulk clearing.
- Browser-reported danger warnings and interruption codes.
- Responsive light/dark interface with keyboard-accessible controls and live status messaging.

## Deliberate boundaries

This companion does not intercept clicks, start or retry downloads, make arbitrary network requests, use the user's cookies to fetch files, implement segmented transfers, scan files, open files itself, delete downloaded files, access website contents, or upload download activity. It uses Chrome's native Downloads API and leaves browser safety decisions to Chrome.

The UI shows only a sanitized file basename and source hostname. It does not display or persist raw download URLs, referrers, query tokens, headers or absolute local file paths. Incognito items returned by the API are excluded from the UI.

## Permission

The only requested permission is `downloads`. Chrome requires it to search and manage browser download records; it triggers a browser permission warning. No host permissions, `tabs`, `storage`, `downloads.open`, `webRequest`, debugger or scripting permissions are requested. The action only creates a tab for this extension's own packaged manager page.

## Build and test

Requires Node.js 20+ and no third-party npm dependencies.

```sh
npm test
npm run build
npm run verify
```

The build creates `dist/LocalCache-Downloads-Chrome/`, an unpacked Chrome extension directory. Load that folder at `chrome://extensions` with Developer mode enabled. The build validates that the permission list contains only `downloads` and that all packaged files exist.

## Status

Implementation and automated package/model tests are prepared on the broader LocalCache integration branch. Real Chrome runtime acceptance, final store icon/listing assets, and any Chrome Web Store submission/review are separate release gates and are not claimed by a successful local build.
