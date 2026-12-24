# LocalCache Next

LocalCache Next is the next-generation, local-first browser extension project.

This repository is the **canonical engineering source repository**. Internal architecture decisions, development history, security research, test evidence and release records remain in the team's Notion workspace. This repository is for extension source code, build automation, contribution guidance and public-facing documentation.

## Current source baseline

This branch contains the LocalCache Next 1.0.1 permission-driven activation milestone. It is an acceptance build, not a claim of production readiness or browser-runtime certification.

The first-run dashboard requests the optional permissions declared by the selected browser package in one combined permission flow. Each implemented capability activates automatically when its full permission and API requirements are met. Partial grants activate only eligible capabilities; permission revocation stops only dependent services, and restored grants trigger reconciliation. The toolbar popup does not issue a separate permission request.

Implemented in this source baseline: packaged network protection, conservative popup controls, reviewed custom filter sources, encrypted local learning and profile portability, and the persistent download workflow with strict exact-click and transfer-safety gates. Users retain policy controls such as the master pause, site exclusions, protection scope, popup Off mode, filter-source review and individual download actions.

Not included in 1.0.1: smart response caching/revalidation, adaptive page optimization, predictive DNS, performance/Core Web Vitals measurement, technology profiling, website error diagnosis, reversible page repair/custom CSS/undo, query cleaning, complete cosmetic/scriptlet filtering and learning-driven automatic enforcement. These are not presented as working screens or features in this release.

The permission flow, APIs and packages still require independent real-browser acceptance in each target browser. Passing automated tests and package checks does not certify runtime behavior.

## Development

Requires Node.js 20 or newer. Run `npm run verify` to perform static checks, automated tests and browser-target builds. Generated `dist/` output is not committed.

## Documentation

- Public installation and user documentation lives in `docs/`.
- Internal engineering decisions, development logs, security research and test evidence remain in Notion.

## Licensing

No open-source license has been declared. Public visibility does not grant permission to reuse, modify or redistribute this project.
