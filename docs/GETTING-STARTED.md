# Getting started

LocalCache Next 1.0.1 is a browser-acceptance build, not a production-certified release. Automated validation does not replace real-browser testing.

## Build from source

1. Install Node.js 20 or newer.
2. Clone the repository.
3. Run `npm run verify`.
4. Find generated browser packages under `dist/`.

## Browser testing

Use a separate browser profile for each target. Keep any existing known-good LocalCache installation unchanged. Install the package built for the exact browser target; do not infer compatibility from another browser.

Safari packages require Apple app/Xcode packaging. Firefox Android is an experimental target.

## Permissions

On first run, open the dashboard and use **Grant supported permissions**. The browser receives one combined request for the optional permissions declared by that browser package. Each implemented service activates automatically when all of its required permissions and APIs are available. A partial grant activates only eligible services; review missing permissions in Settings and the browser's extension settings. The toolbar popup, download manager and filter-source actions do not issue separate permission requests.

Permission revocation stops dependent capabilities and a restored grant triggers reconciliation. User-facing policy controls remain available, including the LocalCache master pause, site exclusions, protection scope, popup Off mode, filter-source review and download-job actions.

## Feature scope

This release includes network protection, conservative popup controls, reviewed custom filter sources, encrypted local learning and profile portability, and the persistent Downloads workflow. Smart caching, adaptive optimization, predictive DNS, performance measurement, website technology profiling, website error diagnosis, page repair/undo, query cleaning, complete cosmetic/scriptlet filtering and learning-driven automatic enforcement are not included in 1.0.1.

## Report a problem

Include browser/version, operating system, extension version, permissions granted, exact reproduction steps, expected and actual behavior, and relevant logs or screenshots. Remove tokens, cookies, private URLs and personal browsing information before sharing evidence.
