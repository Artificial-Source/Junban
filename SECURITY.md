# Security Policy

## Supported versions

This repository has no production release yet. Include the exact commit or package when reporting an issue; fixes may be developed on a work branch before reaching the default branch.

## Reporting a vulnerability

Please report security issues privately through GitHub Security Advisories for this repository, or by contacting the maintainers through the organization contact channel on GitHub.

Include:

- a clear description of the issue and impact;
- reproduction steps or proof of concept when possible;
- affected commit, branch, or package when known.

Do not open a public issue for unfixed vulnerabilities.

## Project security posture

- All shipped backend and integration runtime code is Rust.
- Node is used for development, verification and optional TypeScript plugin builds, never as a shipped runtime.
- SQLite is the sole live database.
- Hosted Junban binds to loopback by default and checks exact Host values. Health, recovery status and static app files are public; other application API calls require authentication.
- Plugins are capability-limited portable packages; unrestricted native plugin loading is out of scope.
- Optional AI, voice, and plugin subsystems must not initialize by default when unused.

Canonical detail lives in [`docs/security.md`](docs/security.md).
