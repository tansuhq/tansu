# 0031. Assistants use API tokens; Tansu has no OAuth server

- Status: accepted
- Source: the maintainer, on 2026-12-23, after issue #333; supersedes [0030](0030-mcp-sign-in.md)
- Date: 2026-12-23

## Context

[ADR 0030](0030-mcp-sign-in.md) gave Tansu an OAuth server for one reason: that claude.ai and its mobile apps connect to a server only by signing in, a fixed header there being a beta for some organizations. That was wrong. [Claude's documentation](https://claude.com/docs/connectors/building/authentication.md), read again the same day, lists a fixed credential in a request header for custom connectors on every plan, the free one included, and says that the web, the desktop and the mobile apps share one authentication.

So the API tokens of [ADR 0011](0011-users-and-auth.md), which `/mcp` already takes, should be enough. This is what the documentation says; nobody has connected the real claude.ai to an instance yet.

The OAuth server was written and tested, and never merged. It added about 900 lines to authentication, three tables, a consent page that phishing would aim at, and a new kind of outbound request.

## Decision

`/mcp` opens with an API token, and with nothing else. Tansu is not an OAuth server. `docs/mcp.md` says how to enter a token in claude.ai.

## Alternatives rejected

- **OAuth beside the tokens.** The user would paste no secret, and a stolen access token would last an hour. For a household that connects an assistant or two, that does not pay for the code above, in the part of the product where a mistake costs most.

## Consequences

- The assistant's provider keeps a token that lasts as long as the user chose. Whoever takes it reads that user's data until it ends or is revoked: read only, and only through `/mcp`.
- When a token ends, the user makes a new one and adds the connector again: Claude does not let its credentials be edited.
- An assistant that takes no header cannot connect. If one that people here use needs OAuth, a new record can take ADR 0030's design up again.
- The instance must still be on the internet for claude.ai, because the requests come from Anthropic's servers.
