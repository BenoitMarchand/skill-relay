/**
 * Skill Relay Core: agent-neutral, with no VS Code dependency.
 * Agent events come in through an Agent Adapter, user actions come in from views,
 * and the state to display goes out to views.
 */

import { loadSkillPack } from "./skillPack";
import type { Translate } from "./translate";
import { layOutWorkflow, type WorkflowGraph } from "./workflowGraph";

export type { GraphEdge, GraphNode, GridPosition, WorkflowGraph } from "./workflowGraph";

export interface InstalledSkill {
  name: string;
  /** Tells apart Skills of the same name, for example the plugin a Skill comes from. */
  namespace?: string;
}

export interface AgentAdapter {
  readonly name: string;
  /** The Skills the Agent can run. The same Skill may be listed more than once. */
  listSkills(): Promise<InstalledSkill[]>;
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
  translate: Translate;
  /** The Default Skill Pack's YAML manifest. */
  defaultSkillPack: string;
  /** Whether the Steps of a Workflow may lead back to earlier ones. */
  allowLoops: boolean;
}

/** Ready to show to the user. */
export interface MissingSkillsNotice {
  message: string;
  /** The web page that explains how to install them. */
  installUrl?: string;
}

export function createCore({ adapter, translate, defaultSkillPack, allowLoops }: CoreDeps) {
  const load = (allow: boolean) => loadSkillPack(defaultSkillPack, translate, allow);
  let loaded = load(allowLoops);
  const refreshers = new Set<() => void>();

  return {
    attachView(view: ViewPort) {
      let viewedId: string | undefined;

      const state = (): ViewState => {
        if (!loaded.ok) {
          return { kind: "error", title: translate("The Default Skill Pack can't be loaded"), details: loaded.errors };
        }
        const { workflows } = loaded.pack;
        return {
          kind: "workflows",
          workflows: workflows.map(({ id, title }) => ({ id, title: translate(title) })),
          graph: layOutWorkflow(workflows.find(({ id }) => id === viewedId) ?? workflows[0], translate),
        };
      };
      const refresh = () => view.post({ type: "state", state: state() });
      refreshers.add(refresh);

      return {
        receive(message: FromView): void {
          if (message.type === "selectWorkflow" && loaded.ok) {
            const exists = loaded.pack.workflows.some(({ id }) => id === message.workflowId);
            if (exists) viewedId = message.workflowId;
          }
          refresh();
        },
        /** Call once the view is closed. */
        detach(): void {
          refreshers.delete(refresh);
        },
      };
    },

    /** Reloads the Skill Pack and updates every view. */
    setAllowLoops(allow: boolean): void {
      loaded = load(allow);
      for (const refresh of refreshers) refresh();
    },

    /** Compares the Skill Pack with what is installed in the Agent. Undefined when nothing is missing. */
    async findMissingSkills(): Promise<MissingSkillsNotice | undefined> {
      if (!loaded.ok) return undefined;
      const { skills, namespace, installUrl } = loaded.pack;
      const installed = await adapter.listSkills();
      // Without a namespace, a Skill is one the user installed directly, which may be a copy of the pack's.
      const usable = installed.filter((skill) => skill.namespace === undefined || skill.namespace === namespace);
      const names = new Set(usable.map(({ name }) => name));
      const missing = skills.filter((skill) => !names.has(skill));
      if (missing.length === 0) return undefined;
      return {
        message: translate(
          "The Default Skill Pack needs Skills that are not installed in {0}: {1}",
          adapter.name,
          missing.join(", "),
        ),
        installUrl,
      };
    },
  };
}
