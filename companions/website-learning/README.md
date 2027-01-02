# LocalCache Website Learning

A separately installable Chrome Manifest V3 companion that stores short, user-approved observations about individual website hostnames. It is separate from LocalCache Ad Blocker and LocalCache Downloads Manager.

## User workflow

1. Click the companion toolbar button while viewing an HTTP or HTTPS website.
2. The extension reads only the current tab hostname using the temporary `activeTab` grant and opens its own manager page.
3. Learning is off until the user enables it for that hostname.
4. The user selects an observation category and manually writes a short note.
5. The user can pause learning per site, delete one site's profile, export all data as JSON, or delete all data.

## Data and limits

- `chrome.storage.local` only; no sync, account, telemetry, network requests or remote code.
- Stores hostname, enabled/disabled state, user-entered observation category/note and timestamps.
- Does not read/store page content, page titles, paths, full URLs, browsing history, form values, credentials, OTPs or payment data.
- Maximum 40 site profiles, 25 observations per site and 240 characters per observation.
- `storage.local` is not encrypted by this extension. Do not enter sensitive information.
- Disabling learning prevents new observations but retains existing notes until the user deletes them.

## Permissions

- `activeTab`: temporary access after the user clicks the toolbar action, solely to obtain the current HTTP(S) hostname.
- `storage`: stores user-approved records locally.

No content scripts, `tabs`, `scripting`, `webRequest`, debugger, broad host permissions or optional permissions.

## Development

Node.js 20+, no third-party dependencies: `npm test`, `npm run build`, `npm run verify`. The build creates an unpacked package under `dist/LocalCache-Website-Learning-Chrome/`. Automated tests do not replace clean-profile Chrome runtime acceptance.
