import type { AgentInstructions } from "./index";
import { PROGRESS_FILE } from "./progressFile";
import { stepName, type Step, type Workflow } from "./skillPack";
import type { Translate } from "./translate";
import { hintAt } from "./runProgress";
import { positionOf, stepsOnTheWay, type WorkflowRun } from "./workflowRun";

const MARKS = { done: "✅", skipped: "⏭️", "in progress": "▶️" };

/** Tells any Agent how to show the list when the user asks for it. */
export const progressInstructions = (): AgentInstructions => ({
  name: "skill-relay",
  description: "Shows where the user is in their Workflow. Used with the Skill Relay extension.",
  text: `# Show where the user is in the Workflow

Read the file \`${PROGRESS_FILE}\` at the root of the project, and reply with its content exactly as it is, and nothing else. Read it again each time: it changes.

If there is no such file, reply only that Skill Relay has no progress to show for this folder, and that a Workflow Run can be started or opened in Skill Relay, in VS Code.

Only show. Don't look at other files, don't change any, don't start any Skill, don't go on with other work and don't advise what to do.`,
});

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
