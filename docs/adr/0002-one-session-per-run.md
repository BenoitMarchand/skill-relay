# 0002 — Each Workflow Run has its own session, in its own terminal

- Status: Accepted
- Date: 2026-12-28

## Context

An Agent reads its whole conversation again at each turn. When one **Workflow Run** follows another in the same **Session**, the second one pays for everything the first one said, and long conversations also make the Agent's work worse. After two Bug fix Runs in a row, a conversation held about 311,000 tokens, while `ask-matt` puts the limit for sharp reasoning at about 150,000.

Within a Run it is the other way around: the review, the pull request and the retrospective need to know why things were done.

Until now, Skill Relay followed one Run at a time: a Skill started in any Session moved the active Run.

## Decision

Starting a **Step** of a Run that has no Session opens a new terminal with a new Session, and the Run's later Steps go to that Session. That is normally its first Step, but also a later one, such as in a teammate's Run. A Session moves only its own Run.

A Run ends where the conversation is no longer needed. That is why New feature and Refactor end once the tickets are written, and each **Ticket** is built in a Run of its own. The finished Run says so, in a text from its **Skill Pack**. When the user starts to write the code in the session that wrote the tickets, that finishes the Run too, instead of taking the path for small work, which would forget the spec and the tickets. A Run that was already past its tickets when this changed goes on to its last Step.

A Session that the user opened themselves joins the active Run when they start a Skill in it, if that Run has none yet or its own has ended. A **Skill Pack**'s setup Skill doesn't do that, even when it is also a Step, since it may have been started for no Run. A Session that shows up late in a terminal that Skill Relay opened for a Run joins that Run instead, whichever is active.

When the user clears a Session's conversation (`/clear` in Claude Code), the Agent goes on in a new Session in the same terminal. The Run follows it there. One that belongs to no Run is replaced by one that belongs to none, and one whose Run has finished by one where the commands below change nothing either. This is only noticed while VS Code is open.

The commands that finish, skip or start a Step act on the Session's own Run, or on the active one when the Session belongs to none. One in a terminal that was opened for a Run acts on that Run, as when a Skill is started there. With the start command, the Session joins the Run too, if the Run has none yet or its own has ended. After its Run has finished, a Session belongs to none, but there the commands change nothing until another Run takes it: a `done` typed once too often must not end a Step of other work.

There is one exception to a finished Run giving up its Session (#77). When the Agent reported the last Step as finished, a message in that Session puts the Step back in progress, since the user may still ask for a change. This ends when the user confirms the Step, clears the conversation, starts another Step's Skill there or gives the Session to another Run, and when VS Code is reloaded. Until then, a Workflow Recommendation or the Project Setup doesn't use that Session. After clearing, only the button in the view still reopens the Run, as long as no other Run has taken its Session.

The user can also put a finished Run back to work by accepting an extra Step that the Agent suggests at its end (#79), even one that they ended or confirmed themselves. It then has its Session again, or gets a new one if another Run has taken it. The suggestion alone keeps no Session: until it is accepted, the Session may be used for other work.

Starting a skipped Step by its button puts a finished Run back to work in the same way (#80).

## Considered options

- **Send `/clear` between Steps, or make it a Step.** It exists only in Claude Code, it isn't a Skill, and it takes away a conversation that the user may still want. It also leaves several Runs in one Session.
- **Send `/compact` between Steps.** A summary can lose decisions, and the right moment is hard to tell. It may still come for long Runs.
- **A Git worktree for each Run.** This also keeps the files of parallel Runs apart, but each worktree has to be set up and cleaned up. Left for later: until then, Runs share the folder, and the user is warned when another Run's Session is open.

## Consequences

- Several Runs can be under way at once, each with its own progress and **Question Cards**.
- Skill Relay has to remember which Session belongs to which Run, also after VS Code was reloaded, the conversation was cleared or it was resumed in another terminal. This is kept on the user's computer, not in the Run's file, which is shared with the repo. Tried out with Claude Code 2.1.358 on Windows (#63): a conversation resumed after its terminal was closed, or after VS Code was reloaded, keeps its ID and its transcript. `npm run check-resume` repeats the part that needs no VS Code. If it ever fails, this decision has to be looked at again.
- A **Workflow Recommendation** and the **Project Setup** belong to no Run, so they use a Session that belongs to none either.
- Terminals add up. When a Run ends or is deleted, Skill Relay asks whether to close the one it opened for it.
