# Security Policy

## Supported Versions

| Version | Supported |
| --- | --- |
| 2.x | :white_check_mark: |
| 1.x | Critical security fixes through 2026-10-25 while users migrate to v2 |
| < 1.0 | :x: |

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues.**

Instead, email us at **security@asfgroup.org** with:

1. A description of the vulnerability
2. Steps to reproduce (if applicable)
3. Affected versions
4. Any potential impact assessment

We will acknowledge your report within **48 hours** and aim to provide a fix within **7 days** for critical issues.

## Scope

Junban is a local-first desktop application. The primary security concerns are:

- **Plugin trust boundaries** — community plugins are trusted local code unless and until process/OS isolation exists
- **Data integrity** — task data must not be corrupted or lost
- **Supply chain** — dependencies are audited and pinned; release publication is guarded but GitHub's non-atomic draft-to-publish authorization limitation still requires externally restricted release access and immutable releases/tags
- **API credential storage** — provider tokens use `enc:v2` local encryption helpers, not a guarantee against malware or an attacker who can read both the database and local key material
- **Local API exposure** — every protected standalone/source-run API request requires an explicit operator-configured `API_TOKEN`; no socket/Host/origin/proxy metadata or cookie endpoint can bootstrap credentials, and non-loopback binds additionally require Host validation

For the full threat model, plugin trust model, local API posture, and dependency posture, see [docs/guides/SECURITY.md](../docs/guides/SECURITY.md).

## Disclosure Policy

We follow coordinated disclosure. We ask that you give us reasonable time to address the issue before any public disclosure.
