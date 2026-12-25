# Automated service startup — LocalCache Next 1.0.2 Beta

LocalCache uses a single serialized and idempotent lifecycle reconciler. It runs when the extension worker loads, when the browser starts, when the extension is installed or updated, and whenever optional permissions are granted or revoked.

## Services reconciled

- Settings and storage schema initialization.
- Built-in and reviewed custom network protection rules.
- Click, download-click, site-performance and per-site CSS content observers, subject to current host permission and browser scripting APIs.
- Popup/navigation listeners, subject to browser navigation APIs, host access and the current popup policy.
- Download event listeners, exact-click observer registration, persisted queue recovery, native-download reconciliation and queue pumping.
- Scheduled checks for custom filter sources only when the user has added, enabled, reviewed and explicitly scheduled that source.
- Daily local-learning maintenance.

Each subsystem checks its own permission and API requirements. A partial permission grant starts eligible services and leaves only dependent services inactive. Revoking a permission removes dependent listeners/observers; restoring it reruns reconciliation. A failure in one service is logged and isolated so other services can still initialize.

## User control and safety boundaries

The browser's combined first-run permission prompt still requires an explicit user gesture; extensions cannot grant permissions to themselves. The master pause, site exclusions, popup Off mode, filter-source review and per-download actions remain user-controlled. Third-party filter content is not silently approved: a changed filter source is disabled pending review. Learned signals do not automatically block websites or rewrite pages.

This automation starts only capabilities that are implemented in the selected browser package. It does not enable unfinished transparent response caching, adaptive optimization, predictive DNS, full-lifetime Core Web Vitals, automatic website diagnosis/repair, query cleaning, complete cosmetic/scriptlet filtering or learning-driven automatic enforcement. Browser packages must still pass separate real-browser runtime acceptance.

Opera and Opera GX retain their separate Manifest V2 background-page adapter; their API surface and behaviors are not inferred from Chromium MV3 packages.