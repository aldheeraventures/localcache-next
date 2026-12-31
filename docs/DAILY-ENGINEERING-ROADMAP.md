# LocalCache daily engineering roadmap

**Integration branch:** `integration/localcache-product-family`, created from PR #6 head `6319bcacc65c91d0a6ef8ff51f6ecddeaf17df4b`. PR #6 remains unchanged and isolated.

**Architecture:** The Ad Blocker remains limited to ad/tracker/security protection. Downloads Manager and Website Learning are separate, independently installable companion packages with their own manifests, permissions, UI, privacy disclosures and tests.

## Ordered queue

| # | Feature | Status |
|---:|---|---|
| 1 | Downloads manager | **Completed implementation and automated verification on separate stacked PR #7; manual Chrome runtime acceptance pending.** |
| 2 | Website learning (local, transparent, reversible) | **Partial — local user-approved site notebook implemented; automated tests/build pass locally; Chrome runtime acceptance pending.** |
| 3 | Learning-based CSS/JS/resource/API/network error detection and safe handling | Not started |
| 4 | Performance monitoring | Not started |
| 5 | Website health diagnostics and safe repair | Not started |
| 6 | Custom CSS tools | Not started |
| 7 | Cache optimisation (baseline safe controls) | Not started |
| 8 | Filter-source subscription/store interface | Not started |
| 9 | Just-in-time optional permission onboarding | Not started |
| 10 | Non-responding website handling | Not started |
| 11 | Technology-aware automatic site optimisation | Not started |
| 12 | Cryptominer blocking | Not started |
| 13 | Additional ad filter sources/categories | Not started |
| 14 | Annoyance/pop-up/overlay filters | Not started |
| 15 | Privacy/tracking filters | Not started |
| 16 | Social-widget filters | Not started |
| 17 | Security/malware/phishing filters | Not started |
| 18 | Self-hosted ad filters | Not started |
| 19 | Language/region ad filters, India priority | Not started |
| 20 | Other high-value licensed filter categories | Not started |
| 21 | CSC/CMS India form assistance | Not started |
| 22 | Online form submission response handling | Not started |
| 23 | Slow-server diagnostics/client-side optimisation | Not started |
| 24 | Opt-in aggressive caching for selected slow sites | Not started |
| 25 | Complete documentation and cross-feature release/stability pass | Not started |

## Feature 1 — Downloads manager

- Separate package: `companions/download-manager/` on `feature/download-manager-companion`; draft PR #7 targets PR #6's `feature/adblocker-store-ready` branch.
- PR #7 head: `ff5d9e792dc8d5739be4a427d803ca3b375f3cfa`.
- Permission: `downloads` only. Local browser metadata; sensitive URL/path fields hidden; incognito entries excluded; no upload or persistence.
- PR #7 reports 17 automated tests passing and package build passing. Manual Chrome runtime acceptance remains pending.
- PR #6 head remains `6319bcacc65c91d0a6ef8ff51f6ecddeaf17df4b`; no merge or rewrite performed.

## Feature 2 — Website learning

- Package: `companions/website-learning/`, a separate Chrome Manifest V3 companion.
- Feature commit: `050ca5b264e72a6a0b4b8520c28f395ad83e9724`; latest branch HEAD: `2da56f978882fee70087d4369b63572d9d4aff02`; draft PR #8: https://github.com/aldheeraventures/localcache-next/pull/8 (base `feature/adblocker-store-ready`, not merged).
- User story: after clicking the toolbar action on a normal website, a user may enable local learning for that hostname and manually save a short site observation; they can pause, export or delete it at any time.
- Permissions: `activeTab` and `storage` only. No persistent host access, content scripts, page-content access, tabs permission, scripting, webRequest, debugger or network.
- Data: hostname, learning state, user-written category/note and timestamps only. Learning is off by default. Limits: 40 sites, 25 observations/site, 240 characters/note. `storage.local` is not encrypted; the UI warns against sensitive notes.
- Threat model: treat storage as untrusted/corruptible; normalize hostnames and notes; cap records; render notes via `textContent`; no remote data or executable content. User-entered notes cannot be guaranteed free of secrets, so the disclosure warns against sensitive information.
- Acceptance: (1) no record before user enables learning and saves; (2) only hostname retained from active tab; (3) no content/form/credential capture or network transmission; (4) per-site pause/delete and global export/delete controls; (5) invalid/corrupt data sanitized; (6) responsive, keyboard-accessible states; (7) manifest permission test and local package build pass.
- Test evidence: `npm run verify` — 14 tests passed, 0 failed; package build succeeded. No dependencies added. The test and build ran in an isolated feature workspace because GitHub DNS resolution prevented cloning the full repository; this does not verify integration against the entire repository.
- Existing implementation review: inspected PR #4 (`feature/performance-health-foundation`) and its `src/core/learning-store.js`, `learning-auto-enrollment.js` and tests. That legacy learning store tracks daily navigation counts plus ad/window signals, encrypts its profile, and lives inside a broader package whose manifest also declares scripting, declarativeNetRequest and optional broad HTTP/HTTPS host, webNavigation and webRequest access. It is not a standalone website-health learning companion and its ad/window signal model is not the target of this queue item, so it was not copied or pulled into this package. The new companion deliberately keeps learning user-initiated and uses only `activeTab` plus `storage`.
- Research: Chrome activeTab <https://developer.chrome.com/docs/extensions/develop/concepts/activeTab/>; Chrome storage <https://developer.chrome.com/docs/extensions/reference/api/storage/>; Dark Reader site-specific settings <https://github.com/darkreader/darkreader.org/blob/main/src/help/topics/en.md>; Stylus <https://github.com/openstyles/stylus>. Chrome Web Store single-purpose troubleshooting <https://developer.chrome.com/docs/webstore/troubleshooting/>; program policies <https://developer.chrome.com/docs/webstore/program-policies/policies>. Checked 2026-12-31.
- Limitations: user-curated local observation notebook only; not automatic site monitoring or repair. Item #3 must separately research least-privilege observability and consume only explicit, approved learning records. Clean-profile Chrome runtime test is still pending. A headless Chromium attempt using `chromium --headless=new --no-sandbox --disable-gpu --disable-extensions-except=... --load-extension=... --dump-dom chrome://extensions` timed out after 30 seconds; it is not runtime or UI-rendering evidence.
- Status: **Partial** pending full-repository integration verification and Chrome runtime acceptance.

## Next item

**Continue #2 — Website learning validation and closure.** First obtain a full-repository checkout and run the companion and relevant root checks; then complete a clean-profile Chrome runtime and responsive/keyboard UI acceptance. Keep Feature 2 partial until those gates have evidence. Only after Feature 2 is closed should Feature #3 (learning-based CSS/JS/resource/API/network error detection and safe handling) begin.
