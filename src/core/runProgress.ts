import type { Suggestion } from "./agentFinishes";
import type { RecommendedOption } from "./recommendation";
import { isExtra, withExtraSteps } from "./extraSteps";
import type { Workflow } from "./skillPack";
import { skippedBefore } from "./stepDetection";
import { ticketUrl } from "./ticket";
import type { Translate } from "./translate";
import { layOutWorkflow, type StepAction, type WorkflowGraph } from "./workflowGraph";
import { nameInRun, positionOf, type RunPosition, type StepState, type WorkflowRun } from "./workflowRun";

export interface RunProgress {
  id: string;
  ticket?: { label: string; url?: string };
  /** What the work is about, in the user's words. */
  description?: string;
}

interface AgentOfRun {
  name: string;
  /** Whether the Run has a session of its own to go on with, even one that has ended. */
  hasSession: boolean;
  /** The id of the Step that it has reported as finished, as long as that can go back in progress. */
  finished?: string;
  suggested?: Suggestion;
}

export const STATE_LABELS: Record<StepState, string> = { "in progress": "In progress", done: "Done", skipped: "Skipped" };

/** The graph of a Workflow Run: its Workflow with its extra Steps, its progress, and what the user can do next. */
export function showProgress(
  runId: string,
  given: WorkflowRun,
  givenWorkflow: Workflow,
  agent: AgentOfRun,
  translate: Translate,
): { graph: WorkflowGraph; run: RunProgress; hint?: string; suggestion?: RecommendedOption } {
  const { run, workflow } = withExtraSteps(given, givenWorkflow);
  const graph = layOutWorkflow(workflow, translate);
  const position = positionOf(run, workflow);
  const hint = hintAt(run, workflow, translate);
  const titleOf = (id: string, title?: string) => {
    const step = workflow.steps.find((one) => one.id === id)!;
    const name = nameInRun(step, run, workflow, translate);
    // Without a title, the view shows the Skill.
    return name === step.skill ? title : name;
  };
  const skipped = new Set(skippedBefore(run, workflow).map(({ id }) => id));
  const nextOf = new Map(workflow.steps.map(({ id, next }) => [id, next]));

  return {
    graph: {
      ...graph,
      nodes: graph.nodes.map((node) => {
        const state = run.steps[node.id];
        const actions = [
          ...(position.at !== "end" && position.step.id === node.id ? actionsAt(position, runId, agent, translate) : []),
          ...(skipped.has(node.id) ? [{ label: startLabel(agent, translate), message: { type: "startSkipped", runId, stepId: node.id } } as const] : []),
          ...(agent.finished === node.id ? [{ label: translate("Not finished yet"), message: { type: "reopenStep", runId, stepId: node.id } } as const] : []),
        ];
        const title = titleOf(node.id, node.title);
        return {
          ...node,
          ...(title && { title }),
          ...(state && { progress: { state, label: translate(STATE_LABELS[state]) } }),
          ...(actions.length > 0 && { actions }),
        };
      }),
      edges: graph.edges.map((edge) => {
        const state = run.steps[edge.from];
        const left = state === "done" || state === "skipped";
        const taken = left && (nextOf.get(edge.from)?.length === 1 || run.paths?.[edge.from] === edge.to);
        return taken ? { ...edge, taken } : edge;
      }),
    },
    run: {
      id: runId,
      ...(run.ticket && { ticket: { label: run.ticket, url: ticketUrl(run.ticket) } }),
      ...(run.description && { description: run.description }),
    },
    ...(hint && { hint }),
    ...(agent.suggested && { suggestion: showSuggestion(agent.suggested, runId, givenWorkflow, agent, translate) }),
  };
}

function showSuggestion({ step, skipped, reason, accepted }: Suggestion, runId: string, workflow: Workflow, agent: AgentOfRun, translate: Translate): RecommendedOption {
  const names = skipped.map((one) => nameInRun(one, accepted, workflow, translate));
  const skips = names.length > 0 && { skips: translate("Skips: {0}", names.join(", ")) };
  if (!step) {
    return {
      title: translate("End this Workflow Run"),
      reason,
      ...skips,
      badge: translate("Recommended"),
      actions: [{ label: translate("End Workflow Run"), message: { type: "followSuggestion", runId } }],
    };
  }
  return {
    title: nameInRun(step, accepted, workflow, translate),
    reason,
    ...skips,
    badge: isExtra(accepted, step.id) ? translate("Recommended extra Step, for this Workflow Run only") : translate("Recommended"),
    actions: [{ label: startLabel(agent, translate), message: { type: "followSuggestion", runId, stepId: step.id } }],
  };
}

const startLabel = ({ name, hasSession }: AgentOfRun, translate: Translate): string =>
  hasSession ? translate("Start in {0}", name) : translate("Start in a new terminal");

function actionsAt(
  position: Exclude<RunPosition, { at: "end" }>,
  runId: string,
  agent: AgentOfRun,
  translate: Translate,
): StepAction[] {
  const { step } = position;
  if (position.at === "branch") {
    return step.next.map(({ step: to, when }) => ({
      label: when ? translate(when) : to,
      message: { type: "choosePath", runId, from: step.id, to },
    }));
  }
  return [
    { label: startLabel(agent, translate), message: { type: agent.hasSession ? "startSkill" : "startInNewSession", runId, stepId: step.id } },
    { label: translate("Mark Done"), message: { type: "finishStep", runId, stepId: step.id, state: "done" } },
    { label: translate("Skip"), message: { type: "finishStep", runId, stepId: step.id, state: "skipped" } },
  ];
}

/** What the user should know or do there. */
export function hintAt(run: WorkflowRun, workflow: Workflow, translate: Translate): string | undefined {
  const position = positionOf(run, workflow);
  if (position.at === "branch") return translate("Choose the path to take after {0}", nameInRun(position.step, run, workflow, translate));
  if (position.at === "step") return undefined;
  const { afterwards } = position.step;
  return afterwards ? translate("This Workflow Run is finished. {0}", translate(afterwards)) : translate("This Workflow Run is finished");
}
