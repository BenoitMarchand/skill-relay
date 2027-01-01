# 0003 — The Agent reports the end of a Step, as told when its Session is launched

- Status: Accepted
- Date: 2026-12-29

## Context

Skill Relay knows when a **Step** starts, since the **Agent** reports each **Skill** it starts. It doesn't know when one ends: a Skill may take one reply or ten, and a reply that ends doesn't mean that the work is done. So the user marks each Step as done, and works out alone whether the next one is needed.

The Agent does know, and often says so in its reply, such as that a second review is worthwhile or that a Step can be skipped. Skill Relay can't make sense of such text itself, since it never calls an LLM (ADR 0001).

## Decision

At the end of a Step, the Agent adds a small block to its reply that Skill Relay can read: a **Next Step Suggestion**. It learns this from an instruction that Skill Relay gives it when it launches the **Session** of a **Workflow Run**. In Claude Code, that is a file added to the system prompt.

The Step is then marked as finished without asking, since that is easy to undo. Nothing starts, and no Step is added or skipped, without the user's consent.

What the user writes afterwards undoes it, until the next Step starts. It doesn't once they have agreed to end the Run early: no next Step would ever settle that. That this is still possible is not remembered when VS Code is closed: messages written meanwhile aren't seen, and the wrong Step could go back in progress.

## Considered options

- **Add the instruction after each Skill's command.** It doesn't reach Skills that the user types, and a Skill may take it for part of the request, such as what to compare with in a review.
- **Put it in `CLAUDE.md`.** It would count for every session in the repo, also those of teammates who don't use Skill Relay.
- **Ask the Agent after each reply.** This costs tokens each time, and gets in the way of the conversation.
- **Tell from the reply's text or from a pause.** Neither can be trusted, and each Skill Pack words its replies differently.

## Consequences

- It needs a Session that Skill Relay launched (ADR 0002). In one that the user opened, they can ask for a suggestion with `/skill-relay next`.
- The Agent may forget to report, or report too early. So the user can always do without: by marking the Step themselves, by asking for a suggestion, or by going on in the conversation, which puts the Step back in progress.
- How reliably the Agent reports was tried out with Claude Code 2.1.358 (#75), also in long and resumed conversations: well enough to go on with Opus 5.6 and Sonnet 5.6. Haiku 5.5 is less careful: about a third of its reports named the wrong Step or suggestion, or didn't say in plain words what comes next, and one came next to an open request. `npm run check-reports` tries it again. Should it get worse, this decision has to be looked at again.
- According to its help, Claude Code records the system prompt with the conversation. One that is resumed keeps the instruction it was launched with, until the conversation is compacted, even when it is given another.
- Each supported Agent needs a way to receive an instruction at launch, or has to do without suggestions.
