# Architecture

How the parts work together. The words in bold are defined in `GLOSSARY.md`.

## Parts

- **The Core** (`src/core`, entry point `index.ts`) makes every decision: which **Step** a **Workflow Run** is at, which session a **Skill** is started in, what the views show. It knows neither VS Code nor any particular **Agent**. Starting Skills, and which session belongs to which Run, is up to `SkillStarts` (`skillStarts.ts`). What the user types after `/skill-relay` is up to `SessionCommands` (`sessionCommands.ts`). `index.ts` only calls them.
- **The Agent Adapter** (`src/adapters`) is the only part that knows Claude Code: its files, its commands and the terminals it runs in. The interface it implements, `AgentAdapter`, is in the Core.
- **The shell** (`src/extension.ts`) connects the Core to VS Code: sidebar, messages, settings, file watchers. VS Code's own messages, such as the offer to delete a finished Run or close its terminal, are here.
- **The webview** (`src/webview/main.tsx`) draws the `ViewState` that the Core posts, and sends the user's actions back as `FromView` messages. It runs in a page of its own and shares only types with the rest. When the draft of the start form's description is cleared, and what a recommended Run gets from the form, is decided in `startForm.ts`, which needs no browser.

## The user starts a Run

The Core saves the Run and makes it the active one. When the session of another unfinished Run is open, a notice on the new Run says that they share their files (`warnOfSharedFiles` in `SkillStarts`). Nothing is started in the Agent yet.

## The user starts a Step

1. The webview sends `startSkill` when the Run has a session of its own, and `startInNewSession` when it has none. The button of a suggested Step sends `followSuggestion` in both cases.
2. The Core (`SkillStarts`) checks that the Run is at that Step, finds the installed Skill, and goes on in the Run's own session (`continueSession`). A Run without one always gets a new session (`startNew`), whatever others are open. The terminal opened for either is named after the Run (`nameRun` in `workflowRun.ts`). Only the first Step's Skill is told what the work is about (`aboutWork` in `workflowRun.ts`).
3. The Adapter turns the Skill into a command. For a Run's own session, `claudeCodeTerminal.ts` looks for the terminal that runs it, and types the command there. One that has ended is resumed in a new terminal. One that is open outside VS Code's terminals isn't, since that would open the same conversation twice: the command goes to the clipboard.
   A new session that doesn't show up in time counts as unconfirmed, with the command on the clipboard.
4. The result comes back as a `StartResult`. When a session was used, it names that one, which is the Run's from then on. The Core turns a problem into a notice on the Run, with the offer of a new session when its own can't go on.

A **Workflow Recommendation** and a Skill Pack's setup are for no Run. The Core tells the Adapter which sessions are free (`isFree` in `SkillStarts`), and the Adapter uses the only free one that it can type into (`findFree`), or else opens a new terminal. A session that was just cleared counts as its Run's before the Core has heard of it, or if it never does because VS Code was closed, since the Adapter also asks about the one it came from.

When the Adapter launches or resumes a Run's session, it also hands over the instruction to report the end of each Step (`nextStep.ts`), which comes with the Run's `Work`. `launchInstructions.ts` saves it to a file and has Claude Code add that to its system prompt. If that fails, Claude Code starts without it.

The Run hasn't moved yet: it moves only when the Agent reports that the Skill started, as below. That is why a Skill typed by hand moves it just as well.

## The Agent does something

1. Claude Code writes each session to a transcript. `claudeCodeSession.ts` polls these files and turns their entries into `AgentEvent`s, in the order they were written, across sessions too. `claudeCodeRunning.ts` reads the notes that Claude Code keeps on its running processes, and tells whether it runs in this project.
2. `handleAgentEvent` in the Core applies each event to the Run that its session belongs to: a started Skill moves it (`stepDetection.ts`), and a message may hold a **Question Round** (`openRounds.ts`) or a **Workflow Recommendation** (`recommendation.ts`).
3. A session that belongs to no Run changes none, until the user starts one of the active Run's Skills there, other than its pack's setup Skill, while that Run has no session, or one that has ended. The session is then that Run's. One that shows up late, in a terminal opened for another Run, is that Run's instead: the Adapter tells (`openedFor`), and later events wait for its answer in an `EventQueue`. `/skill-relay <number>` does the same on request, and so does `/skill-relay start` for a Run without a session, or with one that has ended. `SkillStarts` decides this, `RunSessions` holds the links, `SavedSessions` keeps them for the next time VS Code runs, and a finished Run gives its session up. As long as a message there would reopen the Run (point 6), the session isn't free for a Workflow Recommendation or a setup, but another Run may still take it.
4. After `/clear`, Claude Code goes on in the same terminal under a new session id, and the new transcript names the session it came from. The Adapter reports that as `sessionReplaced`, and `SkillStarts` moves the link to the new session. A session cleared while VS Code is closed isn't recognised: the Run stays with the conversation from before, until the new session takes its place as in point 3, such as with `/skill-relay <number>`.
5. `/skill-relay done` and `/skill-relay skip` end the current Step (`endStep` in `sessionCommands.ts`), and `/skill-relay start` has it started once the Agent has replied (`planStart`), since text typed before could get in the way of the reply. Once that is saved, the Core writes what became of it to `answer.md`, below the session's id, and the Agent shows it. The answer is taken away when the Agent has replied, so that no later command gets it, also while VS Code is closed. An interrupted reply (`replyStopped`) takes it away too, and then nothing starts.
6. A message that ends the Agent's turn may report the end of the Run's current Step (`readNextStep`). The Step is then finished as by "Mark Done", and `AgentFinishes` (`agentFinishes.ts`) remembers how the Run stood before. Until the next Step's Skill starts, a message in the same session or "Not finished yet" (`reopenStep`) puts the Run back there. The Adapter marks a message that is a Skill's command (`startsSkill`), since what it does depends on the Skill: `/skill-relay` reopens nothing, the next Step's Skill settles the finish, and any other one reopens the Step and goes on from there. In a Run that has ended, another Step's Skill reopens nothing. `/skill-relay done` confirms it, so that nothing reopens the Step, and the user settles it by ending the next Step. After `/clear`, or once the Run has another session, only the button still reopens the Step. This is kept in memory only: after a reload nothing is reopened, since messages may have been missed.

   The report's advice is kept with it. As long as the Step that it names can be started now, as the next one or on a path at the branch, the views show it (`suggested`). Accepting it is `followSuggestion` in the Core, which chooses the path if need be and then starts the Step like any other. When the user types that Step's Skill, `followSkill` takes the suggested path too, even if another one runs the same Skill. When that would skip Steps, one that can come next and runs the same Skill starts instead. The advice stays after `/skill-relay done`, since the next Step still hasn't started, and goes when the Agent itself starts a Step on one of the paths. A report on a Step that the user has just ended brings it too, also when that has ended the Run.

   The advice may also be a later Step or the end of the Run (`skipSteps.ts`). `findWay` tells which Steps that skips, and finds none when several ways lead there: then nothing is suggested. Accepting it marks exactly those as skipped, and the Run's file keeps the reason in `skipReasons`, by Step. `updateRun` takes a reason away once its Step isn't skipped any more, also one that an older version left behind. Until the suggested Step's Skill starts, the finished Step can still be reopened, which undoes the skipping too. A Run ended this way stays ended, like one that the user ended.

   The advice may also be an extra Step (`extraSteps.ts`). Accepting it adds the Step to the Run, and typing its Skill does the same. The Run's file keeps extra Steps in `extraSteps`, apart from `steps`, which older versions check against the Workflow. `steps` says all the while where the Run goes on afterwards, so that an older version finds a Run it can read. `withExtraSteps` yields the Run and its Workflow as if the extra Steps had been planned: whatever reads where a Run stands works with these, such as the graph and the progress list. While an extra Step is in progress, a Skill that the Agent starts doesn't move the Run, since it may well run those of the Steps around it, as `implement` runs `code-review`.
7. The button of a skipped Step sends `startSkipped`. Unless another start is under way, the Core takes the Run back there (`returnToSkipped` in `stepDetection.ts`), even one that has ended, makes it the active one, and starts the Step like any other.
8. After each change, `RunStore` saves the Run, and the Core posts the new state to every view.

## What is kept where

| Place | What | Shared through Git |
|---|---|---|
| `.skill-relay/runs` | One file per Run. The files are the truth: teammates and Agents may change them | Yes, unless the user keeps them out |
| `.skill-relay/packs` | The repo's own **Skill Packs** | Yes |
| `.skill-relay/local` | Progress lists and the answers to commands (`answer.md`) that the Agent shows, and which session belongs to which Run (`sessions.json`), for this computer only | No |
| `skill-relay` in Claude Code's own folder | The instructions handed over at launch, one file for each text | No |
| The webview's state | What the user typed but hasn't sent | No |
| VS Code's state for the workspace | Which terminals Skill Relay opened, and for which Run (`openedTerminals.ts`) | No |

## What isn't obvious

- **Text from the user never goes on a shell's command line**, since a shell could run parts of it. It is typed only once Claude Code runs in that terminal, or it goes to the clipboard. The name of a Run's terminal may hold such text too: it is only given to VS Code.
- **Claude Code's transcripts and notes are its own format** and may change without notice. Only the Adapter reads them, and it has to cope with anything missing. A session's note may outlive its process, whose id another program may then get. So a session only counts as open while a process with that id runs that is no younger than the note. `npm run check-resume` checks with real Claude Code that sessions can be resumed.
- **A handler that waits before it changes a Run holds the `EventQueue` until the change is made**, or the next event gets there first.
- **Only a terminal that Skill Relay opened may be closed**, and only when the user asks. VS Code brings terminals back after a reload without saying who opened them, so the Adapter recognises them by their shell's process id and start (`findTerminal`). When there is no telling, a terminal counts as the user's. A session that came from the Run's own by `/clear` counts as the Run's here, even if that was never reported, unless the Run's own is open elsewhere or another Run had one in between. After VS Code was restarted the shells are new, so none is offered.
- **The Core posts the state often**, also while something is still being saved. A view can't take a new state to mean that its last action succeeded.

## Where to test

- **Core:** `src/core/*.test.ts`, with a fake Adapter that emits events and a repo held in memory. Most tests belong here.
- **Adapter:** `src/adapters/*.test.ts`, with fake terminals and processes, and recorded transcripts in `fixtures`. Which session is used in which situation is one table in `claudeCodeTerminal.test.ts`: add a row for a new situation. Only `processes.test.ts` looks up real processes.
- **The webview's start form:** `src/webview/startForm.test.ts` for what it decides, and `main.test.tsx` for the page itself, in a simulated browser (jsdom). Both use the states that a real Core posts.
- **The rest of the webview, and the shell,** have no tests of their own, so keep decisions out of them. `npm run show-view` saves a picture of the view.
- **A Run's file shared with an older version:** `npm run check-older`. What it finds is tested in `scripts/check-older/main.test.ts`.
- **Whatever order things happen in:** `src/core/randomEvents.test.ts`, and `npm run check-random` for many more Runs.
- **Sessions with the real thing:** `npm run check-vscode` runs the Core and the Adapter in a real VS Code with real Claude Code. `docs/releasing.md` says when to run it.
- **The Agent's reports at the end of a Step:** `npm run check-reports` counts how reliably real Claude Code follows the instruction in `src/core/nextStep.ts`. What the script counts is tested in `scripts/check-reports/judge.test.ts`.
