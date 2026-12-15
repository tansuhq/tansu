# Security policy

## Reporting a vulnerability

Report vulnerabilities privately through GitHub: **Security → Report a vulnerability** on this repository. Do not open a public issue, and do not include real financial data in the report; a reproduction on synthetic data is enough.

You will get an acknowledgement within seven days. Tansu is maintained by one person in their spare time, so a fix may take longer than that; the advisory will say what was fixed, in which version, and who reported it, unless you prefer to stay anonymous.

## Supported versions

Tansu is pre-alpha and has no release yet. Once it has, only the latest minor release receives security fixes.

## What counts

Tansu runs on the user's own hardware and holds their financial data, so the security model ([docs/security-model.md](docs/security-model.md)) starts from these facts:

- **An installed plugin is trusted code.** It runs in the server process with the core's privileges and can read the whole database. A plugin that misbehaves after an admin installed it is not a vulnerability in Tansu; the install dialog says this plainly. A way to install, load or upgrade a plugin *without* an admin's action is a vulnerability.
- **In scope:** authentication and session handling, passkeys and TOTP, API tokens, the trusted-header mode, cross-site request forgery, the content security policy, path traversal in plugin or file serving, the install and safe-mode pipeline, backup and restore, the redaction of the diagnostics bundle, and anything that sends user data off the instance.
- **Out of scope:** attacks that need an admin account or shell access to the host, a missing rate limit on a non-authentication endpoint, and findings that apply only to a Tansu instance exposed to the internet without TLS.

## Supply chain

Workflow actions are pinned by commit SHA, workflows get the minimum token permissions, and runtime plugin installs run `npm` with `--ignore-scripts` against a lockfile kept in the data volume. The details are in [ADR 0022](docs/adr/0022-runtime-plugin-install.md).
