# LocalCache Next

LocalCache Next is a local-first browser extension built to help make everyday browsing cleaner, safer and more manageable.

## Features

- Network protection against advertising, tracking and cryptominer-related requests.
- Popup protection with site-specific allow and block controls.
- Local learning and encrypted local data storage.
- Download management with queue recovery and file-integrity checks.
- Browser-specific builds designed around each browser's available extension APIs.

Browser capabilities and installation steps vary by browser and platform. Use the package intended for your browser and review its permission prompts before installing.

## Build from source

Requirements: Node.js 20 or newer.

```sh
git clone https://github.com/aldheeraventures/localcache-next.git
cd localcache-next
npm run verify
npm run build
```

Generated browser packages are written under `dist/`. Load the appropriate unpacked package using your browser's extension developer mode.

## Contributing

Improvements are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md) and submit proposed changes to this repository.

## License

LocalCache Next is licensed under the [GNU General Public License v3.0 or later](LICENSE) (GPL-3.0-or-later). You are free to use, study, modify and share the software under its terms. See the [licensing guide](docs/LICENSING.md).

The license does not grant rights to use the project's name or logos to imply official endorsement.
