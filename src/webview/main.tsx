import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { BaseEdge, getBezierPath, getSmoothStepPath, Position, ReactFlow, type Edge, type EdgeProps, type Node } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import "./main.css";
import type { FromView, GraphEdge, GridPosition, ToView, ViewState, WorkflowGraph } from "../core";

declare function acquireVsCodeApi(): { postMessage(message: FromView): void };
const vscode = acquireVsCodeApi();

/** Pixels between grid positions; the column width leaves room for edge labels. */
const COLUMN_WIDTH = 300;
const ROW_HEIGHT = 120;
/** React Flow's default node width. */
const NODE_WIDTH = 150;

const toPixels = ({ column, row }: GridPosition) => ({ x: column * COLUMN_WIDTH, y: row * ROW_HEIGHT });

function App() {
  const [state, setState] = useState<ViewState>();

  useEffect(() => {
    const onMessage = (event: MessageEvent<ToView>) => {
      if (event.data.type === "state") setState(event.data.state);
    };
    window.addEventListener("message", onMessage);
    vscode.postMessage({ type: "ready" });
    return () => window.removeEventListener("message", onMessage);
  }, []);

  if (!state) return null;

  if (state.kind === "error") {
    return (
      <div className="error" role="alert">
        <h2>{state.title}</h2>
        <ul>
          {state.details.map((detail, i) => (
            <li key={i}>{detail}</li>
          ))}
        </ul>
      </div>
    );
  }

  const { workflows, graph } = state;
  return (
    <div className="app">
      <nav className="workflows">
        {workflows.map(({ id, title }) => (
          <button
            key={id}
            aria-pressed={id === graph.workflowId}
            onClick={() => vscode.postMessage({ type: "selectWorkflow", workflowId: id })}
          >
            {title}
          </button>
        ))}
      </nav>
      <div className="graph">
        {/* Remounted for each Workflow, so that it is fitted to the view again. */}
        <Graph key={graph.workflowId} graph={graph} />
      </div>
    </div>
  );
}

type RoutedEdgeType = Edge<Pick<GraphEdge, "via" | "loopRow">, "routed">;

/** Runs straight through each `via` position, as if a node were there, and curves in between. A loop goes back below. */
function RoutedEdge({ id, sourceX, sourceY, targetX, targetY, label, data }: EdgeProps<RoutedEdgeType>) {
  if (data?.loopRow !== undefined) {
    const [path, labelX, labelY] = getSmoothStepPath({
      sourceX,
      sourceY,
      sourcePosition: Position.Right,
      targetX,
      targetY,
      targetPosition: Position.Left,
      centerY: data.loopRow * ROW_HEIGHT,
    });
    return <BaseEdge id={id} path={path} label={label} labelX={labelX} labelY={labelY} />;
  }
  const via = (data?.via ?? []).map(toPixels);
  const starts = [{ x: sourceX, y: sourceY }, ...via.map(({ x, y }) => ({ x: x + NODE_WIDTH, y }))];
  const ends = [...via, { x: targetX, y: targetY }];
  const curves = starts.map((start, i) =>
    getBezierPath({
      sourceX: start.x,
      sourceY: start.y,
      sourcePosition: Position.Right,
      targetX: ends[i].x,
      targetY: ends[i].y,
      targetPosition: Position.Left,
    }),
  );
  // Each curve starts with a move; turning the later ones into lines joins them into one path.
  const path = curves.map(([curve], i) => (i === 0 ? curve : curve.replace(/^M/, "L"))).join(" ");
  const [, labelX, labelY] = curves[0];
  return <BaseEdge id={id} path={path} label={label} labelX={labelX} labelY={labelY} />;
}

const edgeTypes = { routed: RoutedEdge };

function Graph({ graph }: { graph: WorkflowGraph }) {
  const nodes: Node[] = graph.nodes.map(({ id, skill, column, row }) => ({
    id,
    position: toPixels({ column, row }),
    sourcePosition: Position.Right,
    targetPosition: Position.Left,
    data: { label: skill },
  }));
  // React Flow fits only nodes to the view, so invisible ones keep the routed edges from being cut off.
  const placeholders: Node[] = graph.edges.flatMap(({ from, to, via, loopRow }) =>
    [...via, ...(loopRow === undefined ? [] : [{ column: 0, row: loopRow }])].map((position) => ({
      id: `${from}->${to}@${position.column}`,
      position: toPixels(position),
      style: { visibility: "hidden" },
      data: { label: "" },
    })),
  );
  const edges: RoutedEdgeType[] = graph.edges.map(({ from, to, label, via, loopRow }) => ({
    id: `${from}->${to}`,
    source: from,
    target: to,
    label,
    type: "routed",
    data: { via, loopRow },
  }));

  return (
    // Read-only graph: focusable nodes would announce React Flow's untranslated editing instructions.
    <ReactFlow
      nodes={[...nodes, ...placeholders]}
      edges={edges}
      edgeTypes={edgeTypes}
      nodeOrigin={[0, 0.5]}
      nodesDraggable={false}
      nodesConnectable={false}
      nodesFocusable={false}
      edgesFocusable={false}
      disableKeyboardA11y
      fitView
      proOptions={{ hideAttribution: true }}
    />
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
