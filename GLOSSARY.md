# Glossary

## Skill

A packaged set of instructions an **Agent** follows for one kind of task (e.g. grilling, tdd, code-review). The unit a **Workflow** is built from. Any Skill installed in the Agent can be used, not only the default ones.

## Workflow

An ordered, possibly branching, chain of **Skills** serving one goal, where the output of one Skill feeds the next (e.g. *Build a ticket*: implement → pr → retro). Shown as a graph whose nodes are **Steps**. At a branch, the Agent may suggest a path, but the user always chooses it: by following the suggestion, in the graph or by starting a path's Skill themselves. Steps may lead back to earlier ones only when the user allows loops; starting an earlier Step's Skill again takes a **Workflow Run** back to it in any case.

## Step

One position in a **Workflow**: a single **Skill** to run at that point. It may have a title and a description that say in plain words what it is for, and one that ends its Workflow may say how to go on from there. The same Skill may appear as several Steps in different Workflows. A Step can also be added to a single **Workflow Run**, which leaves its Workflow as it is: an *extra Step*, which the user accepts from a **Next Step Suggestion**. It follows the Step that was just finished, and the Run then goes on with what was next before. A Skill that the Agent itself starts meanwhile is a part of the extra Step. The user finishes, skips or starts the current Step in the graph, starts the one that the Agent suggests from its suggestion, or does so with a command in a **Session**: that of the Run, or one that belongs to none, for the active Run or the one that its terminal was opened for. In a Session whose Run has finished, these commands change nothing. A Step that the **Agent** has reported as finished isn't final yet: until the next one starts, it is in progress again when the user writes in the Session or says that it isn't finished. The command that finishes a Step then confirms this one, and after the Session was cleared, a message no longer reopens it. A Step that the user has finished stays so. One that was skipped, by the user or on a suggestion that they accepted, can still be started later, also after the Run has ended: the Run goes back to it, and the Steps after it count as not reached.

## Skill Pack

A set of **Skills** together with the **Workflows** built from them, its **Setup Checks**, and how its **Question Rounds** are written. It may also name where its Skills come from (its *namespace*, such as a plugin), to tell them apart from other Skills of the same name, and the page that explains how to install them. Users can add their own or third-party Skill Packs, to one repo or, in their home folder, for all their repos. A Skill Pack refers to Skills installed in the Agent; it does not contain copies of them.

## Default Skill Pack

The Skill Pack that ships out of the box, built on the open-source mattpocock-skills, with its **Default Workflows**. A starting point, not the product's identity: the product is not affiliated with or endorsed by Matt Pocock.

## Default Workflows

The Workflows provided by the **Default Skill Pack**.

## Agent

The AI coding assistant that actually runs Skills (Claude Code first; others later). It may be billed per token or by a fixed monthly subscription — the product must work with either.

## Session

One conversation with the **Agent**, normally in one terminal. It belongs to at most one **Workflow Run**, and moves only that one. When the user clears it, the Agent goes on in a new, empty Session, which takes its place in the Run. A Session that belongs to none can be one the user opened themselves, or one for a **Workflow Recommendation** or the **Project Setup**.

## Agent Adapter

The part that knows how to talk to one specific **Agent**: list its installed Skills, follow its session to find the current Step and Question Rounds, send Answers back, start a Skill when the user asks for it, launching the Agent if need be, tell it at launch how to report the end of a **Step**, and install the product's own instructions: for the Workflow Recommendation, and for showing the unfinished **Workflow Runs** and their progress. One Adapter per supported Agent.

## Observer Mode

The user runs the **Agent** themselves, in their own terminal, which the product can open for them when they ask; the product follows the session from the outside, hands Answers back to it, and starts a **Step**'s **Skill** in it only when the user asks.

## Host Mode

The product starts and runs the **Agent** itself, and the whole conversation happens inside the product. (Planned, not in the first version.)

## Workflow Run

One execution of a **Workflow** for one piece of work: what it is about, in the user's words or as a **Ticket**, which Steps are done, skipped or in progress, which were added or skipped on the Agent's suggestion and why, and the Answers given along the way. Shared with the repo, so teammates and Agents can see it. Each Run has its own **Session**, which starts without knowing about earlier work, and moves along as the Agent starts Skills there. Several Runs can be under way at once. The *active* Run is the unfinished one the user last started, opened or switched to from the Agent: as long as it has no Session, or one that has ended, it takes the one in which the user starts a Skill (other than the one for the **Project Setup**) or types the command that starts its current Step, unless that one runs in a new terminal opened for another Run. A Run is finished after the last Step on its path, and gives up its Session. When the Agent has reported that Step as finished, a message in the Session still reopens the Run, as long as no other Run uses that Session. Accepting an extra Step that the Agent suggests at the end, or starting a skipped one by its button, puts the Run back to work in any case. A Run that the user ended, also by accepting the Agent's suggestion to end it, isn't reopened by a message. The last Step may say how to go on, such as with a Run for each **Ticket** just written. Where it does, the user also finishes the Run by starting a Skill that is only on another path and doesn't lead back to that Step.

## Issue Tracker

Where a project's work items live (GitHub Issues, GitLab Issues, local markdown files, or something else), as chosen during **Project Setup**.

## Ticket

One work item in the **Issue Tracker**. A **Workflow Run** may be linked to a Ticket.

## Project Setup

The one-time preparation a **Skill Pack** needs in a repo before its Skills work properly (for the Default Skill Pack: choosing the Issue Tracker and recording where the domain docs live).

## Setup Check

A test, declared by a **Skill Pack**, of whether **Project Setup** has been done in the current repo. A failing check offers to run the pack's setup.

## Workflow Recommendation

The suggestion of which **Workflow** best fits the user's request. Produced by the Agent itself, never by a separate paid call.

## Next Step Suggestion

What the **Agent** says at the end of a **Step**: that it is finished, and which Step it would go on with and why. That may be one the **Workflow** plans, one to add to this **Workflow Run**, or a later one, skipping those before it. It may also be to end the Run, when none of the remaining Steps is needed or none is left. The user sees which Steps would be skipped before they agree. When it isn't clear which ones, since several ways lead there, nothing is suggested. The **Step** then counts as finished, but isn't final until the next one starts. The user decides whether to follow the suggestion.

## Question Round

A batch of numbered questions a Skill puts to the user in one go, each with a recommended answer (e.g. a grilling round).

## Question Card

The visual form of one question from a **Question Round**. The user writes their own **Answer** or accepts the recommendation as a shortcut. A round that can't be split into questions is shown as a single card with its original text.

## Answer

The user's response to one question in a Question Round. The Answers to a round are sent back to the Agent together.
