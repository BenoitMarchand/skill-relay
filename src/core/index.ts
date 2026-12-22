/**
 * Skill Relay Core: agent-neutral, with no VS Code dependency.
 * Agent events come in through an Agent Adapter, user actions come in from views,
 * and the state to display goes out to views.
 */

import { loadSkillPack } from "./skillPack";
import { layOutWorkflow, type WorkflowGraph } from "./workflowGraph";

export type { GraphEdge, GraphNode, WorkflowGraph } from "./workflowGraph";

export interface AgentAdapter {
  readonly name: string;
}

export interface WorkflowSummary {
  id: string;
  title: string;
}

export type ViewState =
  | {
      kind: "workflows";
      workflows: WorkflowSummary[];
      /** The Workflow being viewed. */
      graph: WorkflowGraph;
    }
  | { kind: "error"; title: string; details: string[] };

/** Messages a view sends to the Core. */
export type FromView = { type: "ready" } | { type: "selectWorkflow"; workflowId: string };

/** Messages the Core sends to a view. */
export type ToView = { type: "state"; state: ViewState };

export interface ViewPort {
  post(message: ToView): void;
}

export interface CoreDeps {
  adapter: AgentAdapter;
  /** Translates a user-facing English string, filling `{0}`-style placeholders; the shell plugs in VS Code's l10n. */
  translate: (message: string, ...args: (string | number)[]) => string;
  /** The Default Skill Pack's YAML manifest. */
  defaultSkillPack: string;
}

export function createCore({ translate, defaultSkillPack }: CoreDeps) {
  const loaded = loadSkillPack(defaultSkillPack, translate);
  const workflows = loaded.ok ? loaded.pack.workflows : [];

  return {
    attachView(view: ViewPort) {
      let viewed = workflows[0];

      const state = (): ViewState =>
        loaded.ok
          ? {
              kind: "workflows",
              workflows: workflows.map(({ id, title }) => ({ id, title: translate(title) })),
              graph: layOutWorkflow(viewed, translate),
            }
          : { kind: "error", title: translate("The Default Skill Pack can't be loaded"), details: loaded.errors };

      return {
        receive(message: FromView): void {
          if (message.type === "selectWorkflow") {
            viewed = workflows.find(({ id }) => id === message.workflowId) ?? viewed;
          }
          view.post({ type: "state", state: state() });
        },
      };
    },
  };
}
