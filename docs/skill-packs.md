# Your own Skill Packs

A Skill Pack is one YAML file that describes Workflows built from Skills installed in your Agent. It names those Skills; it never contains them.

## Where to put it

| Folder | Who gets it |
| --- | --- |
| `.skill-relay/packs/` in a repo | Everyone who works on the repo, once committed |
| `.skill-relay/packs/` in your home folder | You, in all your repos |

One file per pack, ending in `.yaml` or `.yml`. Skill Relay picks up changes by itself; the refresh button of the Setup view looks again at once.

- The file's name identifies the pack in saved Workflow Runs (`team.yaml` gives `team/feature`), so renaming the file disconnects the Runs already started.
- When both folders have a pack of the same name, the repo's is used.
- A pack with errors is left out, and its errors are listed above the graph and in the Setup view. The other packs still work.

## Example

```yaml
title: Team process

# Every Skill used below.
skills:
  - plan
  - mattpocock-skills:tdd # a plugin's Skill
  - ship

workflows:
  - id: feature
    title: Team feature
    steps:
      - id: plan
        skill: plan
        title: Agree on a plan
        description: Claude asks what you need and writes a plan.
        next: # several paths: you choose
          - { step: build, when: Plan approved }
          - { step: ship, when: Nothing to build }
      - { id: build, skill: "mattpocock-skills:tdd", next: ship }
      - { id: ship, skill: ship }
```

## Keys

| Key | |
| --- | --- |
| `skills` | Required. Write a Skill you installed directly as `name`, and a plugin's as `plugin:name`. |
| `workflows` | Required. Each has an `id`, a `title` and `steps`. A Workflow starts at its first Step. |
| `title` | The name shown for the pack. The file's name when missing. |
| `namespace` | The plugin that Skills written as a plain `name` come from. |
| `installUrl` | An https page that explains how to install the Skills. |
| `setupChecks` | What a repo needs: a file (`fileExists`), or a `heading` in at least one of several files (`inAnyOf`). |
| `setupSkill` | The Skill that prepares a repo, offered when a Setup Check fails. |
| `questionRound` | How the Skills write their questions, as two regular expressions. Those of the Default Skill Pack when missing. |

Each Step has an `id` and a `skill`, and `next` unless it ends the Workflow. It can also have a `title`, which says what the Step is for, and a `description`, one sentence on what happens in it. The graph shows them along with the Skill's name; without a `title`, the Skill's name is used. A Step without `next` can have an `afterwards`: one sentence, without a full stop, on how to go on, shown once a Workflow Run has finished there. With it, starting a Skill yourself that is only on another path and doesn't lead back to this Step finishes the Run too, instead of switching to that path. Steps may only lead back to earlier ones when the "Allow Loops" setting is on.

[`skill-packs/default.yaml`](../skill-packs/default.yaml), the Default Skill Pack, uses all of these keys but the pack's `title`.
