# Contributing to LocalCache Next

Thank you for helping improve LocalCache Next.

## Where to contribute

The official project repository is:

https://github.com/aldheeraventures/localcache-next

All accepted source changes are reviewed and integrated into this repository. Contributors with write access should create a topic branch here and open a pull request to `main`. Other contributors can propose changes by opening a pull request against this repository.

Please do not publish a separate project claiming to be the official LocalCache Next codebase.

## License and contribution rights

LocalCache Next is licensed under **GPL-3.0-or-later**.

By submitting a contribution, you confirm that you have the right to submit it and agree that it may be distributed under GPL-3.0-or-later as part of the project. You retain copyright in your original work.

Do not submit copied code, filter lists, data, fonts, icons or other assets unless their origin and license are known and compatible. Preserve required third-party notices. Do not include credentials, access tokens, private data or personal browsing information.

## Development setup

Requirements: Node.js 20 or newer.

```sh
npm run verify
```

Do not commit generated `dist/` output.

## Code and tests

- Keep changes focused and explain their user-visible effect.
- Add or update tests for behavior changes.
- Document changes to permissions and browser-specific behavior.
- Preserve safe fallbacks and site-specific user controls.
- Include migration and backup-compatibility tests when changing persistent data.
- State which browsers you actually tested. A successful build does not prove runtime compatibility.

## Pull requests

- Target `main` in this repository.
- Describe the problem, the proposed change and any user impact.
- Include test results and relevant screenshots when useful.
- Identify any new dependencies and third-party assets with their licenses.
- Respond to review feedback and keep the pull request focused.
