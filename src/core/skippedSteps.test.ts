import { describe, expect, test } from "vitest";
import { parse } from "yaml";
import type { StartResult, ViewState } from "./index";
import { NOT_FINISHED, openRun, pathOf, reportOf } from "./openRun";

/*
 * What can happen around a suggestion to skip Steps, after the Step F that the Agent has finished. N is what was next before, and S
 * the later Step that the Agent suggests. "As today" is what `finishedByAgent.test.ts` and `runs.test.ts` say of any Step.
 *
 * |                            | S is suggested            | accepted, S not started | S is under way, N skipped | the end is suggested     | ended by accepting it   |
 * |----------------------------|---------------------------|-------------------------|---------------------------|--------------------------|-------------------------|
 * | the suggestion's button    | "one click skips"         | "when the start fails"  | not shown                 | "one click ends"         | not shown               |
 * | types S's Skill            | "typing its Skill", "the same Skill", "at a branch, typing" | "when the start fails"  | as today: nothing         | as today                 | "stays ended"           |
 * | types N's Skill            | "the user starts"         | "can still be started"  | "can still be started"    | "the user starts"        | "stays ended"           |
 * | types F's, or of no Step   | reopens F, as today       | "writing before"        | as today                  | reopens F, as today      | "stays ended"           |
 * | the Agent starts N's Skill | "the user starts"         | as today: goes back     | as today: goes back       | "the user starts"        | as today: nothing       |
 * | the Agent reports          | newer advice, as today    | "a newer report", "more can be skipped" | as today   | newer advice, as today   | "stays ended"           |
 * | writes a message           | "the user starts"         | "writing before"        | as today: nothing         | "the user starts"        | "stays ended"           |
 * | Done, Skip (or a command)  | "the user starts"         | as today, for S         | as today, for S           | "the user starts"        | as today: nothing       |
 * | "Not finished yet"         | as today, for F           | "writing before"        | not shown                 | as today, for F          | not shown               |
 * | the button of a skipped N  | not shown                 | "by its button"         | "by its button"           | not shown                | "after accepting"       |
 * | /clear                     | "after /clear"            | "after /clear"          | as today                  | "after /clear"           | "stays ended"           |
 * | reload, or another version | gone, as today            | "opened again"          | "opened again"            | gone, as today           | "after accepting"       |
 */

const TO_RETRO = { next: "retro", reason: "It is open already." };
const AT_START = { workflow: "build-ticket", steps: { implement: "in progress" } };
const SKIPPED = { implement: "done", pr: "skipped", retro: "in progress" };

type Opened = Awaited<ReturnType<typeof openRun>>;
const saved = ({ files }: Opened) => parse(files[pathOf("run")]);

/** The Agent has finished `implement` and would go on with `retro`. */
async function suggested(given: Parameters<typeof openRun>[0] = {}) {
  const run = await openRun(given);
  await run.says(reportOf("implement", TO_RETRO));
  expect(run.shown().suggestion).toMatchObject({ title: "Learn from the session", skips: "Skips: Write the pull request" });
  return run;
}

/** In a Workflow with these Steps, the Agent has finished `build` and would go on with the last one, `again`. */
async function againSuggested(...steps: object[]) {
  const pack = {
    namespace: "mattpocock-skills",
    skills: ["tdd", "code-review", "pr", "retro"],
    workflows: [{ id: "twice", title: "Twice", steps: [...steps, { id: "send", skill: "pr", next: "again" }, { id: "again", skill: "code-review" }] }],
  };
  const run = await openRun({ pack, run: { workflow: "own/twice", steps: { build: "in progress" } } });
  await run.says(reportOf("build", { next: "again", reason: "It is small." }));
  expect(run.shown().suggestion?.skips).toBe("Skips: code-review, pr");
  return run;
}

describe("The Agent suggests a later Step", () => {
  test("the Steps to be skipped and the reason are shown, and nothing is skipped or started yet", async () => {
    const run = await suggested();
    expect(run.shown().suggestion).toMatchObject({ badge: "Recommended", reason: "It is open already." });
    expect(run.steps()).toEqual({ implement: "done", pr: "in progress" });
    expect(run.buttonsOf("pr")).toEqual(["Start in Fake Agent", "Mark Done", "Skip"]);
    expect(run.started).toEqual([]);
    expect(saved(run)).not.toHaveProperty("skipReasons");
  });

  test("one click skips exactly those Steps and starts the suggested one", async () => {
    const run = await suggested();
    await run.accept();
    expect(run.steps()).toEqual(SKIPPED);
    expect(run.started).toMatchObject([{ name: "retro", session: "s1" }]);
    await run.types("retro");
    expect([run.steps(), run.shown().suggestion]).toEqual([SKIPPED, undefined]);
  });

  test("typing its Skill does so too, and keeps the reason", async () => {
    const run = await suggested();
    await run.types("retro");
    expect([run.steps(), run.started]).toEqual([SKIPPED, []]);
    expect(saved(run).skipReasons).toEqual({ pr: "It is open already." });
  });

  test("the user starts, finishes or skips the next Step instead, or the Agent starts it, and nothing else is skipped", async () => {
    const instead: [(run: Opened) => Promise<void>, object][] = [
      [({ types }) => types("pr"), { implement: "done", pr: "in progress" }],
      [({ agentStarts }) => agentStarts("pr"), { implement: "done", pr: "in progress" }],
      [({ click }) => click("pr", "Mark Done"), { implement: "done", pr: "done", retro: "in progress" }],
      [({ command }) => command("skip"), SKIPPED],
      [({ writes }) => writes(), AT_START.steps],
    ];
    for (const advice of [TO_RETRO, { end: true, reason: "That was all." }]) {
      for (const [act, steps] of instead) {
        const run = await openRun();
        await run.says(reportOf("implement", advice));
        const { message } = run.shown().suggestion!.actions[0];
        await act(run);
        // A click that comes too late does nothing either.
        await run.view.receive(message);
        expect([run.steps(), run.shown().suggestion, run.started]).toEqual([steps, undefined, []]);
        expect(saved(run)).not.toHaveProperty("skipReasons");
      }
    }
  });

  test("after /clear, it is still followed, in the cleared session, and a message there undoes nothing", async () => {
    const run = await suggested();
    await run.clears("s1", "s2");
    await run.accept();
    expect(run.started).toMatchObject([{ name: "retro", session: "s2" }]);
    await run.writes("s2");
    expect(run.steps()).toEqual(SKIPPED);
  });

  test("after /clear once it is accepted, only the button still undoes it", async () => {
    const run = await suggested();
    await run.accept();
    await run.clears("s1", "s2");
    await run.writes("s2");
    expect(run.steps()).toEqual(SKIPPED);
    await run.click("implement", NOT_FINISHED);
    expect(run.steps()).toEqual(AT_START.steps);
  });

  test("when the next Step runs the same Skill, starting that one skips nothing", async () => {
    const run = await againSuggested({ id: "build", skill: "tdd", next: "check" }, { id: "check", skill: "code-review", next: "send" });
    await run.click("check", "Start in Fake Agent");
    await run.types("code-review");
    expect([run.steps(), run.shown().suggestion]).toEqual([{ build: "done", check: "in progress" }, undefined]);
  });

  test("at a branch, typing the Skill of a Step right after it starts that one, even if the finished one runs it too", async () => {
    for (const skill of ["tdd", "code-review"]) {
      const run = await againSuggested(
        { id: "build", skill, next: [{ step: "check", when: "Large" }, { step: "learn", when: "Small" }] },
        { id: "check", skill: "code-review", next: "send" },
        { id: "learn", skill: "retro" },
      );
      await run.types("code-review");
      expect([run.steps(), run.paths(), run.shown().suggestion]).toEqual([{ build: "done", check: "in progress" }, { build: "check" }, undefined]);
      await run.writes();
      expect(run.steps()).toEqual({ build: "done", check: "in progress" });
    }
  });

  test("at a branch where two paths run the same Skill, typing it takes the first one, whatever the order of the Steps", async () => {
    const run = await againSuggested(
      { id: "build", skill: "tdd", next: [{ step: "check", when: "Large" }, { step: "learn", when: "Small" }] },
      { id: "learn", skill: "code-review" },
      { id: "check", skill: "code-review", next: "send" },
    );
    await run.types("code-review");
    expect([run.steps(), run.paths()]).toEqual([{ build: "done", check: "in progress" }, { build: "check" }]);
  });

  test("after an extra Step, it skips from there", async () => {
    const run = await openRun();
    await run.says(reportOf("implement", { extra: "code-review", reason: "It is large." }));
    await run.accept();
    await run.types("code-review");
    await run.says(reportOf("code-review", TO_RETRO));
    expect(run.shown().suggestion?.skips).toBe("Skips: Write the pull request");
    await run.accept();
    expect(run.steps()).toEqual(SKIPPED);
    expect(saved(run).extraSteps).toMatchObject([{ state: "done" }]);
  });

  test("one that is added but hasn't started isn't skipped", async () => {
    const run = await openRun();
    await run.says(reportOf("implement", { extra: "code-review", reason: "It is large." }));
    await run.accept();
    await run.says(reportOf("implement", TO_RETRO));
    expect(run.shown().suggestion).toBeUndefined();
  });
});

describe("The way to the suggested Step", () => {
  const DIAGNOSE = { workflow: "bug-fix", steps: { diagnose: "in progress" } };

  test("at a branch with one way there, the path is chosen too", async () => {
    const run = await openRun({ run: DIAGNOSE });
    await run.says(reportOf("diagnose", { next: "tdd", reason: "The structure is settled." }));
    expect(run.shown().suggestion).toMatchObject({ title: "Fix it test by test", skips: "Skips: Make the code testable" });
    await run.accept();
    expect([run.steps(), run.paths()]).toEqual([{ diagnose: "done", "improve-architecture": "skipped", tdd: "in progress" }, { diagnose: "improve-architecture" }]);
    expect(run.started).toMatchObject([{ name: "tdd" }]);
  });

  test("a path that leads straight there skips nothing, even if a longer one does so too", async () => {
    const run = await openRun({ run: DIAGNOSE });
    await run.says(reportOf("diagnose", { next: "code-review", reason: "It is fixed." }));
    expect(run.shown().suggestion).not.toHaveProperty("skips");
  });

  test.each([
    ["several ways from the branch", DIAGNOSE, "diagnose", { next: "pr", reason: "It is small." }, { diagnose: "done" }, ["Code is too hard to test", "Bug is fixed", NOT_FINISHED]],
    ["several ways past a branch further on", { workflow: "refactor", steps: { "find-improvement": "in progress" } }, "find-improvement", { next: "implement", reason: "All is settled." }, { "find-improvement": "done", grill: "in progress" }, [NOT_FINISHED]],
    ["several ways to the end", DIAGNOSE, "diagnose", { end: true, reason: "It was no bug." }, { diagnose: "done" }, ["Code is too hard to test", "Bug is fixed", NOT_FINISHED]],
    ["no way, since it comes before", { workflow: "build-ticket", steps: { implement: "done", pr: "in progress" } }, "pr", { next: "implement", reason: "Once more." }, { implement: "done", pr: "done", retro: "in progress" }, [NOT_FINISHED]],
  ])("with %s, nothing is skipped and the user gets the normal choices", async (_, given, finished, advice, steps, buttons) => {
    const run = await openRun({ run: given });
    await run.says(reportOf(finished, advice));
    expect([run.steps(), run.shown().suggestion, run.buttonsOf(finished)]).toEqual([steps, undefined, buttons]);
  });

  test("once the user has chosen another path, nothing on it is skipped", async () => {
    const run = await openRun({ run: DIAGNOSE });
    await run.says(reportOf("diagnose", { next: "code-review", reason: "It is fixed." }));
    expect(run.shown().suggestion?.title).toBe("Review the code");
    await run.click("diagnose", "Code is too hard to test");
    expect(run.shown().suggestion).toBeUndefined();
  });

  /** `check` may lead back to `build`, or on to `send`. */
  const LOOP = {
    namespace: "mattpocock-skills",
    skills: ["tdd", "pr", "code-review", "retro"],
    workflows: [
      {
        id: "loop",
        title: "Loop",
        steps: [
          { id: "build", skill: "tdd", next: "check" },
          { id: "check", skill: "code-review", next: [{ step: "build", when: "Again" }, { step: "send", when: "Clean" }] },
          { id: "send", skill: "pr", next: "learn" },
          { id: "learn", skill: "retro" },
        ],
      },
    ],
  };

  test("a path that only leads back is no other way", async () => {
    for (const [advice, states] of [
      [{ next: "send", reason: "It is small." }, { build: "done", check: "skipped", send: "in progress" }],
      [{ end: true, reason: "It is small." }, { build: "done", check: "skipped", send: "skipped", learn: "skipped" }],
    ] as const) {
      const run = await openRun({ allowLoops: true, pack: LOOP, run: { workflow: "own/loop", steps: { build: "in progress" } } });
      await run.says(reportOf("build", advice));
      await run.accept();
      expect([run.steps(), run.paths()]).toEqual([states, { check: "send" }]);
    }
  });

  test("in a second round, a Step of the first one is skipped as well", async () => {
    const run = await openRun({ allowLoops: true, pack: LOOP, run: { workflow: "own/loop", steps: { build: "in progress", check: "done" }, paths: { check: "build" } } });
    await run.says(reportOf("build", { next: "send", reason: "Only a typo." }));
    await run.accept();
    expect([run.steps(), run.paths()]).toEqual([{ build: "done", check: "skipped", send: "in progress" }, { check: "send" }]);
  });
});

describe("The suggested Step is accepted, but hasn't started", () => {
  test("when the start fails, it can be tried again by the suggestion or by typing", async () => {
    for (const again of ["accept", "types"] as const) {
      const run = await suggested();
      const { continueSession } = run.agent;
      run.agent.continueSession = () => Promise.reject(new Error("no terminal"));
      await run.accept();
      expect(run.shown().notice).toBe("retro could not be started: no terminal");
      expect(run.shown().suggestion).toMatchObject({ title: "Learn from the session" });
      expect(run.shown().suggestion).not.toHaveProperty("skips");
      run.agent.continueSession = continueSession;
      await (again === "accept" ? run.accept() : run.types("retro"));
      expect(run.steps()).toEqual(SKIPPED);
      expect(run.started).toHaveLength(again === "accept" ? 2 : 1);
    }
  });

  test("writing before it has started puts the finished Step back in progress, and nothing is skipped any more", async () => {
    const goBack: ((run: Opened) => Promise<void>)[] = [
      ({ writes }) => writes(),
      ({ click }) => click("implement", NOT_FINISHED),
      ({ types }) => types("implement"),
      ({ types }) => types("some-other-skill"),
    ];
    for (const back of goBack) {
      const run = await suggested();
      await run.accept();
      expect(run.buttonsOf("implement")).toEqual([NOT_FINISHED]);
      await back(run);
      expect(run.steps()).toEqual(AT_START.steps);
      expect(saved(run)).not.toHaveProperty("skipReasons");
    }
  });

  test("a newer report brings newer advice, which skips nothing unasked", async () => {
    const run = await suggested();
    await run.accept();
    await run.says(reportOf("implement", { next: "retro", reason: "Still open." }));
    expect(run.shown().suggestion?.reason).toBe("Still open.");
    await run.says(reportOf("implement", { next: "pr", reason: "It was closed." }));
    expect([run.steps(), run.shown().suggestion]).toEqual([SKIPPED, undefined]);
    await run.writes();
    expect(run.steps()).toEqual(AT_START.steps);
  });

  test("a newer report may suggest to skip that one too, and end the Run", async () => {
    const run = await suggested();
    await run.accept();
    await run.says(reportOf("implement", { end: true, reason: "Nothing to learn." }));
    expect(run.shown().suggestion).toMatchObject({ title: "End this Workflow Run", skips: "Skips: Learn from the session" });
    await run.accept();
    expect(saved(run)).toMatchObject({ steps: { implement: "done", pr: "skipped", retro: "skipped" }, skipReasons: { pr: "It is open already.", retro: "Nothing to learn." } });
  });

  test("more can be skipped after that, along the path that was chosen", async () => {
    const run = await openRun({ run: { workflow: "bug-fix", steps: { diagnose: "in progress" } } });
    for (const [next, skips] of [["tdd", "Make the code testable"], ["code-review", "Fix it test by test"], ["pr", "Review the code"]]) {
      await run.says(reportOf("diagnose", { next, reason: "It is small." }));
      expect(run.shown().suggestion?.skips).toBe(`Skips: ${skips}`);
      await run.accept();
    }
    expect(run.steps()).toEqual({ diagnose: "done", "improve-architecture": "skipped", tdd: "skipped", "code-review": "skipped", pr: "in progress" });
  });

  test("an extra Step added meanwhile goes on there, and can be reopened", async () => {
    const run = await suggested();
    await run.accept();
    await run.says(reportOf("implement", { extra: "code-review", reason: "It is large." }));
    await run.accept();
    await run.types("code-review");
    await run.says(reportOf("code-review", TO_RETRO));
    expect([run.steps(), saved(run).extraSteps[0].state]).toEqual([SKIPPED, "done"]);
    expect(run.shown().suggestion?.title).toBe("Learn from the session");
    await run.writes();
    expect([saved(run).extraSteps[0].state, saved(run).skipReasons]).toEqual(["in progress", { pr: "It is open already." }]);
  });
});

describe("The Agent suggests to end the Run", () => {
  const END = { end: true, reason: "It was only a question." };
  const LAST_TWO = "Skips: Write the pull request, Learn from the session";
  const ALL_SKIPPED = { implement: "done", pr: "skipped", retro: "skipped" };
  const OTHER = { workflow: "build-ticket", steps: { implement: "in progress" } };
  const endSuggested = async (given: Parameters<typeof openRun>[0] = {}) => {
    const run = await openRun(given);
    await run.says(reportOf("implement", END));
    expect(run.shown().suggestion).toMatchObject({ title: "End this Workflow Run", badge: "Recommended", reason: END.reason, skips: LAST_TWO });
    return run;
  };

  test("one click ends it once the user agrees, with the usual message, and starts nothing", async () => {
    const run = await endSuggested();
    expect([run.steps(), run.finished, run.core.listRuns()[0].state]).toEqual([{ implement: "done", pr: "in progress" }, [], "unfinished"]);
    await run.accept();
    expect([run.steps(), run.finished, run.core.listRuns()[0].state]).toEqual([ALL_SKIPPED, ["run"], "finished"]);
    expect([run.shown().hint, run.shown().suggestion, run.started]).toEqual(["This Workflow Run is finished", undefined, []]);
    expect(saved(run).skipReasons).toEqual({ pr: END.reason, retro: END.reason });
  });

  test("after the last Step, there is nothing to agree to", async () => {
    const run = await openRun({ run: { workflow: "build-ticket", steps: { implement: "done", pr: "done", retro: "in progress" } } });
    await run.says(reportOf("retro", END));
    expect([run.shown().hint, run.shown().suggestion]).toEqual(["This Workflow Run is finished", undefined]);
  });

  test("a Skill of no Step doesn't accept it", async () => {
    const run = await endSuggested();
    await run.types("some-other-skill");
    expect(run.steps()).toEqual(AT_START.steps);
  });

  test("once accepted, it stays ended whatever happens in the session, which is free for other work", async () => {
    const goOn: ((run: Opened) => Promise<void>)[] = [
      ({ writes }) => writes(),
      ({ types }) => types("implement"),
      ({ types }) => types("pr"),
      ({ types }) => types("some-other-skill"),
      ({ says }) => says(reportOf("implement", TO_RETRO)),
      async ({ clears, writes }) => {
        await clears("s1", "s2");
        await writes("s2");
      },
    ];
    for (const act of goOn) {
      const run = await endSuggested();
      await run.accept();
      expect(run.buttonsOf("implement")).toEqual([]);
      expect(await run.freeSessions("s1")).toEqual(["s1"]);
      await run.open("run");
      await act(run);
      expect([run.steps(), run.shown().suggestion]).toEqual([ALL_SKIPPED, undefined]);
    }
  });

  test("after /clear, it can still be accepted", async () => {
    const run = await endSuggested({ other: OTHER });
    await run.clears("s1", "s2");
    // The cleared session is the Run's.
    expect(await run.freeSessions("s1", "s2")).toEqual(["s1"]);
    await run.open("run");
    await run.accept();
    expect([run.steps(), run.steps("other")]).toEqual([ALL_SKIPPED, OTHER.steps]);
  });

  test("after accepting it, a skipped Step still has its button, also once VS Code was reloaded", async () => {
    const ended = await endSuggested();
    await ended.accept();
    const reloaded = await openRun({ run: saved(ended) });
    for (const run of [ended, reloaded]) {
      expect([run.shown().hint, run.buttonsOf("retro")]).toEqual(["This Workflow Run is finished", ["Start in Fake Agent"]]);
      await run.click("retro", "Start in Fake Agent");
      expect(run.started).toMatchObject([{ name: "retro" }]);
      expect(run.steps()).toEqual(SKIPPED);
      expect(saved(run).skipReasons).toEqual({ pr: END.reason });
    }
  });
});

describe("A skipped Step", () => {
  test("can still be started by typing its Skill, also before the suggested one has started, and its reason goes", async () => {
    for (const isUnderWay of [true, false]) {
      const run = await suggested();
      await run.accept();
      if (isUnderWay) await run.types("retro");
      expect(run.buttonsOf("implement")).toEqual(isUnderWay ? [] : [NOT_FINISHED]);
      await run.types("pr");
      expect(run.steps()).toEqual({ implement: "done", pr: "in progress" });
      expect(saved(run)).not.toHaveProperty("skipReasons");
    }
  });

  test("can be started by its button, and the Run then goes on from there", async () => {
    for (const isUnderWay of [true, false]) {
      const run = await suggested();
      await run.accept();
      if (isUnderWay) await run.types("retro");
      expect(run.buttonsOf("implement")).toEqual(isUnderWay ? [] : [NOT_FINISHED]);
      expect(run.buttonsOf("pr")).toEqual(["Start in Fake Agent"]);
      await run.click("pr", "Start in Fake Agent");
      expect(run.started.map(({ name, session }) => [name, session])).toEqual([["retro", "s1"], ["pr", "s1"]]);
      expect([run.steps(), run.shown().suggestion]).toEqual([{ implement: "done", pr: "in progress" }, undefined]);
      expect(saved(run)).not.toHaveProperty("skipReasons");
      await run.types("pr");
      await run.says(reportOf("pr", { next: "retro", reason: "It is open." }));
      expect(run.steps()).toEqual({ implement: "done", pr: "done", retro: "in progress" });
    }
  });

  test("can be started by its button when the user skipped it, and also after the Run has ended and VS Code was reloaded", async () => {
    const run = await openRun({ run: { workflow: "build-ticket", steps: { implement: "done", pr: "skipped", retro: "done" } }, other: AT_START });
    await run.open("other");
    await run.open("run");
    expect(run.shown().hint).toBe("This Workflow Run is finished");
    await run.click("pr", "Start in Fake Agent");
    expect(run.started).toMatchObject([{ name: "pr" }]);
    expect(run.steps()).toEqual({ implement: "done", pr: "in progress" });
    // It is the one that the user works on now.
    await run.send();
    expect(run.files[".skill-relay/local/progress.md"]).toContain("▶️ **Write the pull request**");
  });

  test("isn't gone back to while a start is under way, for this Run or another one", async () => {
    for (const starting of ["run", "other"]) {
      for (const call of ["startNew", "continueSession"] as const) {
        const run = await openRun({ linked: call === "continueSession" && starting === "run", run: { ...AT_START, steps: SKIPPED }, other: AT_START });
        if (call === "continueSession" && starting === "other") {
          await run.open("other");
          await run.types("implement", "s2");
        }
        let done!: (result: StartResult) => void;
        const original = { ...run.agent };
        run.agent[call] = () => new Promise((resolve) => (done = resolve));
        await run.open(starting);
        const [stepId, name] = starting === "run" ? ["retro", "retro"] : ["implement", "implement"];
        const isStarted = run.click(stepId, call === "startNew" ? "Start in a new terminal" : "Start in Fake Agent");
        await new Promise((resolve) => setTimeout(resolve));
        expect(run.started.map((one) => one.name)).toEqual([name]);
        await run.open("run");
        await run.view.receive({ type: "startSkipped", runId: "run", stepId: "pr" });
        expect([run.steps(), run.shown().notice]).toEqual([SKIPPED, "Fake Agent is still being started for something else. Start pr once that is done"]);
        done({ session: call === "startNew" ? "new" : starting === "run" ? "s1" : "s2" });
        await isStarted;
        Object.assign(run.agent, original);
        expect(run.shown().notice).toBeUndefined();
        await run.view.receive({ type: "startSkipped", runId: "run", stepId: "pr" });
        expect(run.steps()).toEqual({ implement: "done", pr: "in progress" });
      }
    }
  });

  test("that ends at a branch can be started while the Run waits there", async () => {
    const run = await openRun({ run: { workflow: "bug-fix", steps: { diagnose: "in progress" } } });
    await run.click("diagnose", "Skip");
    expect(run.buttonsOf("diagnose")).toEqual(["Code is too hard to test", "Bug is fixed", "Start in Fake Agent"]);
    await run.click("diagnose", "Start in Fake Agent");
    expect([run.steps(), run.started.map(({ name }) => name)]).toEqual([{ diagnose: "in progress" }, ["diagnosing-bugs"]]);
  });

  test("gets a new session when the Run has none", async () => {
    const run = await openRun({ linked: false, run: { workflow: "build-ticket", steps: SKIPPED } });
    await run.click("pr", "Start in a new terminal");
    expect(run.started.map(({ name, session }) => [name, session])).toEqual([["pr", undefined]]);
    await run.says(reportOf("pr"), "new");
    expect(run.steps()).toEqual({ implement: "done", pr: "done", retro: "in progress" });
  });

  test("can be an extra one, or come before an extra one, which is then forgotten like any Step after it", async () => {
    const extra = { id: "code-review-extra-1", skill: "code-review", after: "implement", state: "skipped", reason: "It is large." };
    const skipped = await openRun({ run: { workflow: "build-ticket", steps: { implement: "done", pr: "in progress" }, extraSteps: [extra] } });
    await skipped.click(extra.id, "Start in Fake Agent");
    expect(skipped.started).toMatchObject([{ name: "code-review" }]);
    expect([skipped.steps(), saved(skipped).extraSteps]).toEqual([{ implement: "done", pr: "in progress" }, [{ ...extra, state: "in progress" }]]);

    const before = await openRun({ run: { workflow: "build-ticket", steps: SKIPPED, extraSteps: [{ ...extra, after: "pr", state: "in progress" }] } });
    await before.click("pr", "Start in Fake Agent");
    expect(before.steps()).toEqual({ implement: "done", pr: "in progress" });
    expect(saved(before)).not.toHaveProperty("extraSteps");
  });

  test("at a branch, one on the chosen way can be started, and the way after it is then open again", async () => {
    const run = await openRun({ run: { workflow: "refactor", steps: { "find-improvement": "done", grill: "skipped", implement: "in progress" }, paths: { grill: "implement" } } });
    await run.click("grill", "Start in Fake Agent");
    expect([run.steps(), run.paths()]).toEqual([{ "find-improvement": "done", grill: "in progress" }, {}]);
  });

  test("that is still to come in a loop has no button, and a click that comes too late does nothing", async () => {
    const pack = {
      namespace: "mattpocock-skills",
      skills: ["tdd", "pr"],
      workflows: [{ id: "loop", title: "Loop", steps: [{ id: "build", skill: "tdd", next: "send" }, { id: "send", skill: "pr", next: [{ step: "build", when: "Again" }] }] }],
    };
    const loop = await openRun({ allowLoops: true, pack, run: { workflow: "own/loop", steps: { build: "in progress", send: "skipped" } } });
    expect(loop.buttonsOf("send")).toEqual([]);
    const run = await openRun({ run: { workflow: "build-ticket", steps: SKIPPED } });
    const { message } = run.shown().graph.nodes[1].actions![0];
    await run.types("pr");
    await run.says(reportOf("pr"));
    await run.view.receive(message);
    expect([run.steps(), run.started]).toEqual([{ implement: "done", pr: "done", retro: "in progress" }, []]);
  });
});

describe("The Run's file", () => {
  test("keeps the reason with the skipped Steps, apart from their states", async () => {
    const run = await suggested();
    await run.accept();
    expect(saved(run)).toEqual({ ...AT_START, startedAt: "2026-12-01T10:00:00Z", steps: SKIPPED, skipReasons: { pr: "It is open already." } });
  });

  test("opened again, the Run is where it was, and goes on without losing the reason", async () => {
    const skipReasons = { pr: "It is open already." };
    const run = await openRun({ run: { ...AT_START, steps: SKIPPED, skipReasons } });
    expect(run.shown().suggestion).toBeUndefined();
    await run.click("retro", "Mark Done");
    expect(saved(run)).toMatchObject({ steps: { ...SKIPPED, retro: "done" }, skipReasons });
  });

  test("a reason that an older version left behind doesn't count for a Step that the user then skips", async () => {
    const run = await openRun({ run: { ...AT_START, steps: { implement: "done", pr: "in progress" }, skipReasons: { pr: "It is open already." } } });
    await run.click("pr", "Skip");
    expect(run.steps()).toEqual(SKIPPED);
    expect(saved(run)).not.toHaveProperty("skipReasons");
  });

  test.each([
    ["no mapping", "none", '"skipReasons" must be a mapping'],
    ["a reason that is no text", { pr: 1 }, '"skipReasons.pr" must be non-empty text'],
  ])("with %s, it can't be opened and says why", async (_, skipReasons, error) => {
    const { core, files } = await openRun();
    files[pathOf("run")] = JSON.stringify({ ...AT_START, startedAt: "2026-12-01T10:00:00Z", skipReasons });
    let state: ViewState | undefined;
    const other = core.attachView({ post: (message) => (state = message.state) });
    await core.loadRuns();
    await other.receive({ type: "selectRun", runId: "run" });
    expect(state).toMatchObject({ kind: "error", details: [error] });
  });
});
