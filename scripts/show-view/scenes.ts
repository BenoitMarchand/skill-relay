import { fakeAdapter } from "../../src/core/fakeAdapter";
import { createCore, type AgentEvent, type ViewState } from "../../src/core";
import { memoryFiles } from "../../src/core/memoryFiles";

/** What happens in a Run before the view is shown. */
interface Scene {
  /** As its file holds it, without the time. Missing when no Run is open. */
  run?: object;
  play?(run: { says(text: string): Promise<void>; types(skill: string): Promise<void>; accept(): Promise<void> }): Promise<void>;
}

const report = (finished: string, more: object) => `Done.\n\n\`\`\`skill-relay-step\n${JSON.stringify({ finished, ...more })}\n\`\`\``;
const AT_REVIEW = { workflow: "bug-fix", steps: { diagnose: "done", "code-review": "in progress" }, paths: { diagnose: "code-review" } };
const MORE_REVIEW = report("code-review", { extra: "code-review", reason: "Eight findings were fixed, and one changed how a Run is reopened." });

/** Add one for what your change shows. */
export const scenes: Record<string, Scene> = {
  start: {},
  run: { run: { workflow: "bug-fix", ticket: "#12", steps: { diagnose: "in progress" } } },
  branch: { run: { workflow: "bug-fix", steps: { diagnose: "in progress" } }, play: ({ says }) => says(report("diagnose", { next: "code-review", reason: "It is fixed." })) },
  "skip-suggested": {
    run: { workflow: "build-ticket", steps: { implement: "in progress" } },
    play: ({ says }) => says(report("implement", { next: "retro", reason: "The pull request is already open, with a description that still holds." })),
  },
  "end-suggested": {
    run: { workflow: "build-ticket", steps: { implement: "in progress" } },
    play: ({ says }) => says(report("implement", { end: true, reason: "The bug was already fixed, so nothing has changed." })),
  },
  "skipped-step": { run: { workflow: "build-ticket", steps: { implement: "done", pr: "skipped", retro: "in progress" }, skipReasons: { pr: "It is open already." } } },
  "skipped-before-branch": { run: { workflow: "refactor", steps: { "find-improvement": "skipped", grill: "done" } } },
  "extra-suggested": { run: AT_REVIEW, play: ({ says }) => says(MORE_REVIEW) },
  "extra-step": {
    run: AT_REVIEW,
    play: async ({ says, accept, types }) => {
      await says(MORE_REVIEW);
      await accept();
      await types("code-review");
    },
  },
};

/** Goes through the scene with a real Core and yields what that posts to the view. */
export async function playScene({ run, play }: Scene, defaultSkillPack: string): Promise<ViewState> {
  const files: Record<string, string> = run
    ? {
        ".skill-relay/runs/run.yaml": JSON.stringify({ startedAt: "2026-12-01T10:00:00Z", ...run }),
        ".skill-relay/local/sessions.json": JSON.stringify({ run: "s1" }),
      }
    : {};
  let emit!: (event: AgentEvent) => void;
  let state: ViewState | undefined;
  const core = createCore({
    adapter: fakeAdapter({ name: "Claude Code", followSession: (listener) => ((emit = listener), () => {}) }),
    translate: (message, ...args) => message.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)])),
    defaultSkillPack,
    allowLoops: false,
    repo: memoryFiles(files),
    keepRunsOutOfGit: false,
  });
  core.followAgent((error) => {
    throw error;
  });
  await core.loadRuns();
  const view = core.attachView({ post: (message) => (state = message.state) });
  await view.receive(run ? { type: "selectRun", runId: "run" } : { type: "ready" });
  const send = async (...events: AgentEvent[]) => {
    for (const event of events) emit(event);
    await new Promise((resolve) => setTimeout(resolve));
  };
  await play?.({
    says: (text) => send({ type: "agentMessage", text, endsTurn: true, session: "s1" }),
    types: (name) =>
      send(
        { type: "userMessage", session: "s1", startsSkill: true },
        { type: "skillStarted", skill: { name, namespace: "mattpocock-skills" }, startedBy: "user", session: "s1" },
      ),
    // An older version may suggest nothing here: the picture then shows that.
    accept: async () => {
      const action = state?.kind === "workflows" ? state.suggestion?.actions[0] : undefined;
      if (action) await view.receive(action.message);
    },
  });
  return state!;
}
