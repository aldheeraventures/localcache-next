# Security policy

LocalCache Ad Blocker protects browser requests through packaged declarative rules and applies reviewed CSS element-hiding selectors. It does not download executable code or filter data at runtime.

## Reporting vulnerabilities

Do not publish exploitable details in a public issue. Use GitHub's private vulnerability reporting feature when it is available. If private reporting is unavailable, contact the repository maintainer through GitHub and request a private reporting channel.

Do not include passwords, session cookies, access tokens, private URLs, personal browsing data or other secrets in a report.

Include the affected extension version, browser version, operating system, impact, and concise reproduction steps.

## Security boundaries

- Filter lists are untrusted data and are parsed with size, line and rule limits.
- Unsupported filter options are skipped and disclosed in compiler metadata.
- Cosmetic selectors are constrained and validated by browser CSS selector support before injection.
- No remote executable code, external runtime requests, telemetry, or cloud storage is included.
- Dynamic rule cleanup is restricted to ID ranges used by earlier LocalCache builds.
