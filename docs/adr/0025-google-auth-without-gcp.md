# 0025. Google Sheets without a GCP project

- Status: accepted
- Source: spike S5, issue #301; the bridge, read-only, accepted by the maintainer on 2026-12-23
- Date: 2026-12-15, rewritten with the spike's evidence on 2026-12-23

## Context

The `google-sheets` connector's baseline authentication is a service account, as the predecessor uses: the user creates a Google Cloud project, enables the Sheets API, creates a service account, downloads its key and shares the sheet with the account's address. Every step is reasonable for a developer and a wall for most household users. Google has made it higher: an organization created after 3 May 2024 cannot create service account keys until an administrator lifts a policy ([secure-by-default constraints](https://docs.cloud.google.com/organization-policy/manage-baseline-constraints)). The page does not say what happens to a project outside any organization, which is what a consumer account creates.

An alternative is an **Apps Script bridge**: a small script bound to the user's sheet, deployed as a web app, that answers Tansu's requests. It needs no Cloud project: the user pastes a script, deploys it, and pastes its address into Tansu.

## Evidence

Read in Google's documentation on 2026-12-23. Nothing was run: the development container has no Google account.

**1. Quotas: enough.** For a consumer account ([quotas](https://developers.google.com/apps-script/guides/services/quotas)): 6 minutes per execution, 30 simultaneous executions per user. An hourly sync is one or two executions an hour. The daily limits on URL fetches (20,000) and on triggers (90 minutes) do not apply: the script fetches nothing and has no trigger, because Tansu calls it.

**2. Authentication: a secret in the request's body.** A web app deployed to run as its owner and to answer anyone is a public address ([web apps](https://developers.google.com/apps-script/guides/web)). `doPost(e)` gets the query, the body and its length, but no header, and a query ends up in logs. So the secret goes in the body, over TLS.

| Who | What they can do |
|---|---|
| Knows the address, not the secret | Gets the same refusal every time. Can use up the 30 simultaneous executions, which delays a sync. |
| Can read the script (an editor of the sheet, or whoever makes a copy of it) | Reads a SHA-256 of the secret, which is 256 random bits: not enough to call the bridge. |
| Has the secret and the address | Reads the whole spreadsheet, until the secret is replaced. Writes nothing. |

**3. Latency and size: not measured.** Google states no cold-start time and no limit on the size of an answer in the pages read. What has to be measured is below.

**4. Writes: possible, and rejected.** The script could add protected tabs. Then the address and the secret together would be a way to change the user's sheet from anywhere, and nothing in Google's consent would limit it to Tansu's tabs.

**5. Maintenance: by hand, rarely.** A deployment serves one version of the script. Updating it means pasting the new text and publishing a new version of the same deployment, which keeps its address. Nothing in Tansu can do that for the user.

## Decision

The connector gets a second way in, the bridge, beside the service account. The user picks one for each spreadsheet.

- **It only reads.** Copying Tansu's data out ([ADR 0008](0008-spreadsheets.md), mirror out) stays with the service account.
- **Tansu writes the script**, with the SHA-256 of a secret it made for that spreadsheet. The secret itself never leaves Tansu except in the body of a request to that script. It is stored as the plugin's other secrets are (AR-10), and no page and no export shows it.
- **The script asks for its own spreadsheet and no other** ([`@OnlyCurrentDoc`](https://developers.google.com/apps-script/guides/services/authorization)), and calls nothing that writes. Google has no narrower permission that is also read-only.
- **The address must be `https://script.google.com/macros/s/<id>/exec`.** Google answers with a redirect to a one-time address ([content service](https://developers.google.com/apps-script/guides/content)): the client follows one, only to `script.googleusercontent.com`, and without the secret.
- **The script says its version.** The connector refuses one it does not understand and shows the new text to paste. A change to the script that is not needed to keep reading waits for one that is.
- **Replacing the secret** makes a new script text; the old secret stops working when the user publishes it.

## Still to measure

On a synthetic sheet, before the first release: a tab of 5,000 rows and 6 columns, and one of 50,000.

1. The time of a first call after an hour of silence, and of the one right after it.
2. The size of the answer, and whether it arrives whole.

The bridge is good enough if 5,000 rows arrive within the client's 60 seconds. If 50,000 do not, the script answers in pieces, which is a new version of it.

## Alternatives rejected

- **The service account alone.** It leaves out the users the connector is for.
- **OAuth with a client of Tansu's own.** Both scopes for Sheets are [sensitive](https://developers.google.com/workspace/sheets/api/scopes), so Google would have to verify the app, and every instance has its own address to send the user back to. A project with no central server has neither.
- **A bridge that writes.** See point 4.
- **Publishing the sheet as CSV.** Anyone with the address reads it, and there is no secret to replace.
- **The secret in the script, in clear.** Simpler by one line; whoever once had a copy of the sheet could read it for good.

## Consequences

- The connector's sync code depends on a small "sheet client" interface, not on the Sheets REST API directly.
- The page offers the bridge first, because it needs less. It says that Google will warn about an app it has not verified: the script is the user's own.
- `docs/security-model.md` describes the bridge from the slice that adds it (M7-10).
