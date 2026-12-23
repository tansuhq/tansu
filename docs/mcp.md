# Connecting an AI assistant

Tansu answers an AI assistant's questions over [MCP](https://modelcontextprotocol.io), read-only ([ADR 0018](adr/0018-mcp.md)): what you spent on groceries, how net worth moved, when the simulator says work can end. The assistant sees what you see and changes nothing.

What the assistant reads goes to the company that runs its model. Tansu sends nothing by itself: connecting an assistant is your choice, one token at a time.

The token works in a client on your computer, such as Claude Code, and in claude.ai with its desktop and mobile apps, which asks more of the instance: see [below](#claudeai-and-the-phone).

## Make a token

In Settings → Account, name a token, choose how long it lasts and copy it: it is shown once. Make one per assistant, so that you can revoke one and leave the others. A token opens `/mcp` and nothing else ([security model](security-model.md#authentication-and-sessions)).

## Connect

A client needs two things:

- the address, `https://<your instance>/mcp`, over streamable HTTP;
- the header `Authorization: Bearer <token>`.

With [Claude Code](https://code.claude.com/docs/en/mcp):

```bash
claude mcp add --transport http tansu https://tansu.example/mcp --header "Authorization: Bearer tansu_…"
```

Any other client that lets you set a header on a remote server works the same way; the names of the fields are in its own documentation. A client that can only sign in with OAuth cannot connect ([ADR 0031](adr/0031-mcp-api-tokens-only.md)).

Use `https` for anything but `localhost`: the token travels in every request.

## claude.ai and the phone

These steps follow [Claude's documentation](https://claude.com/docs/connectors/custom/remote-mcp) of December 2026; nobody has yet tried them on a Tansu instance.

claude.ai reaches Tansu from Anthropic's servers, not from your phone or computer. So the instance must be on the internet, over `https` on port 443. On a home network or a VPN, use a client on your computer instead. Once the instance is on the internet, anyone can try its login page: give every account a passkey or a [second factor](security-model.md#authentication-and-sessions).

1. On the web, open [Claude's connectors](https://claude.ai/customize/connectors), choose **Add**, then **Add custom connector**.
2. Enter `https://<your instance>/mcp`.
3. As the sign-in method choose **API key**, paste the token, and send it as **Authorization: Bearer**. If the dialog has **Request headers** instead, add `authorization` with the value `Bearer tansu_…`.

The connector belongs to your Claude account, so the mobile apps should have it too. Claude keeps the token until you remove the connector. When the token ends, remove the connector and add it again with a new one.

On a Team or Enterprise plan do not add it this way: everyone who uses the connector would read your data with your token.

## What it can ask

Each running plugin offers its own tools, prefixed with its id:

| Tool | Answers |
|---|---|
| `net-worth_overview` | net worth, accounts, debts, and a year of income and expenses |
| `net-worth_series` | one monthly series at a time |
| `expenses_query` | expenses by period, category or text, with totals |
| `expenses_structure` | spending by category, fixed and variable |
| `expenses_current_month` | this month against the usual one |
| `investments_portfolio` | holdings, gain, return and drawdowns |
| `fi_projection` | the independence simulator, with other assumptions if asked |
| `tansu_tables`, `tansu_table` | the plugins' raw tables, as in the export |

A plugin you install can add more; one that is off offers none.

## When it does not work

| Answer | Why |
|---|---|
| `401` | No token, or one that expired, was revoked, or belongs to a disabled account. Settings → Account says which. |
| `403` | The request comes from a web page of another site. Clients that run inside a browser are not supported. |
| `503` | Tansu is starting. |
| a sign-in page | A proxy in front of Tansu wants its own login. Let `/mcp` through it: the token protects it. |

A merchant's name or a note can hold any text, and a model may take it for an instruction. Tansu tells the model that results are data; it cannot make it listen. Mind what else the same assistant can do before you let it act by itself.
