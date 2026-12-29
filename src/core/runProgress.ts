import { stepName, type Workflow } from "./skillPack";
import { ticketUrl } from "./ticket";
import type { Translate } from "./translate";
import type { StepAction, WorkflowGraph } from "./workflowGraph";
import { positionOf, type RunPosition, type StepState, type WorkflowRun } from "./workflowRun";

export interface RunProgress {
  id: string;
  ticket?: { label: string; url?: string };
  /** What the work is about, in the user's words. */
  description?: string;
}

const STATE_LABELS: Record<StepState, string> = { "in progress": "In progress", done: "Done", skipped: "Skipped" };

/** Adds a Workflow Run's progress, and what the user can do next, to the graph of its Workflow. */
export function showProgress(
  graph: WorkflowGraph,
  runId: string,
  run: WorkflowRun,
  workflow: Workflow,
  /** `ready` when starting a Step doesn't have to launch the Agent as if for the first time. */
  agent: { name: string; ready: boolean },
  translate: Translate,
): { graph: WorkflowGraph; run: RunProgress; hint?: string } {
  const position = positionOf(run, workflow);
  const hint = hintAt(position, translate);
  const nextOf = new Map(workflow.steps.map(({ id, next }) => [id, next]));

  return {
    graph: {
      ...graph,
      nodes: graph.nodes.map((node) => {
        const state = run.steps[node.id];
        return {
          ...node,
          ...(state && { progress: { state, label: translate(STATE_LABELS[state]) } }),
          ...(position.at !== "end" &&
            position.step.id === node.id && { actions: actionsAt(position, runId, agent, translate) }),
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
  };
}

function actionsAt(
  position: Exclude<RunPosition, { at: "end" }>,
  runId: string,
  agent: { name: string; ready: boolean },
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
    agent.ready
      ? { label: translate("Start in {0}", agent.name), message: { type: "startSkill", runId, stepId: step.id } }
      : { label: translate("Launch {0} and start", agent.name), message: { type: "launchAgent", runId, stepId: step.id } },
    { label: translate("Mark Done"), message: { type: "finishStep", runId, stepId: step.id, state: "done" } },
    { label: translate("Skip"), message: { type: "finishStep", runId, stepId: step.id, state: "skipped" } },
  ];
}

/** What the user should know or do there. */
export function hintAt(position: RunPosition, translate: Translate): string | undefined {
  if (position.at === "branch") return translate("Choose the path to take after {0}", stepName(position.step, translate));
  if (position.at === "end") return translate("This Workflow Run is finished");
  return undefined;
}
