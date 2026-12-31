import type { AgentInstructions } from "./index";
import { ANSWER_FILE, numberedFile, PROGRESS_FILE, RUNS_FILE } from "./progressFiles";
import type { RunSummary } from "./runList";
import { stepName, type Step, type Workflow } from "./skillPack";
import type { Translate } from "./translate";
import { hintAt, STATE_LABELS } from "./runProgress";
import { positionOf, stepsOnTheWay, type EndState, type WorkflowRun } from "./workflowRun";

const MARKS = { done: "✅", skipped: "⏭️", "in progress": "▶️" };

export const PROGRESS_SKILL = "skill-relay";

/** Tells any Agent how to show the user's Workflow Runs when asked to. `command` is what the user types for that, and `ownSession` stands for the id of the session. */
export const progressInstructions = (command: string, ownSession: string): AgentInstructions => ({
  name: PROGRESS_SKILL,
  description: "Shows where the user is in their Workflow, finishes, skips or starts a Step, and switches between Workflow Runs. Used with the Skill Relay extension.",
  text: `# Show the user's Workflow Runs

What to show depends on what the user typed after the command:

- Nothing: the file \`${PROGRESS_FILE}\`
- \`list\`: the file \`${RUNS_FILE}\`
- A number: the file \`${numberedFile("<number>")}\`, such as \`${numberedFile(2)}\` for \`2\`. The extension sees the number too and does the switching itself
- \`done\`, \`skip\` or \`start\`, in upper or lower case: the file \`${ANSWER_FILE}\`. The extension sees the command too, does the work itself and writes there what became of it. Your answer is only the text below the heading \`## ${ownSession}\`, up to the next such heading or the line with the time. Any other heading belongs to another session. As long as the file or that heading is missing, read the file again, up to five times and one after the other: the extension needs a moment
- \`help\` or anything else: the help below

The files are at the root of the project. Read the file again each time, since it changes. Reply with its content, with your answer or with the help, exactly as it is and nothing else.

If there is no such file, reply only that Skill Relay has nothing to show for this folder, and that a Workflow Run can be started or opened in Skill Relay, in VS Code. For a number, reply only that no unfinished Workflow Run has it, and that \`${command} list\` shows them. For \`done\`, \`skip\` or \`start\`, when there is no answer below your heading, reply only that Skill Relay has not answered, that it only can while VS Code is open on this folder, and that \`${command}\` shows where the Workflow Run is now, before typing the command again. Never say that a Step is done, skipped or started unless your answer says so.

Only show. Don't look at other files, don't change any, don't start any Skill, not for \`start\` either, don't go on with other work and don't advise what to do.

## Help

**Skill Relay**

- \`${command}\`: where you are in the active Workflow Run
- \`${command} list\`: your unfinished Workflow Runs, with their numbers
- \`${command} 2\`: switch to Workflow Run number 2
- \`${command} done\`: finish the current Step, or confirm the one that has just been reported as finished
- \`${command} skip\`: skip the current Step
- \`${command} start\`: start the current Step's Skill
- \`${command} help\`: this help

\`done\`, \`skip\` and \`start\` act on the Workflow Run of the session you type them in, or else on the active one. They and switching work while Skill Relay runs in VS Code.`,
});

/** What to do with the current Step: start it, or end it in this state. */
type StepCommand = "start" | EndState;
/** By what the user types. */
const STEP_COMMANDS = new Map<string, StepCommand>([["start", "start"], ["done", "done"], ["skip", "skipped"]]);

/** What to do with the current Step, if that is what the user typed. A phone's keyboard may start with a capital. */
export const readStepCommand = (args: string): StepCommand | undefined => STEP_COMMANDS.get(args.trim().toLowerCase());

/** Tells in the Agent's session that the Step has ended. */
export const tellEnded = (step: Step, state: EndState, translate: Translate): string =>
  `${MARKS[state]} ${stepName(step, translate)}: ${translate(STATE_LABELS[state])}`;

/** What the Agent finds in the file with the outcomes of commands: each below the id of the session that it is for. */
export const listOutcomes = (bySession: Map<string, string>): string => [...bySession].map(([session, text]) => `## ${session}\n\n${text}`).join("\n\n");

/** The unfinished Runs with their numbers, as short Markdown for the Agent's session. */
export function listUnfinished(runs: RunSummary[], activeRunId: string | undefined, command: string, translate: Translate): string {
  const lines = runs.map(({ id, title, ticket, status }, i) => {
    const text = [title, ticket, status].filter(Boolean).join(" · ");
    return `${i + 1}. ${id === activeRunId ? `${MARKS["in progress"]} **${text}**` : text}`;
  });
  return [
    `**${translate("Unfinished Workflow Runs")}**`,
    lines.join("\n"),
    translate("To switch to one, type its number after the command, such as {0}", `\`${command} 1\``),
  ].join("\n\n");
}

/** Where a Workflow Run stands, as a short Markdown list for the Agent's session. */
export function listProgress(
  run: WorkflowRun,
  workflow: Workflow,
  commandOf: (skill: string) => string | undefined,
  translate: Translate,
): string {
  const title = `**${translate(workflow.title)}**${run.ticket ? ` · ${run.ticket}` : ""}`;
  const nameOf = (step: Step) => stepName(step, translate);
  const target = (id: string) => workflow.steps.find((step) => step.id === id)!;

  const way = stepsOnTheWay(run, workflow);
  // A loop may have led back to before Steps that are done.
  const others = workflow.steps.filter((step) => run.steps[step.id] && !way.includes(step));
  const lines = [...others, ...way].map((step) => {
    const state = run.steps[step.id];
    const name = nameOf(step);
    if (!state) return `- ⬜ ${name}`;
    if (state === "in progress") return `- ${MARKS[state]} **${name}**${withCommand(commandOf(step.skill))}`;
    return `- ${MARKS[state]} ${name}${state === "skipped" ? ` (${translate("Skipped")})` : ""}`;
  });

  const position = positionOf(run, workflow);
  const hint = hintAt(position, translate);
  const last = way[way.length - 1];
  if (position.at === "step" && last.next.length > 1 && !run.paths?.[last.id]) {
    lines.push(`- ${translate("Then one of: {0}", last.next.map(({ step }) => nameOf(target(step))).join(", "))}`);
  }
  const paths =
    position.at === "branch"
      ? position.step.next.map(({ step: id, when }) => {
          const step = target(id);
          return `- ${when ? `${translate(when)} → ` : ""}**${nameOf(step)}**${withCommand(commandOf(step.skill))}`;
        })
      : [];
  return [title, lines.join("\n"), ...(hint ? [paths.length > 0 ? `${hint}:` : hint] : []), ...(paths.length > 0 ? [paths.join("\n")] : [])].join("\n\n");
}

const withCommand = (command: string | undefined) => (command ? `: \`${command}\`` : "");
