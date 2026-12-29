# Local verification and browser acceptance matrix

## Automated local commands

Run from the repository root with Node.js 20+:

~~~sh
npm test
npm run compile:filters
npm run build
npm run verify
~~~

The tests cover the filter parser/compiler, supported network rule translation, unsupported-rule reporting, standard cosmetic selectors and exceptions, manifest scope, and runtime source contracts.

The build validates the Chrome MV3 manifest, exact permission scope, packaged DNR JSON, rule IDs and priorities, cosmetic catalogue, upstream revision, source files, icons, ZIP integrity, and SHA-256 output.

Do not report these checks as passing until the commands have actually been run in a clean local environment.

## Manual Chrome Desktop acceptance

Use a disposable Chrome profile and load dist/LocalCache-AdBlocker-Chrome/ as an unpacked extension.

| Test | Expected result |
| --- | --- |
| Fresh install | Protection is on; both bundled lists start enabled |
| Ordinary page load | Extension does not make runtime network requests for filters |
| Ad resource matching a known included test rule | Browser DNR engine blocks it |
| Matching exception rule | A supported exception overrides lower-priority block rule |
| Standard generic cosmetic selector | Matching element is hidden |
| Site-specific cosmetic selector | Hidden only on the matching hostname/subdomains |
| Cosmetic exception | Matching selector is not hidden on the exception site |
| Pause globally | Network rulesets disable and cosmetic styles are removed |
| Resume globally | Selected rulesets and cosmetic filtering restore |
| Disable EasyList only | EasyList network and cosmetic behavior stops; EasyPrivacy remains |
| Disable EasyPrivacy only | EasyPrivacy network behavior stops; EasyList remains |
| Allow current website | The selected website and its frame hierarchy are exempted |
| Remove website from allowlist | Protection resumes on the website |
| Restart Chrome | Settings, selected lists and allowlist persist |
| Upgrade over previous LocalCache build | Old LocalCache-owned dynamic rule ranges are removed; unrelated rule IDs are retained |
| Chrome internal pages / extension pages | No site allowlist action is offered |
| Unsupported filter syntax | Does not crash the extension; unsupported entries remain unclaimed |

## Still required

- Execute the automated commands on a real Node.js 20+ machine.
- Load the package in Chrome 121+ and run the complete table above.
- Inspect chrome://extensions and the browser console for manifest or runtime errors.
- Confirm actual page rendering and filter effectiveness on a small, consented test set of websites.
- Capture actual Chrome screenshots for the store listing.

No real browser session or store review has been completed by this source-only GitHub workflow.
