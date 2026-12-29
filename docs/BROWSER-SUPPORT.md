# Browser support

## Target of this build

| Target | Package | Status |
| --- | --- | --- |
| Google Chrome Desktop 121+ | Chrome MV3 | Primary store-targeted package; build validation is defined, runtime acceptance pending. |

## Not claimed by this build

No Firefox Desktop, Firefox Android, Safari macOS/iOS, Microsoft Edge, Brave, Vivaldi, Opera, or Opera GX package is produced or certified by this change. A Chromium-derived browser may share much of Chrome's extension API, but that is not runtime or store certification. Browser-specific packages and store submissions need their own manifest/API review and real-browser testing.

There is no Android native application in this scope.

## Current Chrome capabilities

| Capability | Implementation |
| --- | --- |
| Network ad/tracker blocking | Packaged static DNR rulesets |
| Standard CSS element hiding | Isolated-world content script at document_start |
| Global enable/pause | Local settings + static ruleset enable/disable |
| Independent filter-list toggles | EasyList and EasyPrivacy ruleset controls |
| Per-site pause/resume | User allowlist + dynamic allowAllRequests rules |
| Filter updates | New, reviewed extension package only |
| Popup, dashboard, privacy notice | Included |
| Exact matched-rule / blocked-request counter | Not claimed; production DNR debug feedback is unavailable to ordinary store builds |
| Procedural cosmetics, scriptlets and HTML filtering | Not supported |
| Popup/popunder closing | Not supported |
| Query cleaning, request-header mutation, redirects | Not supported |
