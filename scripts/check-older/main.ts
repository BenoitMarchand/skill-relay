import { fakeAdapter } from "../../src/core/fakeAdapter";
import type { AgentEvent, createCore, FromView, ViewState } from "../../src/core";
import { memoryFiles } from "../../src/core/memoryFiles";
import { parseYaml } from "../../src/core/yamlText";

export interface Version {
  createCore: typeof createCore;
}

/** What came up, so that a check that never got there doesn't pass. */
export type Reached = Record<"olderOpened" | "olderChanged" | "olderSawExtra" | "olderChangedWithExtra" | "extraWasUnderWay" | "olderWentBackToItsPlace" | "olderChangedWithReasons", number>;

const NEXT: Record<string, string[]> = { a: ["b"], b: ["c", "d"], c: ["d"], d: ["e"], e: [] };
const STEPS = Object.keys(NEXT);
/** Only what the oldest versions know. JSON is YAML too. */
const PACK = JSON.stringify({
  skills: STEPS,
  setupChecks: [{ id: "none", title: "None", fileExists: "none" }],
  questionRound: { question: "(?<number>x)(?<title>y)", recommendation: "z" },
  workflows: [
    {
      id: "w",
      title: "W",
      steps: STEPS.map((id) => ({ id, skill: id, ...(NEXT[id].length > 0 && { next: NEXT[id].map((step) => ({ step, when: `To ${step}` })) }) })),
    },
  ],
});
const RUN_FILE = ".skill-relay/runs/run.yaml";

interface SavedRun {
  steps: Record<string, string>;
  extraSteps?: { id: string; after: string; state: string }[];
  skipReasons?: Record<string, string>;
  fromLater?: unknown;
}
/** Stands for what a version to come may add to the file. */
const FROM_LATER = { note: "Keep me" };

/** VS Code with this version, on these files. */
async function open({ createCore }: Version, files: Record<string, string>) {
  let emit!: (event: AgentEvent) => void;
  let state: ViewState | undefined;
  const errors: unknown[] = [];
  const core = createCore({
    adapter: fakeAdapter({ listSkills: async () => STEPS.map((name) => ({ name })), followSession: (listener) => ((emit = listener), () => {}) }),
    translate: (message, ...args) => message.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)])),
    defaultSkillPack: PACK,
    allowLoops: false,
    repo: memoryFiles(files),
    keepRunsOutOfGit: false,
  });
  core.followAgent((error) => errors.push(error));
  await core.loadRuns();
  const view = core.attachView({ post: (message) => (state = message.state) });
  await view.receive({ type: "selectRun", runId: "run" });
  const send = async (...events: AgentEvent[]) => {
    for (const event of events) emit(event);
    await new Promise((resolve) => setImmediate(resolve));
  };
  const nodes = () => (state?.kind === "workflows" ? state.graph.nodes.map(({ id, progress }) => ({ id, state: progress?.state })) : []);
  return {
    errors,
    nodes,
    /** Why the Run can't be shown, if so. */
    problem: () => (state?.kind === "workflows" ? undefined : JSON.stringify(state)),
    edges: () => (state?.kind === "workflows" ? state.graph.edges : []),
    suggestion: () => (state?.kind === "workflows" ? state.suggestion?.actions[0].message : undefined),
    buttons: () => (state?.kind === "workflows" ? state.graph.nodes.flatMap(({ actions }) => actions?.map(({ message }) => message) ?? []) : []),
    receive: (message: FromView) => view.receive(message).catch((error) => void errors.push(error)),
    types: (name: string) =>
      send({ type: "userMessage", session: "s0", startsSkill: true }, { type: "skillStarted", skill: { name }, startedBy: "user", session: "s0" }),
    reports: (finished: string, next: object) =>
      send({
        type: "agentMessage",
        text: `Done.\n\n\`\`\`skill-relay-step\n${JSON.stringify({ finished, ...next, reason: "Why" })}\n\`\`\``,
        endsTurn: true,
        session: "s0",
      }),
  };
}

/** A small generator, since `Math.random` can't be given a seed. */
function numbersFrom(seed: number) {
  let last = seed;
  return (below: number) => {
    last = (last * 1103515245 + 12345) & 0x7fffffff;
    return (last >> 8) % below;
  };
}

/** Whether this version shows the extra Steps of a Run, rather than only keeping them in its file. */
export async function knowsExtraSteps(version: Version): Promise<boolean> {
  const extraSteps = [{ id: "b-extra-1", skill: "b", after: "a", state: "in progress", reason: "Why" }];
  const run = { workflow: "w", startedAt: "2026-12-01T10:00:00Z", steps: { a: "done", b: "in progress" }, extraSteps };
  const view = await open(version, { [RUN_FILE]: JSON.stringify(run) });
  if (view.nodes().length === 0) throw new Error(`The version can't open a Run with an extra Step: ${view.problem()}`);
  return view.nodes().some(({ id }) => id === "b-extra-1");
}

/** Whether this version takes away the reasons of Steps that are no longer skipped, and only those, rather than keeping them all. */
export async function knowsSkipReasons(version: Version): Promise<boolean> {
  const run = { workflow: "w", startedAt: "2026-12-01T10:00:00Z", steps: { a: "skipped", b: "in progress" }, skipReasons: { a: "Why", b: "Old" } };
  const files = { [RUN_FILE]: JSON.stringify(run) };
  const view = await open(version, files);
  await view.receive({ type: "finishStep", runId: "run", stepId: "b", state: "skipped" });
  const saved = parseYaml(files[RUN_FILE]) as SavedRun;
  // One that can't even skip a Step doesn't either: `takeTurns` tells what is wrong with it.
  return saved.steps.b === "skipped" && JSON.stringify(saved.skipReasons) === JSON.stringify({ a: "Why" });
}

/**
 * Goes through Runs whose file two versions take turns with, as teammates do. Yields what went wrong, one for each Run, and how
 * often what matters came up. The older version only gets what every version knows: clicks and typed Skills.
 */
export async function takeTurns(older: Version, newer: Version, runs: number): Promise<{ problems: string[]; reached: Reached; olderKnows: boolean; olderKnowsReasons: boolean }> {
  const problems: string[] = [];
  const olderKnows = await knowsExtraSteps(older);
  const olderKnowsReasons = await knowsSkipReasons(older);
  const reached: Reached = { olderOpened: 0, olderChanged: 0, olderSawExtra: 0, olderChangedWithExtra: 0, extraWasUnderWay: 0, olderWentBackToItsPlace: 0, olderChangedWithReasons: 0 };

  for (let seed = 1; seed <= runs; seed++) {
    const random = numbersFrom(seed);
    const pick = <T>(from: T[]): T => from[random(from.length)];
    const files: Record<string, string> = {
      [RUN_FILE]: JSON.stringify({ workflow: "w", startedAt: "2026-12-01T10:00:00Z", steps: { a: "in progress" }, fromLater: FROM_LATER }),
      ".skill-relay/local/sessions.json": JSON.stringify({ run: "s0" }),
    };
    const saved = () => parseYaml(files[RUN_FILE]) as SavedRun;
    const happened: string[] = [];
    let problem: string | undefined;
    const check = (what: string, holds: boolean) => {
      if (!holds) problem ??= `${what}\n  Run ${seed}: ${happened.join(" | ")}\n  File: ${JSON.stringify(saved())}`;
    };

    /** What a version that knows extra Steps shows must make sense, whatever the other one has made of the file. */
    const checkShown = (view: Awaited<ReturnType<typeof open>>) => {
      const nodes = view.nodes();
      const stateOf = (id: string) => nodes.find((node) => node.id === id)?.state;
      check("The first Step has been reached", stateOf(STEPS[0]) !== undefined);
      check("At most one Step is in progress", nodes.filter(({ state }) => state === "in progress").length <= 1);
      // Those that are done may be on both sides of it: the older version may have gone on or back meanwhile.
      const current = nodes.find(({ state }) => state === "in progress")?.id;
      if (!current || current === STEPS[0]) return;
      const before = view.edges().filter(({ to }) => to === current);
      check(`A Step before ${current} is over`, before.some(({ from }) => ["done", "skipped"].includes(stateOf(from) ?? "")));
    };

    for (let turn = 0; turn < 6 && !problem; turn++) {
      const isOlder = turn % 2 === 1;
      const before = saved();
      const extras = before.extraSteps ?? [];
      const underWay = extras.find(({ state }) => state === "in progress");
      happened.push(isOlder ? "OLDER" : "NEWER");
      const view = await open(isOlder ? older : newer, files);
      check(`The Run opens: ${view.problem()}`, view.problem() === undefined);
      if (problem) break;
      if (isOlder) {
        reached.olderOpened++;
        if (extras.length > 0) reached.olderSawExtra++;
        if (underWay) reached.extraWasUnderWay++;
      }
      if (isOlder && !olderKnows) {
        const planned = view.nodes().filter(({ id }) => STEPS.includes(id));
        check("The older version shows the states that the file holds", planned.every(({ id, state }) => state === before.steps[id]));
      } else checkShown(view);

      for (let i = 0; i <= random(3) && !problem; i++) {
        const current = view.nodes().find(({ state }) => state === "in progress")?.id;
        const action = isOlder ? pick(["click", "type"]) : pick(["click", "type", "extra", "extra", "extra", "end", "later", "later"]);
        if (action === "click") {
          const buttons = view.buttons().filter(({ type }) => type === "finishStep" || type === "choosePath");
          if (buttons.length === 0) continue;
          const message = pick(buttons);
          happened.push(JSON.stringify(message));
          await view.receive(message);
        } else if (action === "type") {
          const skill = pick(STEPS);
          happened.push(`type ${skill}`);
          await view.types(skill);
        } else {
          if (!current) continue;
          const skill = saved().extraSteps?.find(({ id }) => id === current)?.id.replace(/-extra-\d+$/, "") ?? current;
          const next = action === "extra" ? { extra: pick(STEPS) } : action === "end" ? { end: true } : { next: pick(STEPS) };
          happened.push(`report ${skill}, ${JSON.stringify(next)}`);
          await view.reports(skill, next);
          const suggestion = view.suggestion();
          if (suggestion) {
            happened.push("accept");
            await view.receive(suggestion);
          }
        }
        if (!isOlder || olderKnows) checkShown(view);
      }
      check(`No error: ${String(view.errors[0])}`, view.errors.length === 0);

      const after = saved();
      check("What a later version added is kept", JSON.stringify(after.fromLater) === JSON.stringify(FROM_LATER));
      if (!isOlder || JSON.stringify(after.steps) === JSON.stringify(before.steps)) continue;
      reached.olderChanged++;
      if (extras.length > 0) reached.olderChangedWithExtra++;
      if (underWay && after.steps[underWay.after] === "in progress") reached.olderWentBackToItsPlace++;
      if (before.skipReasons) reached.olderChangedWithReasons++;
      if (!olderKnowsReasons) check("The older version keeps the reasons for skipping", JSON.stringify(after.skipReasons) === JSON.stringify(before.skipReasons));
      if (!olderKnows) check("The older version keeps the extra Steps", JSON.stringify(after.extraSteps) === JSON.stringify(before.extraSteps));
    }
    if (problem) problems.push(problem);
  }
  return { problems, reached, olderKnows, olderKnowsReasons };
}

/** The cases that came up too rarely to tell anything. One that knows extra Steps takes them away itself when it goes back. */
export const missed = (reached: Reached, olderKnows: boolean): string[] =>
  Object.entries(reached).flatMap(([name, times]) => (times < 5 && !(olderKnows && name === "olderWentBackToItsPlace") ? [`${name}: ${times}`] : []));
