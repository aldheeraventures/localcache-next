# LocalCache Ad Blocker

LocalCache Ad Blocker is a local-first Chrome extension focused only on blocking intrusive advertisements and common tracking requests.

Protection is enabled by default. The store-targeted build bundles selected EasyList and EasyPrivacy filter data, applies supported CSS element hiding, and provides a global switch, separate list switches, and a per-site allowlist.

## Included

- Network blocking through Chrome Manifest V3 declarativeNetRequest static rules.
- Supported standard CSS element hiding at document start.
- Packaged EasyList and EasyPrivacy sources; no runtime filter downloads.
- Global pause/resume, independent list controls, and per-site allowlisting.
- Browser-local settings only.

## Deliberately excluded

No filter-store subscriptions, user-entered filter URLs, remote filter updater, analytics, account, cloud sync, telemetry, browser-history uploads, download manager, performance dashboard, website health/repair, learning, custom CSS editor, response cache, or Android app.

This first Chrome build does not claim procedural cosmetics, scriptlets, HTML filtering, regular-expression filters, popup/popunder closing, redirects, header modification, or complete ABP modifier compatibility. Unsupported entries are reported by the compiler and are not represented as working features.

The dashboard reports packaged rule counts, not a fabricated number of ads blocked. Chrome production DNR does not expose ordinary store builds to the debugging-only matched-rule counter.

## Project layout

- manifest.json — Chrome MV3 store manifest.
- src/adblocker/ — background, cosmetic content script, popup and dashboard.
- src/adblocker/engine/ — parser, DNR compiler and cosmetic compiler.
- third_party/easylist/ — pinned upstream filter text and provenance.
- rules/ — compiled static network rulesets.
- filters/ — compiled cosmetic script and compatibility metadata.
- tools/compile-filters.mjs — regenerate filter assets from checked-in sources.
- tools/build.mjs — validate and package the Chrome extension.
- tests/ — parser/compiler and manifest/runtime-contract tests.
- docs/ — privacy, attribution, support, test and store-listing notes.

## Build locally

Requires Node.js 20+. There are no runtime npm dependencies.

```sh
npm test
npm run compile:filters
npm run build
# or
npm run verify
```

The build produces dist/LocalCache-AdBlocker-Chrome/ and dist/LocalCache-AdBlocker-Chrome.zip, plus a build report and SHA-256 file. A successful build does not certify browser runtime behavior; complete docs/TEST-MATRIX.md.

The checked-in filter data is pinned to one upstream EasyList repository revision. It is not downloaded while browsing. Filter changes must be deliberately reviewed, recompiled, and shipped in a new extension package.

## Permissions

- declarativeNetRequest: enforces packaged network block/allow rules in the browser.
- storage: stores the global toggle, two list toggles and allowlist locally.
- http://*/* and https://*/* host access: runs the cosmetic content script at page start and allows the popup to identify the current site for its allowlist control. This scope is necessary for automatic cosmetic filtering and is disclosed in the privacy policy and store listing.

No optional permissions or post-install permission opt-ins are included.

## Third-party filter credits

Selected sources come from [easylist/easylist](https://github.com/easylist/easylist), pinned at commit f284933807ba8e9891ad4f7fe83f92f85b92aba3. Project homepage: [easylist.to](https://easylist.to/).

Maintainer credits published by the upstream project include Fanboy (Ryan Brown), MonztA, Khrin, Yuki2718 and the wider contributor community. The upstream filter repository is dual-licensed under GPL-3.0-or-later or CC BY-SA 3.0-or-later; this project chooses the GPL-3.0-or-later option for the selected data. Required attribution and provenance are preserved in THIRD-PARTY-NOTICES.md and docs/FILTER-SOURCES.md.

## Release state

This branch is an unreleased store-preparation candidate. It has not been submitted to or approved by the Chrome Web Store. Store submission, listing screenshots, publisher declarations and real-Chrome acceptance are still required. No tag or release is created by this branch.
