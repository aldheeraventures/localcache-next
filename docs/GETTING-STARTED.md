# Getting started

## Requirements

- Node.js 20 or newer.
- A supported browser with extension developer mode enabled.

## Build LocalCache Next

Clone the repository and run the verification and build commands:

```sh
git clone https://github.com/aldheeraventures/localcache-next.git
cd localcache-next
npm run verify
npm run build
```

The generated browser packages are placed under `dist/`. Select the package built for your browser.

## Install an unpacked build

1. Open your browser's extensions page.
2. Enable its extension developer mode.
3. Choose the option to load an unpacked extension.
4. Select the appropriate browser package generated under `dist/`.
5. Review the requested permissions before granting them.

Browser installation procedures and API capabilities differ. Safari builds require the appropriate Apple app packaging workflow.

## Report a problem

Use the repository's issue tracker for reproducible bugs and user-facing feature requests. Include your browser and version, operating system, steps to reproduce, expected behavior and actual behavior. Remove passwords, tokens, cookies and private browsing data before sharing diagnostic information.
