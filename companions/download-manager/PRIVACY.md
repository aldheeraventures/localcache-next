# LocalCache Downloads Manager — privacy disclosure

LocalCache Downloads Manager reads download metadata from the installed browser through the `downloads` permission so it can display and manage recent download records.

The companion processes this metadata locally in the extension page. It does not send data to a server, use analytics or telemetry, create an account, synchronize activity, or write a second copy of download history to extension storage.

For display, it reduces the browser record to a file basename, source hostname, state, byte counts, progress, browser danger value, interruption code and timestamps. It intentionally omits full source URLs, URL query parameters, referrers, headers and absolute local file paths. Incognito-marked items are excluded from the display.

The companion can ask Chrome to pause, resume or cancel an active transfer; reveal a completed file in its folder; and erase a download-history record. Erasing history does not delete the downloaded file. It never calls the file-deletion or file-opening APIs and never overrides Chrome's danger warnings.

The `downloads` permission is necessary for the declared single purpose and triggers Chrome's permission warning. No host permissions, cookies, webRequest, debugger, scripting, storage or downloads.open permissions are requested.
