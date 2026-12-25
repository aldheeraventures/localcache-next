# LocalCache Next 1.0.1 — Feature and acceptance matrix

This matrix separates implemented code from browser-runtime verification. A generated package does not prove that an API behaves correctly in a live browser.

## Implemented in this acceptance build

| Area | Implemented capability | Important boundary |
|---|---|---|
| Permission activation | One combined first-run permission request; per-capability permission/API reconciliation; pause on revocation | Browser prompts and lifecycle behavior still need live tests per browser |
| Network protection | Packaged ad/tracker and cryptominer starter rules; selected/all-site controls; custom source management; reviewed updates | Starter coverage, not full filter-list parity; unsupported rules are skipped |
| Popup protection | Off / Enforce policy, domain block/allow controls, click provenance and supported final-URL checks | Reactive in some adapters; not universal pre-display blocking; Opera adapter reduced |
| Downloads | Browser-native manager plus persistent LocalCache queue; retry/refresh; exact-click GET adoption; redirect correlation; guarded segmented transfer; SHA-256 verification; native fallback | No POST/form or script-only adoption; segmented transfers require server Range/strong ETag support; Safari native UI and Android support boundaries apply |
| Local learning | Local encrypted observation-only learning, enrollment, feedback and briefing | No automatic learned blocking, tab closing or page modification |
| Profile portability | Install Code and authenticated encrypted profile backup/restore | Browser permission grants and site-insights/custom-CSS data are not included |
| Performance observation | Permission-gated early-session navigation/paint/interaction estimates; coarse resource-type/transfer summaries; long-task counters | Early sample, not complete page-lifetime Core Web Vitals or field p75 |
| Website intelligence | Allowlisted coarse technology fingerprints, local per-site summaries | Not a complete framework or plugin detector |
| Website health | Failed-resource and script-error counters; cautious review hints; clear-data control | Review hints, not root-cause diagnosis |
| Manual site styling | Exact-host custom CSS editor; bounded visual-property allowlist; current-tab preview, undo preview, save/apply and remove | User-authored CSS only; local plaintext; excluded from encrypted profile backup; not an automatic repair engine |

## Not implemented

- Transparent same-origin response caching, cache revalidation, stale fallback and storage quota/invalidation engine.
- Adaptive page optimization, predictive DNS and automatic page rewriting.
- Full-lifetime/field Core Web Vitals and percentile aggregation.
- Root-cause website diagnosis, recurrence learning, reviewed repair catalog, repair history and generic repair undo.
- Query cleaning and complete cosmetic/scriptlet filter support.
- Learning-driven automatic protection enforcement.

## Verification evidence

- Static validation: MV3 base manifest, dual background declaration, 9 manifest resources, 54 JavaScript files.
- Automated tests: 405 passed, 0 failed, 0 skipped.
- Build: 10 browser-target packages plus the source archive; generated ZIPs passed archive validation.
- GitHub Actions: the combined PR's prior source head passed Verify #12. The newest custom-CSS source changes require a fresh CI run before this matrix is considered current for GitHub.
- Browser runtime: not certified. Chrome/Edge/Brave/Vivaldi, Firefox Desktop/Android, Safari macOS/iOS and Opera/Opera GX each need separate disposable-profile testing. Safari packaging inputs and Android/Opera capability limits must be checked per platform.
