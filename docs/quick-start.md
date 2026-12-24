# Quick start

From nothing to a first expense, then the four things an owner does later: upgrade, go back, restore, move. You need Docker, on amd64 or arm64, and 512 MB of free memory.

> The image is published with version 1.0.0. Until then, build it from a clone and give it the same name: `docker build -f apps/server/Dockerfile -t ghcr.io/tansuhq/tansu:1 .`

## Start it

To look around on your own machine:

```bash
docker run -d --name tansu --init --restart unless-stopped \
  -p 127.0.0.1:7070:7070 -v tansu-data:/data ghcr.io/tansuhq/tansu:1
```

Open <http://localhost:7070>. Everything Tansu writes is in the volume `tansu-data`.

To keep it, use Compose. Save this as `compose.yaml` in a folder of its own and run `docker compose up -d`:

```yaml
name: tansu
services:
  tansu:
    image: ghcr.io/tansuhq/tansu:1
    container_name: tansu
    init: true
    restart: unless-stopped
    ports:
      - "127.0.0.1:7070:7070"
    volumes:
      - tansu-data:/data
volumes:
  tansu-data:
    name: tansu-data
```

The tag `1` follows every release that keeps your data and plugins working. [All the settings](operations.md#configuration) are optional.

## First steps

1. **Setup.** Tansu asks for the administrator's username and a password of at least 15 characters, the base currency, the language, the number format and the time zone. Choose the currency and the time zone with care: this version does not change them afterwards.
2. **A first expense.** Expenses → Expense log → Add an expense: a date, an amount, a category. A new instance has twelve categories, which you can rename or remove under Expenses → Categories.
3. **What repeats.** Rent and subscriptions go in Expenses → Recurring, and write themselves on their day.
4. **What you own.** Net worth → Accounts, then a balance a month under Balances. Loans go in Debts, shares and funds in Investments.
5. **From a file or a sheet.** Import a file reads the CSV your bank gives you, after a preview; Google Sheets reads a spreadsheet you already keep.
6. **Other people.** Settings → Users → Create invite link. An editor enters data, a viewer only reads.

Then set Home up with Arrange, and turn automatic backups on in Settings → Backups: they are off until you choose every day, week or month. Without them, Tansu copies its database only before a plugin change or an upgrade. The copies stay on the same disk; [have them copied to another one](operations.md#a-second-folder).

## Reach it from other devices, with TLS

Passwords, passkeys and the installable app need `https`. This `compose.yaml` puts [Caddy](https://caddyserver.com) in front, which gets the certificate by itself. It needs a name that points to this machine, and ports 80 and 443 open to the internet:

```yaml
name: tansu
services:
  tansu:
    image: ghcr.io/tansuhq/tansu:1
    container_name: tansu
    init: true
    restart: unless-stopped
    volumes:
      - tansu-data:/data
    environment:
      TANSU_PUBLIC_URL: https://tansu.example.org
      TANSU_TRUSTED_PROXIES: 172.30.70.0/24
      TANSU_SETUP_CODE: ${TANSU_SETUP_CODE:-}
  caddy:
    image: caddy:2-alpine
    restart: unless-stopped
    command: caddy reverse-proxy --from tansu.example.org --to tansu:7070
    ports:
      - "80:80"
      - "443:443"
    volumes:
      - caddy-data:/data
networks:
  default:
    ipam:
      config:
        - subnet: 172.30.70.0/24
volumes:
  tansu-data:
    name: tansu-data
  caddy-data:
```

Put your name in place of `tansu.example.org`, in both lines. On a new instance, start it with a setup code, so that nobody else who finds the address can become the administrator first:

```bash
echo "TANSU_SETUP_CODE=$(openssl rand -hex 16)" > .env && cat .env && docker compose up -d
```

Setup asks for that code once. Tansu publishes no port here: only Caddy reaches it. Behind another proxy, read [what it must pass on](operations.md#behind-a-reverse-proxy). For a household that does not want Tansu on the internet at all, a VPN such as WireGuard or Tailscale to the machine does the same with nothing open.

## Upgrade

```bash
docker compose pull && docker compose up -d
```

Tansu takes a backup, updates the database and starts, in a few seconds. Settings → Instance says when a new version is out. Plugins you installed stay; one that does not support the new version is switched off and says so in Settings → Plugins.

To choose the moment yourself, name an exact version, such as `ghcr.io/tansuhq/tansu:1.2.0`, in place of `1`.

## Go back to an older version

An older version does not start on a database that a newer one has updated: its log says `applied but missing from the package`, and nothing is changed. Go back with the backup from just before the upgrade, which loses what you entered since.

1. Put the older version in `compose.yaml` and stop Tansu: `docker compose down`.
2. List the backups and pick the last `tansu-change-…` from before the upgrade (the time in the name is UTC):

   ```bash
   docker run --rm -v tansu-data:/data ghcr.io/tansuhq/tansu:1 ls -l /data/backups
   ```

3. [Put it back](#restore-a-backup) and start.

## Restore a backup

If Tansu runs: Settings → Backups, download a backup if it is not on your computer yet, then restore it from the file, further down the same page. Tansu checks the file and backs up the present state before it replaces it.

If it does not run, stop it, leave the backup where Tansu looks for one at its next start, and start it again:

```bash
docker compose down
docker run --rm -v tansu-data:/data ghcr.io/tansuhq/tansu:1 \
  cp /data/backups/tansu-change-20260101T000000000Z-0a1b2c3d.sqlite /data/.restore.sqlite
docker compose up -d
```

This way nothing is checked or backed up first: run it on a stopped instance, with a file that Tansu made. Everyone signs in again, with the passwords of that day.

## Move to another machine

Stop Tansu, pack the whole volume, and unpack it on the other side: database, backups and installed plugins come along.

```bash
docker compose down
docker run --rm --user 0 -v tansu-data:/data -v "$PWD":/out ghcr.io/tansuhq/tansu:1 \
  tar -czf /out/tansu-data.tgz -C /data .
```

Copy `tansu-data.tgz`, `compose.yaml` and `.env` if you have one to the new machine. The archive holds all your finances: delete it when you are done. Then, there:

```bash
docker run --rm --user 0 -v tansu-data:/data -v "$PWD":/in ghcr.io/tansuhq/tansu:1 \
  tar -xzf /in/tansu-data.tgz -C /data
docker compose up -d
```

Do not start both: two copies drift apart, and nothing merges them. If the address changes, change `TANSU_PUBLIC_URL`; passkeys belong to the old name and must be registered again.

## Something does not work

`docker logs tansu` says what stopped it. The commands for [a lost password](operations.md#a-lost-password), [diagnostics](operations.md#diagnostics) and [safe mode](plugin-api.md#safe-mode) are in the operations guide.
