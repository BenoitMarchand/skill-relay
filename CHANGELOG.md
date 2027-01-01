# Changelog

Notable changes to Skill Relay, newest first. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Describe the work in your own words when you start a Workflow Run. The description is saved in the Run's file. A Run started from a recommendation takes your request as its description, unless you typed one in the start form (#52)
- `/skill-relay done` in Claude Code finishes the current Step and `/skill-relay skip` skips it, for example from your phone, while VS Code is open on the computer. They act on the Workflow Run of the session you type them in, or else on the active one, and the reply says what became of it (#76)
- `/skill-relay start` starts the current Step's Skill, as "Start in Claude Code" does, once Claude has replied. With `done` or `skip` before it, you can go through a Workflow Run from your phone (#55)
- Starting a Workflow Run while the Claude Code session of another unfinished one is open shows a warning that names that Run, since both work on the same files and Git branch. It starts all the same (#67)
- When a Workflow Run ends, the message that offers to delete it also offers to close its terminal, and so does deleting a Run whose terminal is still open. Only terminals that Skill Relay opened are offered, and none is closed unless you ask (#69)
- A Step is marked as finished when Claude says so at the end of a reply, and a Workflow Run ends after its last one. Nothing starts by itself. Until the next Step starts, writing in the session or "Not finished yet" puts the Step back in progress, also when the Run has ended. `/skill-relay done` confirms it instead. After `/clear`, only "Not finished yet" still does that. A Step that you marked yourself stays done. This works in sessions that Skill Relay launches: Claude Code gets an instruction for it, kept in `skill-relay` in its own folder. After VS Code was reloaded, a finished Step stays finished (#77)
- Once Claude has finished a Step, the view shows which Step it recommends next and why, with one button that starts it. Where the Workflow has several paths, the same click chooses the path. Nothing starts without your click, and the other Steps stay available. Typing the recommended Skill in the session does the same. The recommendation goes away once a Step is in progress again, and after VS Code was reloaded (#78)
- Claude can also recommend a Step that the Workflow doesn't plan, such as a second review. The view says that it is an extra one, and one click adds it to this Workflow Run only and starts it. Steps already done stay done, and the Run then goes on with what was next before, also after its last Step. A Skill that runs again shows how many times it has run, such as "Review the code (3rd time)". The Run's file keeps each extra Step with the reason. Older versions still open such a Run, without showing those Steps (#79)
- Claude can recommend going on with a later Step, or ending the Workflow Run, when the Steps before it aren't needed. The view names the Steps that would be skipped and the reason, and nothing is skipped before you agree. One click then skips them and starts the recommended Step, or ends the Run. When several ways lead there, you get the usual choices instead. The Run's file keeps the reason (#80)
- A skipped Step has a button that starts it after all, also when you skipped it yourself and after the Workflow Run has ended. The Run then goes on from there, and the Steps after it count as not reached (#80)

### Changed

- Several Workflow Runs can go on side by side, each in its own Claude Code session. A session moves only its own Run, and its questions show only there. A Run without a session takes the one where you start one of its Skills, and `/skill-relay 2` gives Run number 2 the session you type it in (#62)
- A Workflow Run goes on in its own session after you closed its terminal, or reloaded or restarted VS Code: starting the next Step resumes the conversation in a new terminal. When it can't be resumed, or is open outside VS Code's terminals, a notice says so and offers a new session. Which session belongs to which Run is kept in `.skill-relay/local/`, on your computer only (#63)
- A Workflow Run always starts in a new terminal with a new Claude Code session, even when another one is open, so that it doesn't pay for earlier work. The button says "Start in a new terminal", and the terminal is named after the Run, such as "Bug fix #52". Later Steps show "Start in Claude Code" and go to that session. "Launch Claude Code and start" is gone (#64)
- A Workflow Run keeps its session when you type `/clear` there: Skills started afterwards still move it, and its next Step starts in the cleared session (#65)
- A recommendation and a Skill Pack's setup no longer fill a Workflow Run's conversation: they go to the only Claude Code session in VS Code's terminals that belongs to no Workflow Run. When there is none, or more than one, they get a new terminal (#66)
- When a new Claude Code session doesn't show up in time, the command that starts the Skill is always on the clipboard. The notice about it stays until the Workflow Run has a session, and a session that shows up late still goes to its own Run (#64)
- Starting a Step while Claude Code is still being started for something else shows a notice, instead of doing nothing (#64)
- New feature and Refactor end once the tickets are written, and the finished Workflow Run tells you to go on with "Build a ticket" for each one, so that each starts with an empty conversation. Typing `/implement` right after the tickets finishes the Run too. Small work still goes straight to the code, and a Run already past its tickets can be finished as before. Your own Skill Packs can have such a text too, with `afterwards` (#68)

### Fixed

- Running a Skill Pack's setup launches Claude Code in a new terminal when the session to use runs outside VS Code, instead of leaving the command on the clipboard (#51)
- The first Step's Skill now gets the Workflow Run's Ticket and description, instead of starting without knowing what the work is about (#52)
- A Workflow Run whose session has ended moves along again when you open Claude Code yourself and start one of its Skills there (#63)
- The graph no longer disappears, leaving only the current Step's buttons, for example after "Mark Done" (#82)

## [0.4.0] - 2026-12-28

### Added

- `/skill-relay list` in Claude Code lists your unfinished Workflow Runs with their numbers, `/skill-relay 2` switches to number 2, and `/skill-relay help` lists the commands. After VS Code was reloaded, `/skill-relay` shows the list, so that you can pick up a Run without opening it in VS Code first (#48)

### Fixed

- A graph too wide to be readable as a whole opens at the current Step again, instead of its middle (#48)

## [0.3.0] - 2026-12-28

### Added

- Finished Workflow Runs stand out in the sidebar with a green check, and those that can't be opened with a warning sign (#45)
- Delete a Workflow Run from the sidebar, with the trash icon or a right-click. When a Run is finished, Skill Relay offers to delete it. Its file goes to the trash where there is one (#45)

## [0.2.0] - 2026-12-28

### Added

- "Report an Issue" in the About view and the Command Palette: opens a new GitHub issue in your browser, with the versions, system and settings filled in. Nothing is sent until you submit it (#42)

## [0.1.0] - 2026-12-28

### Added

- Skill Relay icon in the Activity Bar, opening the Workflow graph (#2)
- About view stating that Skill Relay is made by Orlika Labs, and is not affiliated with or endorsed by Matt Pocock (#2, #10)
- Default Skill Pack with five Default Workflows (New feature, Build a ticket, Bug fix, Refactor, PR review) that follow the flows mattpocock-skills recommends, each shown as a graph with its branches (#3, #25)
- Steps can have a plain title and a description, shown in the graph along with the Skill's name. Those of the Default Workflows do. A graph too wide to be readable as a whole opens at the current Step (#25)
- A Workflow Run that no longer fits its Workflow says that the Workflow may have changed (#25)
- Notification when Skills that the Default Skill Pack needs are not installed in Claude Code, with a link to install them (#3)
- "Allow Loops" setting, off by default, for Workflows whose Steps lead back to earlier ones (#3)
- Workflow Runs: start one from a Workflow, optionally linked to a Ticket, mark its Steps done or skip them, and choose the path at each branch. Runs are listed in the sidebar and saved as files in `.skill-relay/runs/`, so they can be resumed later and shared (#4)
- "Keep Runs Out Of Git" setting, off by default, which adds the Runs folder to `.gitignore` (#4)
- The current Step follows Claude Code: when it starts a Skill of the Workflow Run you last started or opened, the Run moves to that Step. The path at a branch stays yours to choose, by clicking it or by typing the Skill's command (#5)
- Question Cards: when a Skill asks a round of questions during a Workflow Run, each one is shown as a card where you write your Answer or accept the recommendation. Your Answers go together to the integrated terminal running Claude Code, or to the clipboard when it runs elsewhere, and are saved in the Run (#6)
- "Start in Claude Code" on the current Step: types its Skill's command into the integrated terminal running Claude Code, or copies it to the clipboard when that terminal can't be determined (#18)
- "Launch Claude Code and start" on the current Step when Claude Code isn't running in the workspace: opens a terminal and starts Claude Code there with the Step's Skill (#20)
- Setup view in the sidebar: shows whether the repo passes the Skill Pack's Setup Checks and whether its Skills are installed in Claude Code, with a button that runs the Project Setup when a check fails (#7)
- Workflow Recommendation: describe what you want to do, and Claude Code recommends a Workflow with its reason and the alternatives, each of which you can start from there. The first request adds a small Skill, `skill-relay-recommend`, to your Claude Code folder (#8)
- Your own Skill Packs: YAML files in `.skill-relay/packs/`, in a repo or in your home folder. Their Workflows are listed by pack next to the Default Workflows and can use any Skill installed in Claude Code. A pack with errors is reported without affecting the others (#9)
- "Remote Control" setting, off by default: when Skill Relay launches Claude Code, it turns on Remote Control, so you can follow and continue the session from the Claude app on your phone (#11)
- Claude Code is launched even when it already runs in the background for the workspace. The Workflow Recommendation also launches it when it only runs outside VS Code's terminals (#29)
- `/skill-relay`, a Skill to type in Claude Code: it lists where you are in the active Workflow Run, with the command that starts the current Step, for example when you continue the session from your phone. It is added to your Claude Code folder when you start or open a Run; a session that was already open may need a restart to know it (#11)
