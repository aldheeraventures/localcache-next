# LocalCache daily engineering roadmap

**Integration branch:** `integration/localcache-product-family`, created from PR #6 head `6319bcacc65c91d0a6ef8ff51f6ecddeaf17df4b`. PR #6 remains unchanged and isolated.

**Architecture:** The Ad Blocker remains limited to ad/tracker/security protection. Downloads Manager and Website Learning are separate, independently installable companion packages with their own manifests, permissions, UI, privacy disclosures and tests.

## Ordered queue

| # | Feature | Status |
|---:|---|---|
| 1 | Downloads manager | **Completed implementation and automated verification on separate stacked PR #7; manual Chrome runtime acceptance pending.** |
| 2 | Website learning (local, transparent, reversible) | **Partial — local user-approved site notebook implemented; 14 automated tests and package build passed in isolated workspace; full-repository integration and clean-profile Chrome runtime acceptance pending.** |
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
- Test evidence: `npm run verify` — 14 tests passed, 0 failed; package build succeeded in the prior isolated feature workspace. This run did not rerun unchanged tests. Full-repository integration verification is not established.
- Existing implementation review: inspected PR #4 (`feature/performance-health-foundation`) and its `src/core/learning-store.js`, `learning-auto-enrollment.js` and tests. That legacy learning store tracks daily navigation counts plus ad/window signals, encrypts its profile, and lives inside a broader package whose manifest also declares scripting, declarativeNetRequest and optional broad HTTP/HTTPS host, webNavigation and webRequest access. It is not a standalone website-health learning companion and its ad/window signal model is not the target of this queue item, so it was not copied or pulled into this package. The new companion deliberately keeps learning user-initiated and uses only `activeTab` plus `storage`.
- Research checked 2027-01-01: Chrome activeTab https://developer.chrome.com/docs/extensions/develop/concepts/activeTab/; Chrome storage https://developer.chrome.com/docs/extensions/reference/api/storage/; Dark Reader site-specific settings https://github.com/darkreader/darkreader.org/blob/main/src/help/topics/en.md; Stylus https://github.com/openstyles/stylus; Chrome Web Store single-purpose policy FAQ https://developer.chrome.com/docs/webstore/program-policies/quality-guidelines-faq/; current troubleshooting https://developer.chrome.com/docs/webstore/troubleshooting/; program policies https://developer.chrome.com/docs/webstore/program-policies/policies. The current policy confirms unrelated functionality should be separately installable; companion separation remains appropriate.
- Static source review in run 2 inspected manifest, worker, manager, store, tests, build script, README and privacy disclosure. No new code defect was established. The companion manifest remains restricted to `activeTab` and `storage`; manager renders user notes through textContent and does not call fetch/XHR/sendBeacon.
- Run 2 environment evidence (2027-01-01 09:49 IST): one full-repository `git clone --depth 1 --branch integration/localcache-product-family` attempt failed with exact error `Could not resolve host: github.com`. No repeat was attempted. Connected Browser tool returned `Browser access requires the originating browser context. Open ChatGPT in the browser with the connected extension and try again.` Thus full-repository integration tests and live Chrome clean-profile UI/runtime acceptance remain NOT RUN. Earlier headless Chromium attempt timed out after 30 seconds; it is not runtime/UI evidence.
- Limitations: user-curated local observation notebook only; not automatic site monitoring or repair. Item #3 must separately research least-privilege observability and consume only explicit, approved learning records. No store submission or release.
- Status: **Partial** pending a working full-repository checkout and usable clean-profile Chrome runtime environment.

## Run 2 — Website learning validation continuation (2027-01-01 09:49 IST)

- Selected queue item: **#2 only**. #1 and #2 implementation already exist; #2 remains the first unfinished item. #3 was not started.
- Public policy research refreshed 2027-01-01. The Chrome Web Store single-purpose FAQ and troubleshooting pages explicitly require unrelated functions to be separate and separately installable. The website-learning companion remains correctly isolated from the ad blocker and download manager.
- GitHub connector re-read PR #8 changed-file inventory (13 files) and integration-branch source for manifest, package, worker, manager, storage model, both test files, build script, README and privacy disclosure. No code changed and no new defect was demonstrated.
- Prior test evidence remains 14/14 passing and package build passed in an isolated workspace. They were not rerun because code/config/environment did not change. Full repository checkout was attempted once and failed DNS resolution for github.com. Connected browser runtime was unavailable because the current session lacked its originating browser context. No Chrome UI/runtime test is claimed.
- Incident `LC-WL-VERIFY-20270101-01`: environment/tool access blocker, classified transient/network plus browser-context availability. Impact: cannot complete full-repository integration or clean-profile runtime acceptance. Safe mitigation: retain the current tested isolated companion and keep Feature #2 partial; do not modify PR #6 or claim runtime verification. One-shot retry gate: GitHub hostname resolution and repository checkout succeed, and a browser session with its originating connected extension context is available for unpacked installation. Central blocker register updated; do not repeat unchanged checks before the retry gate changes.
- No Actions/workflows, store submission, tag, merge or production deployment.
- **Exact next action:** resume Feature #2 validation only after the environment retry gate is met; complete clean-profile Chrome install, toolbar hostname selection, enable/pause/save/delete/export flows, responsive and keyboard checks, then full-repository root/companion regression checks. Do not begin Feature #3 until Feature #2 is closed.

## Next item

**Continue #2 — Website learning validation and closure.**