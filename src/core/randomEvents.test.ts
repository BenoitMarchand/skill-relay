import { readFileSync, writeFileSync } from "node:fs";
import { expect, test } from "vitest";
import { parse } from "yaml";
import { fakeAdapter } from "./fakeAdapter";
import { createCore, type AgentEvent, type FromView, type ViewState } from "./index";
import { memoryFiles } from "./memoryFiles";

/*
 * What must hold in whatever order things happen: random clicks, messages, Skills and reports in one Run. The same ones each
 * time, so a failure can be repeated: its message says what happened until then.
 */

/** `npm run check-random` sets these, to go through more. */
const { RANDOM_FIRST = "1", RANDOM_RUNS = "150", RANDOM_REACHED } = process.env;
const FIRST = Number(RANDOM_FIRST);
const RUNS = Number(RANDOM_RUNS);
const EVENTS = 12;
/** It takes about a second, but CI on Windows is several times slower. */
const TIMEOUT_MS = Math.max(30_000, RUNS * 100);

/** Branches within branches, whose paths come together again. Each Step has its id as its Skill. */
const NEXT: Record<string, string[]> = { a: ["b", "c"], b: ["c", "d"], c: ["d"], d: ["e"], e: ["f"], f: [] };
/** Whether a Step can still come after this one. */
const isAhead = (step: string, from: string): boolean => NEXT[from].some((next) => next === step || isAhead(step, next));
const STEPS = Object.keys(NEXT);
const LAST = STEPS.at(-1)!;
/** Every way from this Step to the other one, without the two. */
const waysTo = (to: string, from: string): string[][] => NEXT[from].flatMap((next) => (next === to ? [[]] : waysTo(to, next).map((way) => [next, ...way])));
/** The Steps that a suggestion made at the end of this Step would skip. Undefined when that isn't clear. Without `to`, it ends the Run. */
function skippedOnTheWay(from: string, to: string | undefined): string[] | undefined {
  if (to !== undefined && NEXT[from].includes(to)) return [];
  const ways = to === undefined ? waysTo(LAST, from).map((way) => [...way, LAST]) : waysTo(to, from);
  return ways.length === 1 ? ways[0] : undefined;
}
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
    translate: (message, ...args) => message.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)])),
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
    extras: () => (parse(files[RUN_FILE]).extraSteps ?? []) as { id: string; skill: string; after: string; state: string }[],
    /** The Steps that the graph shows, with their state once they are reached. */
    nodes: () => shown().graph.nodes.map(({ id, progress }) => ({ id, state: progress?.state })),
    reasons: () => (parse(files[RUN_FILE]).skipReasons ?? {}) as Record<string, string>,
    suggestion: () => shown().suggestion,
    /** The Steps that following it would skip. */
    toSkip: () => shown().suggestion?.skips?.replace("Skips: ", "").split(", ") ?? [],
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
  const reached = { shown: 0, accepted: 0, acceptedAtBranch: 0, lateReport: 0, reportWithMessage: 0, agentWentAhead: 0, startButton: 0, startCommand: 0, startedAfterClear: 0, extraAdded: 0, extraAfterExtra: 0, extraAtBranch: 0, extraEnded: 0, skipSuggested: 0, skipAccepted: 0, endAccepted: 0, skippedStarted: 0, skippedStartedAfterEnd: 0 };

  for (let seed = FIRST; seed < FIRST + RUNS; seed++) {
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
      const extrasBefore = run.extras();
      const extraNow = extrasBefore.find(({ state }) => state === "in progress");
      const planned = STEPS.find((id) => before[id] === "in progress");
      const current = extraNow?.id ?? planned;
      const suggested = run.suggestion()?.actions[0].message;
      const marked = justMarked;
      justMarked = undefined;
      /** The Skill that a click or a command starts. */
      let toStart: string | undefined;

      // A report that comes right after the user's click, or on an extra Step, is rare otherwise.
      switch ((marked || extraNow) && random(2) ? "report" : suggested && !random(3) ? "accept" : pick(["report", "report", "report", "accept", "accept", "write", "type", "agent starts", "agent starts", "command", "command", "clear", "click", "click", "click"])) {
        case "report": {
          const finished = random(4) ? (marked ?? extraNow?.skill ?? current ?? pick(STEPS)) : pick(STEPS);
          const next = random(4) && NEXT[finished]?.length ? pick(NEXT[finished]) : pick(STEPS);
          const kind = pick(["extra", "extra", "extra", "next", "next", "next", "end"] as const);
          // Sometimes the user's message is still being dealt with.
          const message: AgentEvent[] = random(4) ? [] : [{ type: "userMessage", session }];
          if (message.length > 0) reached.reportWithMessage++;
          happened.push(`${message.length > 0 ? "write and " : ""}report ${finished}, ${kind} ${next}`);
          const text = `Done.\n\n\`\`\`skill-relay-step\n${JSON.stringify({ finished, [kind]: kind === "end" ? true : next, reason: `Reason ${i}` })}\n\`\`\``;
          await run.send(...message, { type: "agentMessage", text, endsTurn: true, session });
          const isLate = finished === marked;
          const counts = isLate || (!extraNow && before[finished] === "in progress" && run.steps()[finished] === "done");
          const toSkip = kind === "extra" ? [] : skippedOnTheWay(finished, kind === "end" ? undefined : next);
          if (counts && toSkip && (kind !== "end" || toSkip.length > 0)) {
            if (isLate) reached.lateReport++;
            if (toSkip.length > 0) reached.skipSuggested++;
            const { title, reason } = run.suggestion() ?? {};
            check(`The report's advice is shown`, title?.replace(/ \(.*/, "") === (kind === "end" ? "End this Workflow Run" : next) && reason === `Reason ${i}`);
            check(`The Steps to skip are shown: ${toSkip.join()}`, run.toSkip().join() === toSkip.join());
          } else if (counts) check("Nothing is suggested when it isn't clear what to skip", run.suggestion() === undefined);
          break;
        }
        case "accept": {
          if (suggested?.type !== "followSuggestion") continue;
          const { stepId } = suggested;
          const toSkip = run.toSkip();
          const { reason } = run.suggestion()!;
          happened.push(`accept ${stepId ?? "the end"}`);
          reached.accepted++;
          if (!current) reached.acceptedAtBranch++;
          await run.receive(suggested);
          if (toSkip.length > 0) {
            reached.skipAccepted++;
            check("The reason is kept with each skipped Step", toSkip.every((id) => run.reasons()[id] === reason));
          }
          if (stepId === undefined) {
            reached.endAccepted++;
            check("Accepting the end only skips what was shown", STEPS.every((id) => run.steps()[id] === (toSkip.includes(id) ? "skipped" : before[id])));
            check("The Run has ended", run.nodes().every(({ state }) => state !== "in progress") && run.suggestion() === undefined);
            break;
          }
          const added = run.extras().find(({ id }) => id === stepId);
          toStart = added?.skill ?? stepId;
          if (added) {
            reached.extraAdded++;
            if (!current && NEXT[added.after].length > 1) reached.extraAtBranch++;
            if (extrasBefore.some(({ after }) => after === added.after)) reached.extraAfterExtra++;
            check("Accepting an extra Step leaves the planned ones and earlier extra ones as they are", JSON.stringify([run.steps(), run.extras().slice(0, -1)]) === JSON.stringify([before, extrasBefore]));
          } else {
            const expected = (id: string) => (id === stepId ? "in progress" : toSkip.includes(id) ? "skipped" : before[id]);
            check("Accepting only skips what was shown and puts the suggested Step in progress", STEPS.every((id) => run.steps()[id] === expected(id)));
          }
          await run.send(...typed(toStart, session));
          const state = added ? run.extras().find(({ id }) => id === stepId)?.state : run.steps()[stepId];
          check("The suggestion is gone once its Step has started", run.suggestion() === undefined && state === "in progress");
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
          const isPart = extraNow !== undefined;
          await run.send({ type: "skillStarted", skill: { name: skill, namespace: "own" }, startedBy: "agent", session });
          if (isPart) check("What the Agent starts is a part of the extra Step", JSON.stringify([run.steps(), run.extras()]) === JSON.stringify([before, extrasBefore]));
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
            toStart = extraNow?.skill ?? current;
            reached.startCommand++;
            await run.send(...typed(toStart, session));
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
            toStart = extrasBefore.find(({ id }) => id === message.stepId)?.skill ?? message.stepId;
            reached.startButton++;
            await run.send(...typed(toStart, session));
          }
          if (message.type === "startSkipped") {
            const { stepId } = message;
            toStart = extrasBefore.find(({ id }) => id === stepId)?.skill ?? stepId;
            reached.skippedStarted++;
            if (Object.values(before).every((state) => state !== "in progress") && before[LAST]) reached.skippedStartedAfterEnd++;
            check("The skipped Step is in progress", run.nodes().find(({ id }) => id === stepId)?.state === "in progress");
            await run.send(...typed(toStart, session));
          }
          if (message.type === "finishStep" && message.state === "done" && STEPS.includes(message.stepId)) justMarked = message.stepId;
        }
      }

      if (toStart && cleared > 0) reached.startedAfterClear++;
      check(
        toStart ? `Only ${toStart} is started, once, in the Run's session` : "Nothing starts by itself",
        JSON.stringify(run.started.slice(startedBefore)) === JSON.stringify(toStart ? [{ skill: toStart, session }] : []),
      );
      const extras = run.extras();
      if (extraNow && extras.some(({ id, state }) => id === extraNow.id && state !== "in progress")) {
        reached.extraEnded++;
        // Whatever ended it, the Run goes on where the planned Steps already stood, unless the user went elsewhere.
        if (planned && happened.at(-1)?.startsWith("report")) check("The Run goes on with the Step that was next before", run.steps()[planned] === "in progress");
      }
      check("The file's planned Steps are only the Workflow's", Object.keys(run.steps()).every((id) => STEPS.includes(id)));
      check("Only skipped Steps have a reason for it", Object.keys(run.reasons()).every((id) => run.steps()[id] === "skipped"));
      const nodes = run.nodes();
      check("The graph shows each Step once, the extra ones included", nodes.length === new Set(nodes.map(({ id }) => id)).size && [...STEPS, ...extras.map(({ id }) => id)].every((id) => nodes.some((node) => node.id === id)));
      check("At most one Step is in progress", nodes.filter(({ state }) => state === "in progress").length <= 1);
      const suggestion = run.suggestion()?.actions[0].message;
      if (suggestion?.type === "followSuggestion") {
        reached.shown++;
        const { stepId } = suggestion;
        // An extra one can only be added from the suggestion.
        const isPlanned = stepId !== undefined && STEPS.includes(stepId) && run.toSkip().length === 0;
        if (isPlanned) check(
          "A suggested Step can also be started or chosen by a usual button",
          run.buttons().some((button) => (button.type === "startSkill" && button.stepId === stepId) || (button.type === "choosePath" && button.to === stepId)),
        );
      }
      if (run.errors.length > 0) check(`No error: ${String(run.errors[0])}`, false);
    }
  }
  // `npm run check-random` adds them up over its processes.
  if (RANDOM_REACHED) writeFileSync(RANDOM_REACHED, JSON.stringify(reached));
  else for (const [name, times] of Object.entries(reached)) expect(times, name).toBeGreaterThan(4);
}, TIMEOUT_MS);
