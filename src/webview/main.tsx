import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { ReactFlow, type Edge, type Node } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import type { FromView, ToView, ViewState } from "../core";

declare function acquireVsCodeApi(): { postMessage(message: FromView): void };
const vscode = acquireVsCodeApi();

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

  const { steps } = state.workflow;
  const nodes: Node[] = steps.map((step, i) => ({
    id: step.id,
    position: { x: i * 220, y: 0 },
    data: { label: step.skill },
  }));
  const edges: Edge[] = steps.slice(1).map((step, i) => ({
    id: `${steps[i].id}->${step.id}`,
    source: steps[i].id,
    target: step.id,
  }));

  return (
    <div style={{ height: "100vh", display: "flex", flexDirection: "column" }}>
      <h2 style={{ margin: "12px 16px" }}>{state.workflow.title}</h2>
      <div style={{ flex: 1 }}>
        {/* Read-only graph: focusable nodes would announce React Flow's untranslated editing instructions. */}
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodesFocusable={false}
          edgesFocusable={false}
          disableKeyboardA11y
          fitView
          proOptions={{ hideAttribution: true }}
        />
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
