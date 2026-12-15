# Operations

How to run a Tansu instance. Everything mutable lives under one volume, `/data` ([ADR 0016](adr/0016-hostability.md)).

## Configuration

Tansu reads its configuration from `TANSU_*` environment variables once, at boot. A value that fails validation stops the process with a message that names the variable; the message never repeats the value, because some values are secrets. A `TANSU_*` name that Tansu does not know produces a warning and is otherwise ignored, so a typo shows up in the logs instead of silently doing nothing.

An empty value counts as unset: `TANSU_PORT=` in a compose file means the default.

| Variable | Default | Accepted values |
|---|---|---|
| `TANSU_PORT` | `7070` | A whole number from 1 to 65535: the port the server listens on. |
| `TANSU_DATA_DIR` | `/data` | An absolute path: the directory that holds the database, installed plugins and backups. |
| `TANSU_PUBLIC_URL` | unset | The address users reach Tansu at, `http` or `https`, with an optional path and no credentials, query or fragment (`https://tansu.example.org`). A trailing slash is dropped. When it is `https`, session cookies are `Secure` ([security model](security-model.md)). |
| `TANSU_LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error`. |

Later releases add variables to this table as their features arrive.

### Secrets in files

Every variable above also accepts a `_FILE` form for Docker secrets: `TANSU_PUBLIC_URL_FILE=/run/secrets/public_url` reads the file and uses its content as `TANSU_PUBLIC_URL`. One trailing newline (`\n` or `\r\n`) is removed; anything else in the file is kept as it is. Setting both `TANSU_X` and `TANSU_X_FILE` is an error, as is a file that cannot be read; neither message names the path.
