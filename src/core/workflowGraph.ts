import type { FromView } from "./index";
import type { Workflow } from "./skillPack";
import type { Translate } from "./translate";
import { walkSteps } from "./walkSteps";
import type { StepState } from "./workflowRun";

/** Columns count from 0 on the left; rows are centred on 0 and may be fractional. */
export interface GridPosition {
  column: number;
  row: number;
}

export interface GraphNode extends GridPosition {
  /** The Step's id. */
  id: string;
  skill: string;
  /** What the Step is for, in plain words. */
  title?: string;
  /** What happens in this Step. */
  description?: string;
  /** Only in a Workflow Run, for a Step that has been reached. */
  progress?: { state: StepState; label: string };
  /** What the user can do from this Step, in a Workflow Run. */
  actions?: StepAction[];
}

export interface StepAction {
  label: string;
  /** To send to the Core when the user chooses this action. */
  message: FromView;
}

export interface GraphEdge {
  from: string;
  to: string;
  label?: string;
  /** Free positions to pass through, one per column the edge skips, so that it never runs behind a Step. */
  via: GridPosition[];
  /** Only when the edge leads back to an earlier Step: a free row, below every Step, to go back along. */
  loopRow?: number;
  /** Only in a Workflow Run, for a path it has followed. */
  taken?: true;
}

export interface WorkflowGraph {
  workflowId: string;
  title: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
}

/** Lays out a Workflow left to right, apart from the edges that loop back. */
export function layOutWorkflow(workflow: Workflow, translate: Translate): WorkflowGraph {
  const { steps } = workflow;
  const edges: Omit<GraphEdge, "via">[] = steps.flatMap((step) =>
    step.next.map(({ step: to, when }) => ({ from: step.id, to, ...(when && { label: translate(when) }) })),
  );

  const { loops } = walkSteps(steps);
  const loopOf = (edge: { from: string; to: string }) =>
    loops.find(({ from, to }) => from === edge.from && to === edge.to);
  const forwardEdges = edges.filter((edge) => !loopOf(edge));

  // Each Step goes one column after the last Step that leads forward to it.
  const columns = new Map<string, number>();
  const columnOf = (id: string): number => {
    let column = columns.get(id);
    if (column === undefined) {
      column = Math.max(-1, ...forwardEdges.filter((edge) => edge.to === id).map((edge) => columnOf(edge.from))) + 1;
      columns.set(id, column);
    }
    return column;
  };

  // A column has one slot for each Step in it and for each edge passing through it.
  const slots: unknown[][] = [];
  const addSlot = (column: number, occupant: unknown) => (slots[column] ??= []).push(occupant);
  const skippedBy = (edge: { from: string; to: string }): number[] => {
    const first = columnOf(edge.from) + 1;
    return Array.from({ length: columnOf(edge.to) - first }, (_, i) => first + i);
  };
  for (const step of steps) addSlot(columnOf(step.id), step);
  for (const edge of forwardEdges) for (const column of skippedBy(edge)) addSlot(column, edge);

  const positionIn = (column: number, occupant: unknown): GridPosition => ({
    column,
    row: slots[column].indexOf(occupant) - (slots[column].length - 1) / 2,
  });

  const lastRow = (Math.max(...slots.map((column) => column.length)) - 1) / 2;
  const route = (edge: Omit<GraphEdge, "via">): GraphEdge => {
    const loop = loopOf(edge);
    if (loop) return { ...edge, via: [], loopRow: lastRow + 1 + loops.indexOf(loop) };
    return { ...edge, via: skippedBy(edge).map((column) => positionIn(column, edge)) };
  };

  return {
    workflowId: workflow.id,
    title: translate(workflow.title),
    nodes: steps.map((step) => ({
      id: step.id,
      skill: step.skill,
      ...(step.title && { title: translate(step.title) }),
      ...(step.description && { description: translate(step.description) }),
      ...positionIn(columnOf(step.id), step),
    })),
    edges: edges.map(route),
  };
}
