import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { parse } from "yaml";
import { fakeAdapter } from "./fakeAdapter";
import { createCore, type AgentEvent, type FromView, type ViewState } from "./index";
import { memoryFiles } from "./memoryFiles";

/*
 * What must hold in whatever order things happen: random clicks, messages, Skills and reports in one Run. The same ones each
 * time, so a failure can be repeated: its message says what happened until then.
 */

const RUNS = 150;
const EVENTS = 12;
/** It takes about a second, but CI on Windows is several times slower. */
const TIMEOUT_MS = 30_000;

/** Branches within branches, whose paths come together again. Each Step has its id as its Skill. */
const NEXT: Record<string, string[]> = { a: ["b", "c"], b: ["c", "d"], c: ["d"], d: ["e"], e: [] };
/** Whether a Step can still come after this one. */
const isAhead = (step: string, from: string): boolean => NEXT[from].some((next) => next === step || isAhead(step, next));
const STEPS = Object.keys(NEXT);
const PACK = {
  namespace: "own",
  skills: STEPS,
  workflows: [
    {
      id: "w",
      title: "W",
      steps: STEPS.map((id) => {
        const next = NEXT[id].map((step) => ({ step, when: `To ${step}` }));
        return { id, skill: id, title: id, ...(next.length > 0 && { next: next.length > 1 ? next : next[0].step }) };
      }),
    },
  ],
};

const RUN_FILE = ".skill-relay/runs/run.yaml";
const defaultSkillPack = readFileSync("skill-packs/default.yaml", "utf8");

async function openRun() {
  const files: Record<string, string> = {
    [RUN_FILE]: JSON.stringify({ startedAt: "2026-12-01T10:00:00Z", workflow: "own/w", steps: { a: "in progress" } }),
    ".skill-relay/packs/own.yaml": JSON.stringify(PACK),
    ".skill-relay/local/sessions.json": JSON.stringify({ run: "s0" }),
  };
  const started: { skill: string; session: string }[] = [];
  const errors: unknown[] = [];
  let emit!: (event: AgentEvent) => void;
  let state: ViewState | undefined;
  const start = async (session: string, skill: string) => (started.push({ skill, session }), { session });
  const core = createCore({
    adapter: fakeAdapter({
      listSkills: async () => STEPS.map((name) => ({ name, namespace: "own" })),
      followSession: (listener) => ((emit = listener), () => {}),
      startNew: ({ name }) => start("new", name),
      continueSession: (session, { name }) => start(session, name),
    }),
    translate: (message) => message,
    defaultSkillPack,
    allowLoops: false,
    repo: memoryFiles(files),
    keepRunsOutOfGit: false,
  });
  core.followAgent((error) => errors.push(error));
  await core.loadSkillPacks();
  await core.loadRuns();
  const view = core.attachView({ post: (message) => (state = message.state) });
  await view.receive({ type: "selectRun", runId: "run" });
  const shown = () => {
    if (state?.kind !== "workflows") throw new Error(`Expected a graph, got ${JSON.stringify(state)}`);
    return state;
  };
  return {
    started,
    errors,
    receive: (message: FromView) => view.receive(message),
    send: async (...events: AgentEvent[]) => {
      for (const event of events) emit(event);
      // Nothing here waits for a timer, so all that the events set off is done by then.
      await new Promise((resolve) => setImmediate(resolve));
    },
    steps: () => parse(files[RUN_FILE]).steps as Record<string, string | undefined>,
    suggestion: () => shown().suggestion,
    buttons: () => shown().graph.nodes.flatMap(({ actions }) => actions?.map(({ message }) => message) ?? []),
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

const typed = (name: string, session: string, args?: string): AgentEvent[] => [
  { type: "userMessage", session, startsSkill: true },
  { type: "skillStarted", skill: args ? { name } : { name, namespace: "own" }, startedBy: "user", session, ...(args && { args }) },
];

test("whatever happens in a Run, a suggestion can be followed, and only a click or a command starts something", async () => {
  /** How often each case came up, so that the test can't pass without having reached it. */
  const reached = { shown: 0, accepted: 0, acceptedAtBranch: 0, lateReport: 0, reportWithMessage: 0, agentWentAhead: 0, startButton: 0, startCommand: 0, startedAfterClear: 0 };

  for (let seed = 1; seed <= RUNS; seed++) {
    const random = numbersFrom(seed);
    const pick = <T>(from: T[]): T => from[random(from.length)];
    const run = await openRun();
    const happened: string[] = [];
    let session = "s0";
    let cleared = 0;
    /** The Step that the user marked done just now. */
    let justMarked: string | undefined;

    const check = (what: string, holds: boolean) => {
      if (!holds) expect.fail(`${what}\nRun ${seed}: ${happened.join(" | ")}\nSteps: ${JSON.stringify(run.steps())}\nSuggestion: ${JSON.stringify(run.suggestion())}`);
    };

    for (let i = 0; i < EVENTS; i++) {
      const before = run.steps();
      const startedBefore = run.started.length;
      const current = STEPS.find((id) => before[id] === "in progress");
      const suggested = run.suggestion()?.actions[0].message;
      const marked = justMarked;
      justMarked = undefined;
      /** The Skill that a click or a command starts. */
      let toStart: string | undefined;

      // A report that comes right after the user's click is rare otherwise.
      switch (marked && random(2) ? "report" : pick(["report", "report", "report", "accept", "accept", "write", "type", "agent starts", "agent starts", "command", "command", "clear", "click", "click", "click"])) {
        case "report": {
          const finished = random(4) ? (marked ?? current ?? pick(STEPS)) : pick(STEPS);
          const next = random(4) && NEXT[finished].length ? pick(NEXT[finished]) : pick(STEPS);
          // Sometimes the user's message is still being dealt with.
          const message: AgentEvent[] = random(4) ? [] : [{ type: "userMessage", session }];
          if (message.length > 0) reached.reportWithMessage++;
          happened.push(`${message.length > 0 ? "write and " : ""}report ${finished}, next ${next}`);
          const text = `Done.\n\n\`\`\`skill-relay-step\n${JSON.stringify({ finished, next, reason: `Reason ${i}` })}\n\`\`\``;
          await run.send(...message, { type: "agentMessage", text, endsTurn: true, session });
          const isLate = finished === marked;
          const counts = isLate || (before[finished] === "in progress" && run.steps()[finished] === "done");
          if (counts && NEXT[finished].includes(next)) {
            if (isLate) reached.lateReport++;
            const { title, reason } = run.suggestion() ?? {};
            check(`The report's advice is shown`, title === next && reason === `Reason ${i}`);
          }
          break;
        }
        case "accept": {
          if (suggested?.type !== "followSuggestion") continue;
          const { stepId } = suggested;
          happened.push(`accept ${stepId}`);
          toStart = stepId;
          reached.accepted++;
          if (!current) reached.acceptedAtBranch++;
          await run.receive(suggested);
          check("Accepting only puts the suggested Step in progress", STEPS.every((id) => run.steps()[id] === (id === stepId ? "in progress" : before[id])));
          await run.send(...typed(stepId, session));
          check("The suggestion is gone once its Step has started", run.suggestion() === undefined && run.steps()[stepId] === "in progress");
          break;
        }
        case "write":
          happened.push("write");
          await run.send({ type: "userMessage", session });
          break;
        case "type": {
          const skill = pick(STEPS);
          happened.push(`type ${skill}`);
          await run.send(...typed(skill, session));
          break;
        }
        case "agent starts": {
          const skill = pick(STEPS);
          happened.push(`agent starts ${skill}`);
          // At a branch, no Step is in progress. The one before it is the last that is done.
          const last = STEPS.filter((id) => before[id] === "done").at(-1);
          await run.send({ type: "skillStarted", skill: { name: skill, namespace: "own" }, startedBy: "agent", session });
          if (!current && last && isAhead(skill, last)) {
            if (suggested) reached.agentWentAhead++;
            check("The suggestion is gone once the Agent has started a Step ahead", run.suggestion() === undefined);
          }
          break;
        }
        case "command": {
          const args = pick(["done", "skip", "start"]);
          happened.push(`/skill-relay ${args}`);
          await run.send(...typed("skill-relay", session, args), { type: "agentMessage", text: "Noted.", endsTurn: true, session });
          if (args === "start" && current) {
            toStart = current;
            reached.startCommand++;
            await run.send(...typed(current, session));
          }
          break;
        }
        case "clear": {
          const from = session;
          session = `s${++cleared}`;
          happened.push("/clear");
          await run.send({ type: "sessionReplaced", from, session });
          break;
        }
        case "click": {
          const buttons = run.buttons();
          if (buttons.length === 0) continue;
          const message = pick(buttons);
          happened.push(`click ${JSON.stringify(message)}`);
          await run.receive(message);
          if (message.type === "startSkill") {
            toStart = message.stepId;
            reached.startButton++;
            await run.send(...typed(message.stepId, session));
          }
          if (message.type === "finishStep" && message.state === "done") justMarked = message.stepId;
        }
      }

      if (toStart && cleared > 0) reached.startedAfterClear++;
      check(
        toStart ? `Only ${toStart} is started, once, in the Run's session` : "Nothing starts by itself",
        JSON.stringify(run.started.slice(startedBefore)) === JSON.stringify(toStart ? [{ skill: toStart, session }] : []),
      );
      const suggestion = run.suggestion()?.actions[0].message;
      if (suggestion?.type === "followSuggestion") {
        reached.shown++;
        const { stepId } = suggestion;
        check(
          "A suggested Step can also be started or chosen by a usual button",
          run.buttons().some((button) => (button.type === "startSkill" && button.stepId === stepId) || (button.type === "choosePath" && button.to === stepId)),
        );
      }
      if (run.errors.length > 0) check(`No error: ${String(run.errors[0])}`, false);
    }
  }
  for (const [name, times] of Object.entries(reached)) expect(times, name).toBeGreaterThan(4);
}, TIMEOUT_MS);
