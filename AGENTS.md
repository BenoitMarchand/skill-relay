# Skill Relay

A VS Code extension that shows Workflows of agent Skills as a graph, recommends the right Workflow for a request, tracks progress through it, and turns a Skill's Question Rounds into Question Cards. See `GLOSSARY.md` for the domain language and `docs/adr/` for decisions.

Read `docs/architecture.md` before changing anything in `src/`: the parts, the path of a Step's start and of an Agent event through them, and where each is tested.

## Project rules

- The extension never calls an LLM directly; all reasoning runs in the user's own Agent (see `docs/adr/0001-no-direct-llm-calls.md`).
- No telemetry, ever.
- Not affiliated with or endorsed by Matt Pocock: his skills are only the Default Skill Pack. Never use his name as branding.

## Branches, versions and releases

Ticket branches start from `develop` and merge back into it; `main` holds releases only. `CHANGELOG.md` tracks what each version holds: a user-visible change gets a line under `[Unreleased]`, in its ticket branch. The version number changes only at a release, through `npm version`. After each merge into `develop`, whoever did it, finish these without being asked, before you delete the branch or its worktree:

1. Switch the main checkout to `develop` and pull. Ask first if it has uncommitted changes or another session is at work there.
2. Check that the extension was installed: a Git hook builds the `.vsix` and installs it in VS Code. If the hook did not run, run `npm run install-local`.
3. Ask the user to reload the VS Code window (`Developer: Reload Window`), naming the installed version. Only they can: no command does it from a terminal.

Read `docs/releasing.md` before branching, opening a PR, closing a ticket, packaging a `.vsix` or releasing.

## Agent skills

### Issue tracker

Issues and specs live in GitHub Issues for `BenoitMarchand/skill-relay`, via the `gh` CLI. Read a ticket with `gh issue view <n> --json title,body,labels,comments`. For anything else, see `docs/agents/issue-tracker.md`.

### Triage labels

The five default labels (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
