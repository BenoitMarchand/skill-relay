import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Position, ReactFlow, type Edge, type Node } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import "./main.css";
import type { FromView, ToView, ViewState, WorkflowGraph } from "../core";

declare function acquireVsCodeApi(): { postMessage(message: FromView): void };
const vscode = acquireVsCodeApi();

/** Pixels between grid positions; the column width leaves room for edge labels. */
const COLUMN_WIDTH = 300;
const ROW_HEIGHT = 120;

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

function Graph({ graph }: { graph: WorkflowGraph }) {
  const nodes: Node[] = graph.nodes.map(({ id, skill, column, row }) => ({
    id,
    position: { x: column * COLUMN_WIDTH, y: row * ROW_HEIGHT },
    sourcePosition: Position.Right,
    targetPosition: Position.Left,
    data: { label: skill },
  }));
  const edges: Edge[] = graph.edges.map(({ from, to, label }) => ({
    id: `${from}->${to}`,
    source: from,
    target: to,
    label,
  }));

  return (
    // Read-only graph: focusable nodes would announce React Flow's untranslated editing instructions.
    <ReactFlow
      nodes={nodes}
      edges={edges}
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
