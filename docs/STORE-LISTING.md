# Chrome Web Store listing preparation

This document prepares listing copy and reviewer explanations. It does not submit or publish the extension.

## Product details

- Name: LocalCache Ad Blocker
- Single purpose: block supported advertising and tracking requests and hide supported ad elements.
- Suggested category: Productivity.
- Homepage: https://github.com/aldheeraventures/localcache-next
- Support: https://github.com/aldheeraventures/localcache-next/issues
- Privacy policy: https://github.com/aldheeraventures/localcache-next/blob/main/docs/PRIVACY.md
- Target: Chrome Desktop 121+, Manifest V3.

## Short description

Blocks intrusive ads and common tracking requests with local community filter lists. No account, telemetry or remote filter updates.

## Full description

LocalCache Ad Blocker helps make everyday browsing cleaner by blocking supported advertisement and tracking requests using community-maintained filter lists.

Protection starts automatically after installation. EasyList and EasyPrivacy are included in the extension package, so the extension does not download filter data while you browse. The toolbar popup lets you pause protection globally or allow a specific website. The dashboard lets you enable or disable each filter list and manage the allowlist.

Privacy by design:
- Settings and allowlist stay in browser-local storage.
- No account, analytics, telemetry, remote code or cloud sync.
- No browsing-history or page-content upload.
- Filter lists are packaged with reviewed extension updates.

Included:
- Network ad and tracker blocking through Chrome's declarative request engine.
- Supported standard CSS element hiding.
- Global protection and per-list controls.
- Per-site allowlist and quick toolbar controls.

This first version does not claim procedural cosmetic rules, scriptlets, HTML filtering, all ABP modifiers, popup/popunder closing or exact blocked-request counts.

## Single-purpose explanation

The extension has one purpose: advertisement and tracking protection. Every permission and UI control supports this purpose. DNR enforces packaged network filters; the content script applies supported local element-hiding rules; storage holds protection settings and site exceptions. No downloads, performance, repair, learning, analytics or unrelated modules are included.

## Permission explanations

- declarativeNetRequest: apply static ad/tracker block and allow rules.
- storage: store the user's protection settings and allowlist locally.
- http://*/* and https://*/*: run local CSS element hiding on webpages and expose the current tab hostname to the popup for the site-level allowlist control. Host access is required for cosmetic filtering at page start and is fully disclosed in the privacy policy.

## Store assets still required

Capture these from the actual final Chrome build:
- Review the included 128×128 extension icon.
- At least one real product screenshot of the popup or dashboard (recommended 1280×800 or 640×400).
- Additional screenshots can show filter-list controls and per-site allowlisting.
- Do not use mockups or claim store approval, endorsement, user counts, ratings or performance metrics.

## Publisher submission gates

1. Run npm run verify on a clean checkout and retain the build report and SHA-256.
2. Load the package in a disposable Chrome profile and complete docs/TEST-MATRIX.md.
3. Publish the privacy policy at the canonical URL after the docs are on the default branch.
4. Sign in to the Chrome Web Store publisher dashboard, verify developer registration/contact details, and complete current privacy/data-use declarations.
5. Upload the ZIP, add actual screenshots, complete single-purpose and permission explanations, review warnings and submit for store review.
6. Do not describe the extension as published or approved until the publisher dashboard confirms that state.

A connected Chrome Web Store publisher account is not available in this repository workflow; submission and approval have not been performed.
