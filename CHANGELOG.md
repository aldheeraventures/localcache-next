# Changelog

## 1.0.2 Beta — Automated service startup
- Added one serialized, idempotent lifecycle reconciliation for extension worker starts, browser starts, installation, and permission grants/revocations.
- Starts each implemented service independently after checking its current browser APIs and permissions: network rules, site/click/performance observers, popup navigation, download event listeners and queue recovery, approved filter schedules, and daily local-learning maintenance.
- A failure or unavailable permission in one subsystem is isolated and logged; it does not prevent other eligible services from starting. Restored permissions trigger reconciliation without a separate feature-enable switch.
- Kept user-reviewed filter-source updates, explicit policy controls, exact-click download safeguards and privacy exclusions intact.
- Added startup orchestration regression tests for ordering, failure isolation, overlapping events and recovery after a failed run.
- Verification: 414 automated tests, static checks and all 10 browser-target packages plus source archive. Real-browser acceptance remains required per browser/platform.

## Unreleased — Performance and Website Health foundation
- Added a separate permission-gated, top-frame site observer for early-session navigation/paint/interaction estimates, coarse resource-type counts, long-task totals, error counters and allowlisted technology fingerprints.
- Added bounded per-site/per-day local summaries and conservative review hints; no raw resource URLs, query strings, page text, error messages or stack traces are stored.
- The observer stops on global/site pause, excludes sensitive/private/local contexts, and has an explicit clear-data control. The summary store is local but not encrypted and is not included in encrypted profile backups.
- Added a manual per-host custom CSS editor with bounded visual properties, no remote URLs or executable CSS features, current-tab preview, preview undo, save/apply and removal. Custom CSS is local plaintext and excluded from encrypted profile backups.
- Documented the browser-specific response-cache capability boundary. No transparent response cache or automatic page-rewriting optimization is claimed or enabled.
- Automated verification after the Manifest V3 browser-target fix: 409 tests passed, 0 failed, 0 skipped. Static checks passed (Chromium service_worker-only manifest, 8 manifest resources, 55 JavaScript files); all 10 browser-target packages plus the source archive built and passed ZIP validation. No real-browser runtime certification is implied.
- Real-browser validation remains pending for every target browser.

## 1.0.1 — Permission-driven activation and MV3 packaging compatibility
- Corrected per-browser background declarations: Chromium packages now contain `background.service_worker` only, Firefox packages contain `background.scripts` only, and Safari keeps both supported declarations with service-worker preference. The build rejects cross-family background-key leakage.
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