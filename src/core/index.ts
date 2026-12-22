/**
 * Skill Relay Core: agent-neutral, with no VS Code dependency.
 * Agent events come in through an Agent Adapter, user actions come in from views,
 * and the state to display goes out to views.
 */

export interface AgentAdapter {
  readonly name: string;
}

export interface Step {
  id: string;
  skill: string;
}

export interface Workflow {
  id: string;
  title: string;
  steps: Step[];
}

export interface ViewState {
  workflow: Workflow;
}

/** Messages a view sends to the Core. */
export type FromView = { type: "ready" };

/** Messages the Core sends to a view. */
export type ToView = { type: "state"; state: ViewState };

export interface ViewPort {
  post(message: ToView): void;
}

// Walking skeleton: a single built-in Workflow until the Default Skill Pack is loaded (#3).
const skeletonWorkflow: Workflow = {
  id: "new-feature",
  title: "New feature",
  steps: [{ id: "grill", skill: "grill-with-docs" }],
};

export interface CoreDeps {
  adapter: AgentAdapter;
  /** Translates a user-facing English string; the shell plugs in VS Code's l10n. */
  translate: (message: string) => string;
}

export function createCore({ translate }: CoreDeps) {
  const state = (): ViewState => ({
    workflow: { ...skeletonWorkflow, title: translate(skeletonWorkflow.title) },
  });

  return {
    attachView(view: ViewPort) {
      return {
        receive(message: FromView): void {
          if (message.type === "ready") {
            view.post({ type: "state", state: state() });
          }
        },
      };
    },
  };
}
