import type { Workflow } from "./skillPack";
import type { Translate } from "./translate";

/** Columns count from 0 on the left; rows are centred on 0 and may be fractional. */
export interface GridPosition {
  column: number;
  row: number;
}

export interface GraphNode extends GridPosition {
  /** The Step's id. */
  id: string;
  skill: string;
}

export interface GraphEdge {
  from: string;
  to: string;
  label?: string;
  /** Free positions to pass through, one per column the edge skips, so that it never runs behind a Step. */
  via: GridPosition[];
}

export interface WorkflowGraph {
  workflowId: string;
  title: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
}

/** Lays out a Workflow left to right. Its Steps must not loop, which Skill Pack loading guarantees. */
export function layOutWorkflow(workflow: Workflow, translate: Translate): WorkflowGraph {
  const { steps } = workflow;
  const edges: Omit<GraphEdge, "via">[] = steps.flatMap((step) =>
    step.next.map(({ step: to, when }) => ({ from: step.id, to, ...(when && { label: translate(when) }) })),
  );

  // Each Step goes one column after the last Step that leads to it.
  const columns = new Map<string, number>();
  const columnOf = (id: string): number => {
    let column = columns.get(id);
    if (column === undefined) {
      column = Math.max(-1, ...edges.filter((edge) => edge.to === id).map((edge) => columnOf(edge.from))) + 1;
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
  for (const edge of edges) for (const column of skippedBy(edge)) addSlot(column, edge);

  const positionIn = (column: number, occupant: unknown): GridPosition => ({
    column,
    row: slots[column].indexOf(occupant) - (slots[column].length - 1) / 2,
  });

  return {
    workflowId: workflow.id,
    title: translate(workflow.title),
    nodes: steps.map((step) => ({ id: step.id, skill: step.skill, ...positionIn(columnOf(step.id), step) })),
    edges: edges.map((edge) => ({ ...edge, via: skippedBy(edge).map((column) => positionIn(column, edge)) })),
  };
}
