# Changelog

## 2.0.0 — Ad-blocker store-preparation build (unreleased)

- Narrowed LocalCache Next to a focused Chrome Manifest V3 ad blocker.
- Replaced the multi-feature dashboard with Overview, Filter lists, Allowlist, and About & credits.
- Removed downloads, learning, performance, website health, repairs, caching, custom CSS editing, filter-source subscriptions, and optional post-install permission flows from the product.
- Added packaged EasyList and EasyPrivacy source files pinned to upstream commit f284933807ba8e9891ad4f7fe83f92f85b92aba3, with attribution and licensing notices.
- Added reproducible filter compilation for supported DNR network rules and standard CSS element hiding, with unsupported filter syntax reported.
- Added global protection, per-list toggles and a per-site allowlist.
- Added cleanup of the three exact dynamic-rule ID ranges used by the previous LocalCache implementation.
- Added focused tests and Chrome package validation.
- Store submission and real-browser acceptance remain pending; this is not a published release.
