# LocalCache Ad Blocker privacy policy

**Last updated:** December 30, 2026

LocalCache Ad Blocker performs ad and tracking protection locally in the browser. It does not operate a user account, cloud service, analytics service, advertising network, or remote filter-update service.

## Information used

The extension stores only:
- Whether protection is enabled.
- Whether EasyList and EasyPrivacy are enabled.
- Website domains the user explicitly adds to the allowlist.

The toolbar popup reads the current tab's address after the user opens the popup. It uses the hostname to display the site's protection state and offer the allowlist control. That value is not retained as browsing history or transmitted to LocalCache.

The cosmetic content script reads the current page hostname and local protection settings to choose packaged CSS selectors. It does not read page text, form contents, credentials, cookies or account information.

Chrome's declarative request engine evaluates the bundled network rules in the browser. Extension JavaScript does not receive or upload matching request URLs or response contents.

## Collection and sharing

LocalCache Ad Blocker does not collect, transmit, sell or share browsing history, page content, search terms, form data, credentials, cookies, advertising identifiers, analytics or blocking telemetry.

There are no runtime HTTP requests to LocalCache or filter-list providers. Filter data is included in the installed extension package and changes only with a reviewed extension update. No third-party analytics, crash reporting, remote code or cloud account is used.

## Permissions

- **declarativeNetRequest:** applies packaged request-blocking and exception rules through Chrome's browser-managed network engine.
- **storage:** stores the global protection state, filter-list switches and website allowlist locally.
- **http://*/* and https://*/* host access:** runs the packaged cosmetic content script at document start and makes the active website address available to the toolbar popup for its site-level allowlist control. The popup reads the address only when opened; it is not stored as browsing history or transmitted. The content script reads the hostname and local settings and inserts local CSS rules. This broad access is necessary for automatic element hiding across sites.

There are no optional permissions or post-install permission prompts. Users can pause protection globally or allowlist a site from the extension UI.

## Retention and deletion

Settings and the allowlist remain in Chrome extension storage until the user removes entries, resets extension data, or uninstalls the extension. The extension does not retain a browsing log or request history.

## Children's privacy

This is a general-purpose browser utility. It does not create user accounts or transmit personal information.

## Contact

For security or privacy questions, use the repository's private vulnerability reporting feature where available, or open a general issue without including passwords, tokens, cookies, private URLs or personal browsing information:

https://github.com/aldheeraventures/localcache-next/issues

## Chrome Web Store Limited Use

LocalCache Ad Blocker does not access or use Google user data or Google APIs for a separate service. Information accessed by the extension is used solely to provide its disclosed ad-blocking and site-control functionality and is not transferred or sold.
