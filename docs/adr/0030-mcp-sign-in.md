# 0030. An assistant signs in through Tansu's own OAuth server

- Status: superseded by [0031](0031-mcp-api-tokens-only.md)
- Source: issue #333; the maintainer asked for claude.ai and the phone on 2026-12-23
- Date: 2026-12-23

## Context

`/mcp` opens with an API token in a header ([ADR 0011](0011-users-and-auth.md), [ADR 0018](0018-mcp.md)). That serves clients on a computer, such as Claude Code. claude.ai, its desktop and its mobile apps connect to a server a user adds only by signing in with OAuth; a fixed header there is a beta for some organizations ([Claude's documentation](https://claude.com/docs/connectors/building/authentication.md), read on 2026-12-23).

What the [MCP specification of 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization) and Claude ask of the server:

- metadata that says who issues tokens (RFC 9728, RFC 8414), reached from a `401`;
- the authorization code flow with PKCE, S256;
- a way for a client nobody registered to say who it is: a **metadata document**, where the client's id is an `https` address that holds its name and its redirect addresses, or **dynamic registration**, which the specification now calls deprecated. Claude does both and prefers the first;
- refresh tokens that change at every use, for clients that hold no secret.

## Decision

**Tansu is its own authorization server, for `/mcp` alone.** It is on when `TANSU_PUBLIC_URL` is `https`, and answers `404` otherwise. API tokens stay as they are.

**Who the client is: a metadata document, and nothing else.** Tansu fetches the document from the address the client gives, and only when a signed-in user opens the consent page. The fetch takes `https` on port 443 and a host name that does not resolve to a private address, follows no redirect, sends nothing about the instance, and stops at 5 seconds and 64 KiB. This is a third source of outbound traffic beside the two of [ADR 0015](0015-privacy.md), started by a user who is connecting that very client.

**What the user sees.** A page of the shell, behind Tansu's normal sign-in, passkey and second factor included. It names the client by the host of its address, shows the host the answer goes to, and says that the client will read everything the user can see. It warns when the answer goes to a program on the user's computer, since any program there could be the one asking. It asks every time. Approving is a write like any other: JSON, same origin.

**What comes out.**

| | Lasts | Notes |
|---|---|---|
| Code | 60 seconds, once | bound to the client, the redirect address, the PKCE challenge, the resource and the user; used twice, it ends the connection |
| Access token | 1 hour | scope `mcp:read`, only for this instance's `/mcp`; nothing under `/api` |
| Refresh token | 90 days from its last use | replaced at each use; an old one coming back ends the connection, unless it was replaced less than a minute before, when it is only refused |

All are 256 random bits, stored as hashes. A connection has its user's role at each request, stops while the user is disabled, and ends when the user revokes it or their password is reset, as API tokens do.

**Redirect addresses match exactly**, except the port of `localhost` and `127.0.0.1`, which changes at every run of a program (RFC 8252).

**No library.** The server is four endpoints over the hashing, the sessions and the limits the core has. The MCP SDK we use has none for this part, and the general ones bring a storage model and features, such as client secrets and identity tokens, that would have to be turned off.

## Alternatives rejected

- **Dynamic registration**, alone or as well. It needs no outbound request, but anyone who reaches the instance can write rows to its database, Claude registers a new client at each connection, and the name on the consent page is whatever the client says. A document's address at least proves a domain.
- **An external identity provider.** [ADR 0011](0011-users-and-auth.md) rejected it as a requirement: most households have none.
- **A token in the address**, such as `/mcp?token=…`. It would work with claude.ai at once, and end up in logs, proxies and histories. The specification forbids it.
- **API tokens only.** No access from the phone, which is where the question about last month's spending comes up.
- **Remembering the consent.** One click less, for an approval that happens once in months.

## Consequences

- **The instance must be reachable from the internet** for claude.ai: the requests come from Anthropic's servers (`160.79.104.0/21` today), not from the user's phone. An instance on a home network or a VPN keeps to API tokens. Exposing one is the user's choice, and `docs/mcp.md` says what it means.
- Behind an authenticating proxy, `/mcp`, `/oauth/token` and `/.well-known/oauth-*` go through without its login; the consent page stays behind it.
- A client that knows only dynamic registration cannot sign in. It can use an API token if it can send a header.
- The consent page is where phishing would aim: a link can open it with any client's address. The page, not the user's memory, has to say who is asking.
- Every change here needs a human merge, like the rest of authentication.
