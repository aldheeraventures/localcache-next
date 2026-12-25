# LocalCache Next

LocalCache Next is the next-generation, local-first browser extension project.

This repository is the **canonical engineering source repository**. Internal architecture decisions, development history, security research, test evidence and release records remain in the team's Notion workspace. This repository is for extension source code, build automation, contribution guidance and public-facing documentation.

## Current source baseline

This branch contains the LocalCache Next 1.0.1 permission-driven activation milestone. It is an acceptance build, not a claim of production readiness or browser-runtime certification.

The first-run dashboard requests the optional permissions declared by the selected browser package in one combined permission flow. Each implemented capability activates automatically when its full permission and API requirements are met. Partial grants activate only eligible capabilities; permission revocation stops only dependent services, and restored grants trigger reconciliation. The toolbar popup does not issue a separate permission request.

Implemented in this source baseline: packaged network protection, conservative popup controls, reviewed custom filter sources, encrypted local learning and profile portability, and the persistent download workflow with strict exact-click and transfer-safety gates. The Performance and Website Health foundation now provides local, privacy-bounded early-session metrics, coarse resource-type counts, allowlisted technology fingerprints and review hints. Website Health also includes a manual, exact-host custom CSS editor with current-tab preview, save/apply, preview undo and removal. Custom CSS is stored locally without encryption and is excluded from profile backups. Users retain policy controls such as the master pause, site exclusions, protection scope, popup Off mode, filter-source review and individual download actions.

Still not implemented: transparent website response caching/revalidation, adaptive page rewriting or automatic performance optimization, predictive DNS, full-lifetime/field Core Web Vitals measurement, root-cause website diagnosis, automated repair recipes and repair-history/undo workflows, query cleaning, complete cosmetic/scriptlet filtering and learning-driven automatic enforcement. The custom CSS editor is manual and reversible at the site level; it is not an automatic repair engine. These are not represented as working features. The cache decision and per-browser API limitations are documented in `docs/PERFORMANCE-CACHE-CAPABILITY.md`.

The permission flow, APIs and packages still require independent real-browser acceptance in each target browser. Passing automated tests and package checks does not certify runtime behavior.

## Development

Requires Node.js 20 or newer. Run `npm run verify` to perform static checks, automated tests and browser-target builds. Generated `dist/` output is not committed.

## Documentation

- Public installation and user documentation lives in `docs/`.
- Performance/cache API limitations and the safe implementation path: `docs/PERFORMANCE-CACHE-CAPABILITY.md`.
- Internal engineering decisions, development logs, security research and test evidence remain in Notion.

## Licensing

No open-source license has been declared. Public visibility does not grant permission to reuse, modify or redistribute this project.
