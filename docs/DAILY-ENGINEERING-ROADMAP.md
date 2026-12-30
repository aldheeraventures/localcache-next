# LocalCache daily engineering roadmap

**Integration base:** `feature/adblocker-store-ready` at `6319bcacc65c91d0a6ef8ff51f6ecddeaf17df4b` (PR #6, open draft; unchanged).  
**Integration branch:** `feature/download-manager-companion`.  
**Architecture:** Keep LocalCache Ad Blocker focused on ad/tracker/security protection. Distinct purposes ship as separately installable companions with their own manifests, permissions, UI, tests and privacy disclosures.

## Ordered queue

`Completed` means bounded implementation and automated verification are done; manual browser acceptance and release gates remain separate.

| # | Feature | Status |
|---:|---|---|
| 1 | Downloads manager | **Completed — implementation and automated verification; Chrome runtime acceptance pending** |
| 2 | Website learning (local, transparent, reversible) | Not started |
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

- **Package:** `companions/download-manager/`, a separate Chrome Manifest V3 extension.
- **Permission:** `downloads` only. No host permissions, `tabs`, `storage`, `webRequest`, debugger, scripting, `downloads.open` or optional permissions.
- **Capabilities:** Recent download history, local search/status filters, counts/progress, pause/resume/cancel where supported, show in folder, erase history entries, and clear completed history after confirmation.
- **Privacy:** Uses the browser's download metadata locally; UI hides full URLs, query tokens, referrers and absolute file paths; incognito entries excluded; metadata is not persisted or transmitted.
- **Boundaries:** Does not intercept clicks, start or retry downloads, fetch files, scan files, open or delete files, or override browser safety warnings. Erasing history does not delete the file.
- **API detail:** `downloads.show()` is synchronous/void; it is called directly without a callback. Active progress refreshes while the manager is visible because `onChanged` does not emit byte-count updates.
- **Verification:** 17 Node tests pass; package build creates an unpacked MV3 extension; package JS syntax checks pass. No dependencies added.
- **Manual gate:** Install in a clean Chrome profile. Test active, paused, resumed, interrupted and completed downloads; permission prompt; incognito exclusion; show in folder; and history erasure without file deletion.
- **Research:** Chrome Downloads API <https://developer.chrome.com/docs/extensions/reference/api/downloads/>; Web Store troubleshooting <https://developer.chrome.com/docs/webstore/troubleshooting/>; Web Store policies <https://developer.chrome.com/docs/webstore/program-policies/policies>. Checked 2026-12-30. Separate packaging preserves PR #6's single-purpose ad-blocker scope.
- **Release:** No store submission, tag, merge or production release.

## Next item

**#2 Website learning (local, transparent, reversible).** Do not begin it in the same run as Feature 1.
