# 0011. Local accounts with roles, passkeys and API tokens

- Status: accepted
- Source: founding brief, D11
- Date: 2026-12-15

## Context

A household shares one dataset, but not everyone should change it, and few households run an identity provider. Some users already put their services behind an authenticating proxy (Authelia, Cloudflare Access, Tailscale) and do not want a second login. MCP clients and scripts need non-interactive access.

## Decision

- **First boot** runs a setup wizard that creates the admin and sets the base currency, the locale and the country pack.
- **Roles:** `admin` (everything, plugins and users included), `editor` (data entry), `viewer` (read-only). One shared dataset per instance.
- **Credentials:** password hashed with argon2id, passkeys (WebAuthn), optional TOTP as a second factor, rate-limited login. Sessions are httpOnly cookies, `Secure` when `TANSU_PUBLIC_URL` is https.
- **Trusted-header mode**, off by default: `TANSU_TRUSTED_HEADER` names the header carrying the user, `TANSU_TRUSTED_PROXIES` lists the CIDRs allowed to set it. The header is ignored from any other address.
- **Writes** require `Content-Type: application/json` and, when the browser sends it, `Sec-Fetch-Site: same-origin`. A strict CSP serves plugin bundles same-origin and allows no inline script without a hash.
- **API tokens** per user, hashed at rest, scoped (read-only in v1), used by `/mcp` and scripts.
- **Password hashing goes through an adapter.** Node 26 ships argon2id in `node:crypto`; Web Crypto has no stable argon2, so the core defines the interface and `packages/adapter-node` implements it ([ADR 0001](0001-runtime.md)).

## Alternatives rejected

- **No authentication, rely on a proxy** (the predecessor's model behind Cloudflare Access). Safe for an expert, an unsafe default for a household that runs a container on its LAN.
- **OIDC only.** Requires an identity provider that most households do not have. It can come later as an additional method.
- **A single user.** Households share finances; per-person roles and tokens matter.

## Consequences

- Every change to authentication, sessions, passkeys, tokens or hashing needs a human merge.
- The trusted-header mode is a sharp tool: misconfigured, it lets anyone on the network be anyone. The settings page shows the effective configuration, and the docs explain the CIDR check.
- Account recovery for a lost admin password is a CLI command run inside the container, which only someone with host access can do.
