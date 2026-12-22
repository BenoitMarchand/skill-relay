import type { Workflow } from "./skillPack";

export interface GraphNode {
  /** The Step's id. */
  id: string;
  skill: string;
  /** Grid position. Columns count from 0 on the left; rows are centred on 0 and may be fractional. */
  column: number;
  row: number;
}

export interface GraphEdge {
  from: string;
  to: string;
  label?: string;
}

export interface WorkflowGraph {
  workflowId: string;
  title: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
}

/** Lays out a Workflow left to right. Its Steps must not loop, which Skill Pack loading guarantees. */
export function layOutWorkflow(workflow: Workflow, translate: (message: string) => string): WorkflowGraph {
  const { steps } = workflow;
  const edges: GraphEdge[] = steps.flatMap((step) =>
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

  // An edge that skips columns also takes a slot in each of them, so that no Step sits on top of it.
  const slots: (string | null)[][] = [];
  const addSlot = (column: number, stepId: string | null) => (slots[column] ??= []).push(stepId);
  for (const step of steps) addSlot(columnOf(step.id), step.id);
  for (const edge of edges) {
    for (let column = columnOf(edge.from) + 1; column < columnOf(edge.to); column++) addSlot(column, null);
  }

  return {
    workflowId: workflow.id,
    title: translate(workflow.title),
    nodes: steps.map(({ id, skill }) => {
      const column = columnOf(id);
      return { id, skill, column, row: slots[column].indexOf(id) - (slots[column].length - 1) / 2 };
    }),
    edges,
  };
}
