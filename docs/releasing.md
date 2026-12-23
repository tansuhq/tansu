# Releasing

A tag `v<version>` on `main` starts [`release.yml`](../.github/workflows/release.yml), which publishes:

| What | Where |
|---|---|
| The image, amd64 and arm64, with signed provenance | `ghcr.io/tansuhq/tansu` |
| The five npm packages, with provenance | npm: `@tansuhq/sdk`, `@tansuhq/contracts`, `@tansuhq/ui`, `@tansuhq/cli`, `create-tansu-plugin` |
| The GitHub release, with notes made from the PR titles | `github.com/tansuhq/tansu/releases` |
| `versions.json`, which running instances read once a day ([ADR 0015](adr/0015-privacy.md)) | `https://tansuhq.github.io/tansu/versions.json` |

Tagging, approving the run and everything in "Once" are the maintainer's ([process](process.md#permissions)).

## Once, before the first release

1. **npm.** Register the organisation `tansuhq`, with two-factor authentication on the account. npm accepts a trusted publisher only for [a package that exists](https://docs.npmjs.com/cli/v11/commands/npm-trust/), so the first publish is by hand, at the placeholder version 0.0.0, from a clean checkout of `main`:

   ```bash
   npm ci --ignore-scripts && npm run build && npm run check:packages
   npm login
   node scripts/release.mjs pack /tmp/tansu-packages
   node scripts/release.mjs npm /tmp/tansu-packages latest
   for name in @tansuhq/contracts @tansuhq/sdk @tansuhq/ui @tansuhq/cli create-tansu-plugin; do
     npm trust github "$name" --file release.yml --repo tansuhq/tansu --env release --allow-publish --yes
     sleep 2
   done
   npm logout
   ```

   Then, in each package's settings on npmjs.com, choose "Require two-factor authentication and disallow tokens". A trusted publisher expires if [nothing is published through it within 2 days](https://docs.npmjs.com/trusted-publishers/), so do this step just before the first release.
2. **The `release` environment** (repository Settings → Environments): the maintainer as required reviewer, and deployments from tags `v*` only. The workflow names this environment, and GitHub creates it without any protection if it is missing: set it up before the first tag.
3. **Tags.** A ruleset on `v*` tags: only the maintainer creates one, nobody moves or deletes one.
4. **Pages.** Settings → Pages → Source: GitHub Actions. In the `github-pages` environment, allow tags `v*`: by default it accepts the default branch only.
5. **After the first image**, check that the package `tansu` in the organisation is public, and make it so if it is not. Then pull it signed out: `docker logout ghcr.io && docker pull ghcr.io/tansuhq/tansu:<version>`.

## Once, with 1.0.0

Remove what says that nothing is published yet: the note at the top of the [quick start](quick-start.md), the status line, "Try it" and "Write a plugin" in the README, "Supported versions" in SECURITY.md, the first words of "Before 1.0.0" in the [plugin guide](plugin-guide.md) (`npm run new-plugin` stays, for work against an unreleased Tansu) and the gap in [hosting](hosting.md#what-is-missing). Do it in the PR that sets the version.

## Each time

1. Open a PR that sets the version: `node scripts/set-version.mjs 1.2.0`. If the interface changed, take the README's pictures again in the same PR: `docker build -f apps/server/Dockerfile -t tansu:shots . && node scripts/screenshots.mjs tansu:shots`. They show the invented household of `scripts/demo-data` and nothing else; look at each one before you commit it. Merge the PR and wait until `main` is green.
2. **Dry run.** Actions → release → Run workflow, on `main`. It runs the checks of a pull request, builds and smoke-tests both images, pushes them to a registry inside the job and packs the npm packages with `npm publish --dry-run`. It publishes nothing.
3. **Tag** the merge commit and push the tag:

   ```bash
   git fetch origin && git tag -s v1.2.0 origin/main -m "Tansu 1.2.0" && git push origin v1.2.0
   ```

4. The same steps run on the tag. Then the run waits: read its `rehearse` job, and approve the image and the npm packages.
5. Check the result: `gh attestation verify oci://ghcr.io/tansuhq/tansu:1.2.0 --repo tansuhq/tansu`, start the image on a scratch volume, and `npm create tansu-plugin@latest` in an empty folder.

The workflow refuses a tag that differs from the packages' version, is not on `main`, or is `v0.0.0`.

## Which tags move

| Release | Image tags | npm tag | GitHub "latest", `versions.json` |
|---|---|---|---|
| `1.2.0-rc.1` | `1.2.0-rc.1` | `next` | unchanged |
| `1.2.0`, the newest | `1.2.0`, `1.2`, `1`, `latest` | `latest` | `1.2.0` |
| `1.1.5`, after `1.2.0` | `1.1.5`, `1.1` | `release-1.1` | unchanged |

`<version>-amd64` and `<version>-arm64` also exist: the two halves that `<version>` names together.

## When something goes wrong

- **A job fails:** fix the cause outside the repository and choose "Re-run failed jobs". Each step leaves alone what is published already. If the repository itself needs a fix, release the next patch version.
- **A bad release is out:** nothing is taken back. npm versions cannot be replaced, and an instance that migrated its data [cannot go back](hosting.md). Release a fix; for a serious fault, also mark the packages with `npm deprecate`.
