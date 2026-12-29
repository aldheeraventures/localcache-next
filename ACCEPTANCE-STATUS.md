# LocalCache Ad Blocker 2.0.0 — acceptance status

**Status:** Store-preparation branch; not a release or store submission.

## Included in this branch

- Chrome Manifest V3 extension focused only on advertisement and tracking protection.
- Packaged EasyList and EasyPrivacy source files and generated DNR static rulesets.
- Standard CSS element hiding from the supported cosmetic subset.
- Global on/off, independent filter-list switches, popup quick control and per-site allowlist.
- Local-only settings, privacy policy and third-party notices.
- A build script that compiles filters, validates package contents and emits an archive/hash.
- Exact cleanup of prior LocalCache-owned dynamic DNR rule ID ranges.

## Source and build validation

- Target: Chrome Desktop 121+.
- Automated tests: authored; **not executed in this GitHub-only environment**.
- npm run compile:filters: **not executed locally**.
- npm run build: **not executed locally**.
- ZIP package and SHA-256: **not generated or verified in this environment**.
- Chrome unpacked runtime test: **pending**.
- Chrome Web Store listing submission: **not performed**.
- Store approval/publication: **not performed**.
- main: unchanged by this branch.

## Scope and known limitations

This build does not claim procedural cosmetic filters, scriptlets, HTML filtering, regex filters, redirects, header modification, popup/popunder closing, all ABP modifiers, a blocked-request counter, remote list updates, user filter subscriptions, or cross-browser runtime parity.

The extension requests access to HTTP and HTTPS websites so its local cosmetic content script can hide matching elements at document start. This scope must be clearly disclosed in the listing and privacy policy.

## Final gates before submission

1. Run npm run verify on a clean Node.js 20+ checkout.
2. Inspect the generated archive and SHA-256 output.
3. Load the unpacked package in a clean Chrome 121+ profile and complete docs/TEST-MATRIX.md.
4. Confirm the policy page is public at the canonical URL and capture real product screenshots.
5. Complete Chrome Web Store publisher declarations and submit the package for review.

No version has been released. No tag or store submission has been created.
