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

interface AgentOfRun {
  name: string;
  /** Whether the Run has a session of its own to go on with, even one that has ended. */
  hasSession: boolean;
  /** The id of the Step that it has reported as finished, as long as that can go back in progress. */
  finished?: string;
}

export const STATE_LABELS: Record<StepState, string> = { "in progress": "In progress", done: "Done", skipped: "Skipped" };

/** Adds a Workflow Run's progress, and what the user can do next, to the graph of its Workflow. */
export function showProgress(
  graph: WorkflowGraph,
  runId: string,
  run: WorkflowRun,
  workflow: Workflow,
  agent: AgentOfRun,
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
        const actions = [
          ...(position.at !== "end" && position.step.id === node.id ? actionsAt(position, runId, agent, translate) : []),
          ...(agent.finished === node.id ? [{ label: translate("Not finished yet"), message: { type: "reopenStep", runId, stepId: node.id } } as const] : []),
        ];
        return {
          ...node,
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
  };
}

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
    agent.hasSession
      ? { label: translate("Start in {0}", agent.name), message: { type: "startSkill", runId, stepId: step.id } }
      : { label: translate("Start in a new terminal"), message: { type: "startInNewSession", runId, stepId: step.id } },
    { label: translate("Mark Done"), message: { type: "finishStep", runId, stepId: step.id, state: "done" } },
    { label: translate("Skip"), message: { type: "finishStep", runId, stepId: step.id, state: "skipped" } },
  ];
}

/** What the user should know or do there. */
export function hintAt(position: RunPosition, translate: Translate): string | undefined {
  if (position.at === "branch") return translate("Choose the path to take after {0}", stepName(position.step, translate));
  if (position.at === "step") return undefined;
  const { afterwards } = position.step;
  return afterwards ? translate("This Workflow Run is finished. {0}", translate(afterwards)) : translate("This Workflow Run is finished");
}
