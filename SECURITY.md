# Security Policy

**[Report a vulnerability privately](https://github.com/waiting-here/NonbiriAPI/security/advisories/new).** For help with an account or a non-security bug, use [Support](SUPPORT.md).

## Supported versions

Only the latest published release and the current development branch are expected to receive security fixes. Older builds may contain known security issues or require an explicit database upgrade; follow the documented compatibility boundary and preserve a complete matching recovery set before changing versions.

## Reporting a vulnerability

Please do not disclose an unpatched vulnerability in a public issue, discussion, log, screenshot, or pull request.

If the private reporting form is unavailable, use a private maintainer channel from the repository profile. Keep vulnerability details private. Leave out live credentials, caller keys, master keys, production databases and personal data.

Include what you know. Sample values are sufficient.

- affected commit or release;
- deployment shape and relevant configuration category, without secret values;
- a minimal reproduction or safe proof of concept;
- impact, prerequisites, and whether data or credentials may be exposed;
- a proposed mitigation, if known.

Maintainers should acknowledge a report, reproduce it in an isolated environment, assess severity, prepare a fix and regression test, and coordinate disclosure with the reporter. Response times depend on maintainer availability.

## Deployment security baseline

For a new site, follow [first-run setup](docs/first-run-setup.md). For an existing site, review [deployment and recovery](docs/deployment.md) before changing versions. In both cases, follow these practices.

- run the service as a dedicated unprivileged account;
- keep `admin.env`, the master-key file, database, backups, and logs out of the Git working tree;
- use TLS at the public reverse proxy and configure only its actual addresses in `NONBIRI_TRUSTED_PROXY_CIDRS`;
- expose the administrator host separately and restrict it at the network or identity-provider layer where possible;
- use unique administrator credentials and rotate caller/upstream keys after suspected exposure;
- verify backups and test restoration before upgrades;
- avoid putting secrets in URLs, notes, issue text, shell history, or diagnostic output.

A passing test suite does not establish the security of every deployment, reverse proxy, upstream provider or operational process.
