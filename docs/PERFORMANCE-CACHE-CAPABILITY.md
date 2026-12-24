# LocalCache Next — Performance and Cache Capability Decision

**Review date:** 2026-12-24  
**Status:** Accepted engineering constraint; no transparent response-cache backend is shipped.

## What is implemented now

The Performance and Website Health views collect a bounded, early-session sample after an eligible page load. The observation includes navigation timing, FCP, an early LCP/CLS sample, an estimated INP value from interactions observed before collection ends, resource counts grouped by initiator type, browser-reported transfer-size totals, long-task totals, failed-resource counts, script-error counts, and a short allowlist of technology fingerprints.

The sample is sent to the extension only after the load sample window, then summarized locally by hostname and local day. The observer does not persist resource URLs, query strings, page text, error messages, stack traces, request headers, cookies, or account data. Sensitive hosts/paths, private browsing contexts, local hosts, IP literals, and reserved domains are excluded. The observer is permission-gated, stops when LocalCache or the site is paused, and exposes a clear-data control.

These are **early-session estimates**, not official Core Web Vitals field measurements. Later interactions and layout shifts can be missed; daily metrics are arithmetic averages rather than 75th-percentile field data. Review hints are possible contributors to inspect, not diagnoses or repair actions. The insights store currently uses extension local storage without encryption and is excluded from encrypted profile backups; this is disclosed in the dashboard.

## Why there is no transparent cache backend yet

A cache for arbitrary website responses needs control over the request/response lifecycle, cache keys, validators, freshness, redirects, cookies and authorization, `Vary`, content encoding, partial/range responses, service-worker traffic, CORS, opaque responses, streaming, storage quotas, and invalidation. A browser API that can block a URL or modify headers is not a general response-body interception API.

### Browser capability assessment

| Target | Relevant extension capability | LocalCache decision |
|---|---|---|
| Chrome / Edge / Brave / Vivaldi | Manifest V3 `declarativeNetRequest` expresses browser-managed block, redirect, upgrade and header-modification rules. It does not expose a general response-body stream to the extension. | Keep DNR for protection. Do not claim a transparent extension response cache or synthesize page responses with header rules. |
| Firefox Desktop / Android | `webRequest.filterResponseData()` exposes a response stream that can be observed or modified. It requires `webRequest`, `webRequestBlocking`, host permissions and, for MV3, `webRequestFilterResponse`. | Technically distinct from Chromium/Safari. A future Firefox-only experiment would need a separately reviewed design, broad-permission justification, careful stream pass-through/failure handling and browser testing. It is not a shared cache backend and is not enabled in this release. |
| Safari macOS / iOS | Safari Web Extensions provide declarative content blocking through DNR, alongside platform-specific Content Blocker rules. | Use declarative protection only. No general response-body stream/cache adapter is included. iOS packaging also requires the containing app and Xcode workflow. |
| Opera / Opera GX | The current package uses its explicit Opera adapter and does not implement a response-body stream cache. Exact API capabilities remain separately version- and platform-dependent. | Do not infer cache capability from Chromium ancestry or an archive being generated. No cache adapter is enabled. |

## Why CacheStorage alone does not solve this

The Cache API / CacheStorage stores requests and responses that application or worker code explicitly manages. It is useful for an extension's own resources or a service worker that controls its own origin and deliberately routes requests through its cache. It does not independently intercept and replace arbitrary third-party page requests across unrelated origins. Adding CacheStorage without a supported interception path would create a settings switch that appears to enable caching but cannot do the promised work.

## Explicitly rejected shortcuts

- Monkey-patching page `fetch` or `XMLHttpRequest` from the isolated content-script world and describing it as network interception.
- Injecting broad MAIN-world wrappers or replacing website response bodies without a per-browser, per-origin compatibility design.
- Replaying cached HTML or scripts across authentication, payment, identity, healthcare, tax, or other sensitive workflows.
- Treating a redirect or response-header rewrite as a cached response.
- Enabling stale fallback without a correct cacheability policy, validator handling, and explicit exclusions.

These approaches could break signed URLs, dynamic applications, session state, service workers, integrity checks, uploads, streaming, or payment flows.

## Next safe implementation path

1. Keep current observation and review hints read-only.
2. Specify a cache policy model independently of browser APIs: eligible methods/status codes, request/response directives, validator semantics, `Vary`, credentials, range handling, size ceilings, quota eviction, sensitive workflow exclusions, and explicit per-site bypass.
3. Prototype response-stream capability only in a disposable Firefox profile, behind a feature flag, and compare browser network results against a no-cache control.
4. Do not activate a browser adapter until correctness tests cover cache hit/miss, revalidation, redirects, authentication, ranges, cross-origin requests, service workers, eviction, and failure fallback.
5. Ship a browser-specific capability label when a browser cannot implement a feature safely; never silently pretend that all targets have parity.

## Official references

- Chrome Declarative Net Request API: https://developer.chrome.com/docs/extensions/reference/api/declarativeNetRequest
- Chrome migration from blocking webRequest to DNR: https://developer.chrome.com/docs/extensions/develop/migrate/blocking-web-requests
- Mozilla `webRequest.filterResponseData()`: https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/webRequest/filterResponseData
- Mozilla `webRequest.StreamFilter`: https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/webRequest/StreamFilter
- Apple Safari Web Extension content blocking: https://developer.apple.com/documentation/safariservices/blocking-content-with-your-safari-web-extension
- MDN CacheStorage: https://developer.mozilla.org/en-US/docs/Web/API/CacheStorage
