# Branches, versions and releases

## Branches

- `develop`: the integration branch. Every ticket is merged here first.
- `main`: released code only. It changes only through a release.
- `t<issue>-<slug>`: one branch per ticket, e.g. `t3-default-skill-pack`.

## Working on a ticket

1. Branch from an up-to-date `develop`.
2. Add a line under `## [Unreleased]` in `CHANGELOG.md` for anything a user would notice, ending with the ticket number. Skip internal-only changes.
3. Review against `develop`, and open the PR with `--base develop`. Put `Closes #<n>` in its description, once per ticket.
4. Merging closes those tickets (`.github/workflows/close-tickets.yml`). Check that it did, since tickets blocked by an open one stay blocked. If not: `gh issue close <n> --comment "Merged into develop in #<pr>"`.

Do not change the version in a ticket branch.

## Versions

Semantic Versioning, without suffixes such as `-beta` (the Marketplace rejects them). While on `0.x`:

- `minor`: new features or breaking changes
- `patch`: bug fixes only

## Packaging

`npm run package` builds the extension into `skill-relay-<version>.vsix`, which git ignores. To try it in your own VS Code, run `code --install-extension <file> --force`, or choose "Install from VSIX…" in the `…` menu of the Extensions view, then reload the window.

Build the `.vsix` you install for daily use from a release: builds in between all carry the last release's number, so nothing tells them apart.

Only the files listed in `.vscodeignore` are packaged: add there any new file the extension needs at runtime.

## Releasing

1. On an up-to-date `develop` with passing CI and a clean working tree, run `npm version minor` (or `patch`). It updates `package.json` and `package-lock.json`, moves the Unreleased entries under the new version, commits, and creates the tag `v<version>` locally. If it stops with an error, undo the half-done bump with `git restore package.json package-lock.json`, fix the cause and retry.
2. `git push origin develop`, then open a PR from `develop` into `main`.
3. Merge it with a **merge commit**, not squash or rebase, so the tagged commit becomes part of `main`. Keep `develop`.
4. Push the tag: `git push origin v<version>`.

Publishing to the Marketplace is not set up yet (#10).
