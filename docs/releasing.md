# Branches, versions and releases

## Branches

- `develop`: the integration branch. Every ticket is merged here first.
- `main`: released code only. It changes only through a release.
- `t<issue>-<slug>`: one branch per ticket, e.g. `t3-default-skill-pack`.

## Working on a ticket

1. Branch from an up-to-date `develop`. Go through the acceptance criteria before the first test, and tell the user at once about each one that the planned design meets only partly. Then write a table as a comment in its file: one row for each thing that the user, the Agent or VS Code can do at the point that changes, such as starting another Skill by hand, and one column for each state it can happen in, such as after `/clear` or once the Run has ended. Each cell names its test or says "as today". A rule that is decided later gets a column of its own. Ask about each outcome that the ticket leaves open and the change makes different. When the ticket names an earlier bug, read the commit that fixed it first, and check that the planned tests reach the code where the bug was.
2. Add a line under `## [Unreleased]` in `CHANGELOG.md` for anything a user would notice, ending with the ticket number. Skip internal-only changes.
3. Run `npm run check` (lint, types and tests). Then open the PR as a draft: `gh pr create --draft --base develop`. Write its description with the `pr` skill (see Evidence for a PR), and put `Closes #<n>` above its template, once per ticket. Describe the PR by its pushed diff against `develop`, and read the description again after the last push.
4. Review against `develop`, by `CODING_STANDARDS.md`. Review the commits that fix its findings too, against the commit reviewed before. For one that only renames or rewords, reading its diff is enough. When the fixes change how the code decides something, review the whole diff against `develop` once more.

   Once the last review leaves nothing to fix, run `npm run needs-check-vscode`. When it says so, run `npm run check-vscode` (see Releasing). A new file that decides which Session, terminal or Step something belongs to goes on the list in `scripts/needs-check-vscode.mjs`.

   - When it lists a file in `src/core`, run `npm run check-random` too: 5000 random Runs, where `npm test` goes through 150.
   - When the change touches what a Run's file holds or how it is read, run `npm run check-older`: the last release and this version take turns with the files of random Runs. `npm run check-older -- origin/develop` does so with another version. One that knows extra Steps itself is checked by what it shows, and may take away reasons for skipping if it knows them.

   To retry only the last phase of `check-vscode`, such as after a mistake in the check itself, run `npm run check-vscode -- 4`. Only a full run counts.

   Mark the PR ready (`gh pr ready`) once the review, and `check-vscode` if needed, cover its last code change.
5. Merging closes those tickets (`.github/workflows/close-tickets.yml`). Check that it did, since tickets blocked by an open one stay blocked. If not: `gh issue close <n> --comment "Merged into develop in #<pr>"`.
6. Pull into your local `develop`. The hook in `.githooks/post-merge` builds and installs the extension (see Packaging). Then reload the VS Code window.

Do not change the version in a ticket branch.

## Evidence for a PR

- `npm run test-on-develop -- <test files and new helpers>` runs this branch's tests on the code of `develop`, to show that they fail there.
- `npm run show-view -- <scene>` saves a picture of the view, as Chrome or Edge draws it with what a real Core posts, and prints its path. With `--ref origin/develop` it draws the version before. Look at it after any change to what the view shows. The scenes are in `scripts/show-view/scenes.ts`: add one for your change. Pictures can't be uploaded with `gh`, so say in the PR what they show, or ask the user to add them.

These, and `check-older`, check the other version out in `.scratch/` and take it away afterwards. If one was killed, `git worktree list` shows what is left.

## Versions

Semantic Versioning, without suffixes such as `-beta` (the Marketplace rejects them). While on `0.x`:

- `minor`: new features or breaking changes
- `patch`: bug fixes only

## Packaging

`npm run package` builds the extension into `skill-relay-<version>.vsix`, which git ignores. To try it in your own VS Code, run `code --install-extension <file> --force`, or choose "Install from VSIX…" in the `…` menu of the Extensions view, then reload the window.

`npm run install-local` builds `skill-relay-local.vsix` from the current branch and installs it, replacing the installed version. Each build gets a version of its own: the last number is one higher than what is installed, or than the last release if that is newer. Only the installed copy has it: `package.json` keeps the last release's version, and a local `0.4.3` is not a release. The command says which commit it was built from. To go back to a release, install that release's `.vsix`.

`.githooks/post-merge` runs it after each pull or merge that brings something into your local `develop`. Turn it on once per clone, with `git config core.hooksPath .githooks`. Git does not run it for a pull that rebases.

Only the files listed in `.vscodeignore` are packaged: add there any new file the extension needs at runtime.

## Releasing

Before a release, and whenever Claude Code changes how it keeps its sessions, run `npm run check-resume` in a terminal. It starts real Claude Code in an empty temporary folder, ends it, resumes the conversation and says whether that works. Then run `npm run check-vscode`, which checks in a real VS Code window that a Run goes on in its session after its terminal was closed and VS Code was reloaded, that only the Run's own terminal is closed when asked, that a session that shows up late goes to its own Run, and that the Run keeps it after `/clear`. Both use a little of your plan, so neither `npm test` nor CI runs them. If one fails, don't release: Workflow Runs would lose their sessions (`docs/adr/0002-one-session-per-run.md`).

1. On an up-to-date `develop` with passing CI and a clean working tree, run `npm version minor` (or `patch`). It updates `package.json` and `package-lock.json`, moves the Unreleased entries under the new version, commits, and creates the tag `v<version>` locally. If it stops with an error, undo the half-done bump with `git restore package.json package-lock.json`, fix the cause and retry.
2. `git push origin develop`, then open a PR from `develop` into `main`.
3. Merge it with a **merge commit**, not squash or rebase, so the tagged commit becomes part of `main`. Keep `develop`.
4. Push the tag: `git push origin v<version>`.

Publishing to the Marketplace is not set up yet (#10).

## Trying out the Agent's reports

Run `npm run check-reports` after a change to the instruction in `src/core/nextStep.ts`, before a release that holds such a change, and when a new Claude Code version or model seems to report worse. It goes through short examples with real Claude Code in temporary folders, and counts how often it reports the end of a Step when it should, not at all, or too early (`docs/adr/0003-agent-reports-end-of-step.md`). It takes a minute or two and uses some of your plan, so neither `npm test` nor CI runs it. Your own settings and Skills are left out.

- `npm run check-reports -- --model sonnet --times 3` tries another model than Claude Code's default, and goes through everything three times. One round is few replies, so repeat it before you trust a small difference.
- `--only "long"` goes through the examples with that in their title. It gives no verdict.

Each run keeps its counts and every reply in a file of its own in `.scratch/`, which you can delete. Read those that weren't correct before you change the instruction: the example may be at fault.

After a change to the script itself, try it with one round and have it reviewed. Only then measure, and post the results.
