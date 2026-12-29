# Contributing to LocalCache Ad Blocker

The canonical repository is:

https://github.com/aldheeraventures/localcache-next

Create a topic branch and open a pull request. Keep changes limited to ad/tracker protection, its filter compiler, local user controls, security, accessibility, packaging or documentation.

## Development

Requirements: Node.js 20 or newer. There are no runtime npm dependencies.

~~~sh
npm test
npm run compile:filters
npm run build
~~~

npm run compile:filters rebuilds generated assets from the pinned text sources in third_party/easylist/. Do not silently add an external filter URL or live network updater. Any source-list revision must include provenance, licence review, attribution, file hashes/revision, compiler compatibility report, and regenerated assets.

## Security and privacy

- Keep request and page data inside the browser.
- Do not add analytics, browsing-history collection, remote code, or unneeded endpoints.
- Keep permissions minimal and document every permission change.
- Treat filter contents and imported settings as untrusted input.
- Do not inject CSS or scripts beyond the reviewed cosmetic-filter engine.
- Add tests for rule parsing, exceptions, unsupported syntax, settings and packaging.
- State clearly which browsers were tested. A successful build alone is not browser certification.

## Third-party assets

Preserve the complete provenance and licence notice for filter lists, code, icons and other assets. Do not copy lists from a source whose redistribution terms are unclear. Preserve the upstream authors' names and homepage links.

## Pull requests

Target main. Include the user-visible change, security/privacy impact, exact commands run, test counts, browser matrix and known limitations. Do not claim a browser-store approval or release unless it has actually happened.
