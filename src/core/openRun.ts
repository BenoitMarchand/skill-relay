import { readFileSync } from "node:fs";
import { afterEach, expect } from "vitest";
import { parse } from "yaml";
import { fakeAdapter } from "./fakeAdapter";
import { createCore, type AgentEvent, type InstalledSkill, type IsFree, type StartResult, type ViewState, type Work } from "./index";
import { memoryFiles } from "./memoryFiles";

/* For tests: a Workflow Run in a Core with a fake Agent, and what the user, the Agent and VS Code can do with it. */

const defaultSkillPack = readFileSync("skill-packs/default.yaml", "utf8");
const fromPlugin = (name: string): InstalledSkill => ({ name, namespace: "mattpocock-skills" });
export const pathOf = (id: string) => `.skill-relay/runs/${id}.yaml`;
export const NOT_FINISHED = "Not finished yet";

export const block = (content: string) => `The Step is finished.\n\n\`\`\`skill-relay-step\n${content}\n\`\`\``;
export const reportOf = (finished: string, more: object = { next: "pr", reason: "The tests pass." }) => block(JSON.stringify({ finished, ...more }));

/** What went wrong while the Agent was followed. */
const errors: unknown[] = [];
afterEach(() => expect(errors.splice(0)).toEqual([]));

/**
 * Opens VS Code on a repo with the Runs `run` and, when given, `other`. The user opens `run`, whose session is `s1` unless
 * `linked` is false.
 */
export async function openRun({
  run = { workflow: "build-ticket", steps: { implement: "in progress" } } as object,
  other = undefined as object | undefined,
  linked = true,
  allowLoops = false,
  /** The manifest of the repo's own Skill Pack `own`. */
  pack = undefined as object | undefined,
} = {}) {
  const files: Record<string, string> = {
    [pathOf("run")]: JSON.stringify({ startedAt: "2026-12-01T10:00:00Z", ...run }),
    ...(other && { [pathOf("other")]: JSON.stringify({ startedAt: "2026-12-02T10:00:00Z", ...other }) }),
    ...(pack && { ".skill-relay/packs/own.yaml": JSON.stringify(pack) }),
    ...(linked && { ".skill-relay/local/sessions.json": JSON.stringify({ run: "s1" }) }),
  };
  const agent = {
    startNew: async (): Promise<StartResult> => ({ session: "new" }),
    continueSession: async (session: string): Promise<StartResult> => ({ session }),
  };
  /** What was started in the Agent. */
  const started: { name: string; work: Work; session?: string }[] = [];
  let isFree!: IsFree;
  let emit!: (event: AgentEvent) => void;
  const load = async () => {
    const core = createCore({
      adapter: fakeAdapter({
        listSkills: async () => ["implement", "pr", "retro", "tdd", "improve-codebase-architecture", "to-tickets", "diagnosing-bugs", "code-review", "prototype"].map(fromPlugin),
        followSession: (listener) => ((emit = listener), () => {}),
        startNew: async ({ name }, work) => (started.push({ name, work }), agent.startNew()),
        continueSession: async (session, { name }, work) => (started.push({ name, work, session }), agent.continueSession(session)),
        ask: async (_, __, free) => ((isFree = free), "session"),
      }),
      translate: (message, ...args) => message.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)])),
      defaultSkillPack,
      allowLoops,
      repo: memoryFiles(files),
      keepRunsOutOfGit: false,
    });
    core.followAgent((error) => errors.push(error));
    await core.loadSkillPacks();
    await core.loadRuns();
    return core;
  };
  const core = await load();
  const finished: string[] = [];
  core.onRunFinished(({ id }) => finished.push(id));
  let state: ViewState | undefined;
  const view = core.attachView({ post: (message) => (state = message.state) });
  const open = (runId: string) => view.receive({ type: "selectRun", runId });
  const shown = () => {
    if (state?.kind !== "workflows") throw new Error(`Expected a graph, got ${JSON.stringify(state)}`);
    return state;
  };
  /** Lets what the events set off be saved. */
  const send = async (...events: AgentEvent[]) => {
    for (const event of events) emit(event);
    await new Promise((resolve) => setTimeout(resolve));
  };
  /** As the Adapter reports what the user types, in this order. */
  const typed = (skill: InstalledSkill, session: string, args?: string): AgentEvent[] => [
    { type: "userMessage", session, startsSkill: true },
    { type: "skillStarted", skill, startedBy: "user", session, ...(args && { args }) },
  ];
  const buttonsOf = (stepId: string) => (shown().graph.nodes.find(({ id }) => id === stepId)?.actions ?? []).map(({ label }) => label);
  await open("run");
  return {
    core,
    files,
    agent,
    started,
    /** The Runs that were told to be finished, one for each time. */
    finished,
    open,
    view,
    shown,
    send,
    says: (text: string, session = "s1", endsTurn = true) => send({ type: "agentMessage", text, endsTurn, session }),
    writes: (session = "s1") => send({ type: "userMessage", session }),
    types: (name: string, session = "s1") => send(...typed(fromPlugin(name), session)),
    command: (args: string, session = "s1") => send(...typed({ name: "skill-relay" }, session, args)),
    agentStarts: (name: string, session = "s1") => send({ type: "skillStarted", skill: fromPlugin(name), startedBy: "agent", session }),
    clears: (from: string, session: string) => send({ type: "sessionReplaced", from, session }),
    buttonsOf,
    click: async (stepId: string, label: string) => {
      const action = shown().graph.nodes.find(({ id }) => id === stepId)?.actions?.find((one) => one.label === label);
      if (!action) throw new Error(`${stepId} has no button "${label}", only: ${buttonsOf(stepId).join(", ")}`);
      await view.receive(action.message);
    },
    /** Follows the suggestion that is shown. */
    accept: async () => {
      const { suggestion } = shown();
      if (!suggestion) throw new Error("No suggestion is shown");
      await view.receive(suggestion.actions[0].message);
    },
    /** The sessions that something for no Run may use. */
    freeSessions: async (...sessions: string[]) => {
      await view.receive({ type: "requestWorkflow", text: "Fix it" });
      return sessions.filter((session) => isFree(session));
    },
    /** What the user is told about their last command. */
    answer: () => files[".skill-relay/local/answer.md"] ?? "",
    reload: async () => void (await load()),
    steps: (id = "run") => parse(files[pathOf(id)]).steps as Record<string, string>,
    paths: (id = "run") => parse(files[pathOf(id)]).paths as Record<string, string> | undefined,
  };
}
