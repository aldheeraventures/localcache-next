# Changelog

## 1.0.1 — Permission-driven activation
- Replaced separate feature-enable prompts and switches with one combined first-run optional-permission request per browser package.
- Implemented capabilities now activate automatically when their complete permission and API requirements are met; partial grants and permission revocation are reconciled independently.
- Packaged ad/tracker and cryptominer protection categories default to active; legacy category-off values are normalized during migration.
- Popup protection now uses Off or Enforce; the Observe mode and old Observe profiles are migrated to Enforce.
- Local learning and eligible-site enrollment start by default when the required site/navigation permissions are available.
- Download manager and exact-click interception capabilities are derived from the complete permission/API set; download adoption remains exact-click, GET-only and fail-closed.
- Removed additional permission prompts from the toolbar popup, filter-source operations and automatic-update scheduling; missing grants route users back to Settings.
- Updated migration and regression tests for old profiles and encrypted backups.
- Verification: 371 automated tests passed; static checks and 10 browser-target packages plus source archive built and ZIP-validated. No real-browser runtime certification is implied.
- Performance/caching, Website Health/repair and other explicitly unavailable modules remain outside this release scope.

## 1.0.0 — Browser Acceptance Release
- Consolidated the implemented LocalCache Next features under one release identity for direct browser acceptance testing.
- Corrected stale v0.17.0 dashboard, popup and download-page version/status labels.
- Updated Overview and feature status copy to identify available features and explicitly unavailable roadmap modules.
- Added an authoritative feature matrix and a browser-by-browser acceptance test plan.
- Added a structured issue log template; runtime findings are to be recorded before a separately authorized repair phase.
- Rebuilt browser-specific target packages and source archive; no browser-runtime certification is implied.

## 0.18.0 — Persistent download engine
- Added an encrypted IndexedDB queue with restart recovery and exact-URL duplicate identity.
- Added exact-click download adoption using a bounded request/redirect ledger and fail-closed ambiguity handling. Activation is permission-derived in 1.0.1.
- Added user-driven fresh-URL replacement and safe native-download fallback.
- Added strict byte-range probing, strong ETag/If-Range validation, encrypted segment persistence and SHA-256 assembly verification.
- Added File System Access read-back verification and a bounded Blob save fallback.
- Added IndexedDB persistence/recovery/tamper tests and a local HTTP range-server integration test.

## 0.17.0 — Native download manager
- Added an optional-permission browser-native download manager with recent history, progress, filters and guarded controls.
- Added explicit URL download through the browser Save As flow.
- Added privacy-safe rendering that withholds raw URLs, referrers and local paths.
- Added a permission-gated active-download snapshot in the toolbar popup.

## 0.16.0 — Popup protection
- Added Off, Observe and Enforce popup protection modes.
- Added separate domain block and allow lists, exact-click duplicate review, and final-URL checks for popup-created tabs.

## 0.15.0 — Cross-browser network protection foundation
- Added browser-aware DNR and Opera webRequest adapters.
- Added starter ad/tracker and cryptominer network rules with opt-in controls.
