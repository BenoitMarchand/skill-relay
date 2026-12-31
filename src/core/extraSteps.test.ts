import { describe, expect, test } from "vitest";
import { parse } from "yaml";
import type { StartResult, ViewState } from "./index";
import { NOT_FINISHED, openRun, pathOf, reportOf } from "./openRun";

/*
 * What can happen around an extra Step E, after the Step F that the Agent has finished. N is what was next before: a Step, a
 * choice of path or the end of the Run. "As today" is what `finishedByAgent.test.ts` and `runs.test.ts` say of any Step.
 *
 * |                            | E is suggested           | E is added, not started  | E is under way           | E has ended, N is next   |
 * |----------------------------|--------------------------|--------------------------|--------------------------|--------------------------|
 * | the suggestion's button    | "one click adds it"      | "when the start fails"   | not shown                | as today, for N          |
 * | types E's Skill            | "typing its Skill"       | "when the start fails"   | as today: nothing        | "goes back to it"        |
 * | types F's Skill            | reopens F, as today      | "typing an earlier"      | "typing an earlier"      | "typing an earlier"      |
 * | types N's Skill, or later  | as today                 | "typing another"         | "typing a later"         | as today                 |
 * | types a Skill of no Step   | reopens F, as today      | "writing before"         | as today: nothing        | "reopened"               |
 * | the Agent starts a Skill   | "the Agent itself"       | as today                 | "the Agent itself"       | "the Agent itself"       |
 * | the Agent reports          | newer advice, as today   | "a late report"          | "goes on with"           | "several in a row"       |
 * | writes a message           | reopens F, as today      | "writing before"         | as today: nothing        | "reopened"               |
 * | Done, Skip (or a command)  | as today, for N          | "finished or skipped"    | "finished or skipped"    | as today, for N          |
 * | "Not finished yet"         | as today, for F          | "writing before"         | not shown                | "reopened"               |
 * | /clear                     | "after /clear"           | as today                 | "after /clear"           | as today: button only    |
 * | reload, or another version | gone, as today           | "opened again"           | "opened again"           | "opened again"           |
 * | the Run had ended          | "after the last Step"    | "after the last Step"    | "after the last Step"    | "after the last Step"    |
 */

const REVIEW = { extra: "code-review", reason: "It is large." };
/** The Workflow "Bug fix" has a Step whose id and Skill are both `code-review`. */
const AT_REVIEW = { workflow: "bug-fix", steps: { diagnose: "done", "code-review": "in progress" }, paths: { diagnose: "code-review" } };

type Opened = Awaited<ReturnType<typeof openRun>>;

/** What the graph shows, from left to right: each Step's name, and its state once it is reached. */
const graphOf = ({ shown }: Opened) =>
  [...shown().graph.nodes].sort((a, b) => a.column - b.column || a.row - b.row).map(({ title, skill, progress }) => [title ?? skill, progress?.state]);

/** The Agent has finished a Step and suggests an extra one. */
async function suggested(finished = "implement", given: Parameters<typeof openRun>[0] = {}, advice: object = REVIEW) {
  const run = await openRun(given);
  await run.says(reportOf(finished, advice));
  expect(run.shown().suggestion?.badge).toBe("Recommended extra Step, for this Workflow Run only");
  return run;
}

/** The user has accepted it, and its Skill has started. */
async function underWay(...given: Parameters<typeof suggested>) {
  const run = await suggested(...given);
  await run.accept();
  await run.types(run.started.at(-1)!.name);
  expect(run.shown().suggestion).toBeUndefined();
  return run;
}

describe("The Agent suggests an extra Step", () => {
  test("the suggestion says so, and nothing is added or started yet", async () => {
    const run = await suggested();
    expect(run.shown().suggestion).toMatchObject({ title: "Review the code", reason: "It is large." });
    expect(graphOf(run)).toEqual([["Write the code", "done"], ["Write the pull request", "in progress"], ["Learn from the session", undefined]]);
    expect(run.started).toEqual([]);
    expect(parse(run.files[pathOf("run")])).not.toHaveProperty("extraSteps");
  });

  test("one click adds it to this Run in its place, and starts it", async () => {
    const run = await suggested("implement", { other: { workflow: "build-ticket", steps: { implement: "in progress" } } });
    await run.accept();
    expect(run.started).toMatchObject([{ name: "code-review", session: "s1" }]);
    expect(graphOf(run)).toEqual([
      ["Write the code", "done"],
      ["Review the code", "in progress"],
      ["Write the pull request", undefined],
      ["Learn from the session", undefined],
    ]);
    const [, extra] = run.shown().graph.nodes;
    expect(extra.description).toContain("Claude checks the changes");
    expect(run.shown().graph.edges.map(({ from, to, taken }) => [from, to, taken])).toEqual([
      ["implement", extra.id, true],
      [extra.id, "pr", undefined],
      ["pr", "retro", undefined],
    ]);
    await run.open("other");
    expect(graphOf(run)).toHaveLength(3);
  });
});

/** The states of the graph's Steps, in their order. */
const states = (run: Opened) => graphOf(run).map(([, state]) => state);
const extrasIn = ({ files }: Opened) => parse(files[pathOf("run")]).extraSteps as { id: string; state: string }[] | undefined;
const idOf = (run: Opened, index = 0) => extrasIn(run)![index].id;

describe("An extra Step in progress", () => {
  test("goes on with the Step that was next once it is finished, whoever says so", async () => {
    const ends: ((run: Opened) => Promise<void>)[] = [
      ({ says }) => says(reportOf("code-review")),
      ({ says }) => says(reportOf("mattpocock-skills:code-review")),
      (run) => run.click(idOf(run), "Mark Done"),
      ({ command }) => command("done"),
    ];
    for (const end of ends) {
      const run = await underWay();
      await end(run);
      expect(states(run)).toEqual(["done", "done", "in progress", undefined]);
      expect(run.steps()).toEqual({ implement: "done", pr: "in progress" });
    }
  });

  test("is finished or skipped by its buttons, also before it has started", async () => {
    for (const open of [suggested, underWay]) {
      const run = await open();
      if (open === suggested) await run.accept();
      expect(run.buttonsOf(idOf(run))).toEqual(expect.arrayContaining(["Start in Fake Agent", "Mark Done", "Skip"]));
      await run.click(idOf(run), "Skip");
      expect(states(run)).toEqual(["done", "skipped", "in progress", undefined]);
      await run.writes();
      expect(states(run)).toEqual(["done", "skipped", "in progress", undefined]);
    }
  });

  test("goes on with the choice of path that was next, and the suggested path is one click away", async () => {
    const run = await underWay("diagnose", { run: { workflow: "bug-fix", steps: { diagnose: "in progress" } } }, { extra: "prototype", reason: "Two ways to fix it." });
    expect(states(run)).toEqual(["done", "in progress", undefined, undefined, undefined, undefined, undefined]);
    await run.says(reportOf("prototype", { next: "code-review", reason: "It is fixed." }));
    const id = idOf(run);
    expect(run.shown().hint).toBe("Choose the path to take after Try it out");
    expect(run.buttonsOf(id)).toEqual(["Code is too hard to test", "Bug is fixed", NOT_FINISHED]);
    expect(run.shown().suggestion).toMatchObject({ title: "Review the code", badge: "Recommended" });
    await run.accept();
    expect([run.steps(), run.paths()]).toEqual([{ diagnose: "done", "code-review": "in progress" }, { diagnose: "code-review" }]);
    expect(run.shown().graph.edges.filter(({ taken }) => taken).map(({ from, to }) => [from, to])).toEqual([["diagnose", id], [id, "code-review"]]);
  });

  test("the path after it can be chosen by its button", async () => {
    const run = await underWay("diagnose", { run: { workflow: "bug-fix", steps: { diagnose: "in progress" } } }, { extra: "prototype", reason: "Two ways to fix it." });
    await run.says(reportOf("prototype", {}));
    await run.click(idOf(run), "Bug is fixed");
    expect([run.steps(), run.paths()]).toEqual([{ diagnose: "done", "code-review": "in progress" }, { diagnose: "code-review" }]);
  });

  test("is started again by its button when it was already under way", async () => {
    const run = await underWay();
    await run.click(idOf(run), "Start in Fake Agent");
    expect(run.started.map(({ name }) => name)).toEqual(["code-review", "code-review"]);
  });

  test("can be started, finished and skipped with /skill-relay, which shows it", async () => {
    const run = await underWay();
    const shownList = "- ✅ Write the code\n- ▶️ **Review the code**\n- ⬜ Write the pull request\n- ⬜ Learn from the session";
    expect(run.files[".skill-relay/local/progress.md"]).toContain(shownList);
    await run.command("start");
    expect(run.answer()).toContain("Skill Relay starts Review the code");
    await run.says("It starts.");
    expect(run.started).toHaveLength(2);
    await run.command("skip");
    expect(run.answer()).toContain("⏭️ Review the code: Skipped");
    expect(run.answer()).toContain("- ⏭️ Review the code (Skipped)\n- ▶️ **Write the pull request**");
  });

  test("after /clear, it goes on in the new session, and an older suggestion is still followed there", async () => {
    const run = await suggested();
    await run.clears("s1", "s2");
    await run.accept();
    expect(run.started).toMatchObject([{ name: "code-review", session: "s2" }]);
    await run.types("code-review", "s2");
    await run.clears("s2", "s3");
    await run.says(reportOf("code-review"), "s3");
    expect(states(run)).toEqual(["done", "done", "in progress", undefined]);
  });

  test("a new session takes the Run when the user starts the extra Step's Skill there", async () => {
    const run = await underWay();
    await run.send({ type: "openSessions", sessions: ["s2"] });
    await run.types("code-review", "s2");
    await run.says(reportOf("code-review"), "s2");
    expect(states(run)).toEqual(["done", "done", "in progress", undefined]);
  });
});

describe("Accepting an extra Step", () => {
  test("typing its Skill does so too, also when the finished Step or the next one runs the same Skill", async () => {
    const run = await suggested();
    await run.types("code-review");
    expect([states(run), run.shown().suggestion]).toEqual([["done", "in progress", undefined, undefined], undefined]);

    const again = await suggested("implement", {}, { extra: "implement", reason: "A part is missing." });
    await again.types("implement");
    expect(states(again)).toEqual(["done", "in progress", undefined, undefined]);

    const next = await suggested("implement", {}, { extra: "pr", reason: "Two pull requests." });
    await next.types("pr");
    expect(graphOf(next).slice(0, 3)).toEqual([["Write the code", "done"], ["Write the pull request", "in progress"], ["Write the pull request", undefined]]);
  });

  test("when the start fails, it is added once, and can be tried again by the suggestion or by typing", async () => {
    for (const again of ["accept", "types"] as const) {
      const run = await suggested();
      const { continueSession } = run.agent;
      run.agent.continueSession = () => Promise.reject(new Error("no terminal"));
      await run.accept();
      expect(run.shown().notice).toBe("code-review could not be started: no terminal");
      run.agent.continueSession = continueSession;
      await (again === "accept" ? run.accept() : run.types("code-review"));
      expect(states(run)).toEqual(["done", "in progress", undefined, undefined]);
      expect(run.started).toHaveLength(again === "accept" ? 2 : 1);
    }
  });

  test("writing before it has started puts the Step before back in progress and takes it out again", async () => {
    const goBack: ((run: Opened) => Promise<void>)[] = [
      ({ writes }) => writes(),
      ({ click }) => click("implement", NOT_FINISHED),
      ({ types }) => types("some-other-skill"),
    ];
    for (const back of goBack) {
      const run = await suggested();
      await run.accept();
      expect(run.buttonsOf("implement")).toEqual([NOT_FINISHED]);
      await back(run);
      expect(states(run)).toEqual(["in progress", undefined, undefined]);
      expect(extrasIn(run)).toBeUndefined();
    }
  });

  test("a late report on a Step with the same Skill doesn't finish it before it has started", async () => {
    const run = await openRun({ run: AT_REVIEW });
    await run.click("code-review", "Mark Done");
    await run.says(reportOf("code-review", { extra: "code-review", reason: "Much was fixed." }));
    await run.accept();
    await run.says(reportOf("code-review", { extra: "code-review", reason: "Still much." }));
    expect(extrasIn(run)).toMatchObject([{ state: "in progress" }]);
    await run.types("code-review");
    await run.says(reportOf("code-review"));
    expect(extrasIn(run)).toMatchObject([{ state: "done" }]);
  });

  test("the Agent itself can't: only the user adds a Step", async () => {
    const run = await suggested();
    await run.agentStarts("code-review");
    expect(states(run)).toEqual(["done", "in progress", undefined]);
    expect(run.shown().suggestion).toBeDefined();
  });

  test("a click that comes too late adds nothing", async () => {
    const run = await suggested();
    const { message } = run.shown().suggestion!.actions[0];
    await run.types("pr");
    await run.view.receive(message);
    expect([states(run), run.started]).toEqual([["done", "in progress", undefined], []]);
  });

  test("the pack's setup Skill and one from outside the Skill Pack can't be suggested", async () => {
    for (const extra of ["setup-matt-pocock-skills", "deploy"]) {
      const run = await openRun();
      await run.says(reportOf("implement", { extra, reason: "It is ready." }));
      expect(states(run)).toEqual(["done", "in progress", undefined]);
      expect(run.shown().suggestion).toBeUndefined();
    }
  });
});

describe("Several extra Steps", () => {
  test("several in a row work, and each says how many times its Skill has run", async () => {
    const run = await openRun({ run: AT_REVIEW });
    const more = (times: number) => ({ extra: "code-review", reason: `Round ${times}` });
    for (const [times, title] of [[2, "Review the code (2nd time)"], [3, "Review the code (3rd time)"], [4, "Review the code (4th time)"]] as const) {
      await run.says(reportOf("code-review", more(times)));
      expect(run.shown().suggestion).toMatchObject({ title, reason: `Round ${times}` });
      await run.accept();
      await run.types("code-review");
      expect(run.core.listRuns()[0].status).toBe(title);
    }
    await run.says(reportOf("code-review", { next: "pr", reason: "Clean." }));
    expect(run.shown().suggestion).toMatchObject({ title: "Write the pull request", badge: "Recommended" });
    const names = ["Review the code", "Review the code (2nd time)", "Review the code (3rd time)", "Review the code (4th time)"];
    expect(graphOf(run).filter(([name]) => name?.startsWith("Review"))).toEqual(names.map((name) => [name, "done"]));
    expect(run.files[".skill-relay/local/progress.md"]).toContain(names.map((name) => `- ✅ ${name}\n`).join(""));
    expect(run.steps()).toEqual({ diagnose: "done", "code-review": "done", pr: "in progress" });
  });

  test("a skipped one doesn't count as a time, but a planned Step does", async () => {
    const run = await suggested();
    await run.accept();
    await run.click(idOf(run), "Skip");
    expect(graphOf(run)[1]).toEqual(["Review the code", "skipped"]);
    const twice = await openRun({ run: { workflow: "build-ticket", steps: { implement: "done", pr: "in progress" } } });
    await twice.says(reportOf("pr", { extra: "implement", reason: "CI fails." }));
    await twice.accept();
    await twice.types("implement");
    expect(graphOf(twice)[2]).toEqual(["Write the code (2nd time)", "in progress"]);
    expect(states(twice)).toEqual(["done", "done", "in progress", undefined]);
  });

  test("the Agent's report names the Skill, which another Step may have as its id", async () => {
    const run = await openRun({ run: AT_REVIEW });
    await run.click("code-review", "Mark Done");
    await run.types("pr");
    await run.says(reportOf("pr", { extra: "code-review", reason: "CI fails." }));
    await run.accept();
    await run.types("code-review");
    await run.says(reportOf("code-review", { next: "retro", reason: "Fixed." }));
    expect(run.steps()).toEqual({ diagnose: "done", "code-review": "done", pr: "done", retro: "in progress" });
    expect(extrasIn(run)).toMatchObject([{ after: "pr", state: "done" }]);
  });

  test("one after the last Step puts the Run back to work until it is done", async () => {
    const run = await suggested("retro", { run: { workflow: "build-ticket", steps: { implement: "done", pr: "done", retro: "in progress" } } });
    expect(run.finished).toEqual(["run"]);
    await run.accept();
    expect(run.core.listRuns()[0].state).toBe("unfinished");
    expect(run.started).toMatchObject([{ name: "code-review", session: "s1" }]);
    await run.types("code-review");
    await run.says(reportOf("code-review", { end: true, reason: "Clean." }));
    expect(states(run)).toEqual(["done", "done", "done", "done"]);
    expect([run.finished, run.shown().hint]).toEqual([["run", "run"], "This Workflow Run is finished"]);
    // Like any last Step.
    await run.writes();
    expect(states(run)).toEqual(["done", "done", "done", "in progress"]);
  });

  test("a report that comes right after the user ended the Run still suggests one, unless another Run has the session", async () => {
    const given = { run: { workflow: "build-ticket", steps: { implement: "done", pr: "done", retro: "in progress" } }, other: { workflow: "build-ticket", steps: { implement: "in progress" } } };
    const run = await openRun(given);
    await run.click("retro", "Mark Done");
    await run.says(reportOf("retro", REVIEW));
    expect(run.shown().suggestion?.title).toBe("Review the code");
    await run.accept();
    expect(states(run)).toEqual(["done", "done", "done", "in progress"]);

    const taken = await openRun(given);
    await taken.click("retro", "Mark Done");
    await taken.open("other");
    await taken.types("implement");
    await taken.says(reportOf("retro", REVIEW));
    await taken.open("run");
    expect([taken.shown().hint, taken.shown().suggestion]).toEqual(["This Workflow Run is finished", undefined]);
  });

  test("typing the Skill suggested after the last Step adds it too", async () => {
    const run = await suggested("retro", { run: { workflow: "build-ticket", steps: { implement: "done", pr: "done", retro: "in progress" } } });
    await run.types("code-review");
    expect(states(run)).toEqual(["done", "done", "done", "in progress"]);
  });

  test("one after a last Step that says how to go on still leads there", async () => {
    const run = await underWay("tickets", { run: { workflow: "new-feature", steps: { grill: "done", spec: "done", tickets: "in progress" }, paths: { grill: "spec" } } }, { extra: "prototype", reason: "One is unclear." });
    // As it does at the last Step itself.
    await run.types("implement");
    expect(extrasIn(run)).toMatchObject([{ state: "done" }]);
    expect(run.shown().hint).toBe('This Workflow Run is finished. Go on with "Build a ticket" for each ticket');
  });
});

describe("A finished extra Step", () => {
  test("is reopened by a message, a Skill of no Step or its button, until the next one starts", async () => {
    const goBack: ((run: Opened) => Promise<void>)[] = [
      ({ writes }) => writes(),
      (run) => run.click(idOf(run), NOT_FINISHED),
      ({ types }) => types("some-other-skill"),
    ];
    for (const back of goBack) {
      const run = await underWay();
      await run.says(reportOf("code-review"));
      await back(run);
      expect(states(run)).toEqual(["done", "in progress", undefined, undefined]);
      await run.says(reportOf("code-review"));
      await run.types("pr");
      await run.writes();
      expect(states(run)).toEqual(["done", "done", "in progress", undefined]);
    }
  });

  test("keeps an Answer given while it was in progress", async () => {
    const run = await underWay();
    await run.says("Fix the title too?");
    await run.view.receive({ type: "sendAnswers", roundId: run.shown().round!.id, answers: ["Yes"] });
    expect(parse(run.files[pathOf("run")]).answers).toMatchObject([{ step: idOf(run), answer: "Yes" }]);
  });
});

describe("Another Skill around an extra Step", () => {
  const LATER = [["pr", ["in progress", undefined]], ["retro", ["skipped", "in progress"]]] as const;

  test("typing a later Step's Skill finishes the extra one", async () => {
    for (const [skill, planned] of LATER) {
      const run = await underWay();
      await run.types(skill);
      expect(states(run)).toEqual(["done", "done", ...planned]);
    }
  });

  test("typing another Skill before the extra Step has started takes it out, or skips it after /clear", async () => {
    for (const [skill, planned] of LATER) {
      const run = await suggested();
      await run.accept();
      await run.types(skill);
      expect(states(run)).toEqual(["done", ...planned]);
      const cleared = await suggested();
      await cleared.accept();
      await cleared.clears("s1", "s2");
      await cleared.types(skill, "s2");
      expect(states(cleared)).toEqual(["done", "skipped", ...planned]);
    }
  });

  test("typing an earlier Step's Skill goes back there, and forgets what came after, as for any Step", async () => {
    const run = await underWay();
    await run.types("implement");
    expect(states(run)).toEqual(["in progress", undefined, undefined]);
    const later = await underWay();
    await later.says(reportOf("code-review"));
    await later.types("pr");
    await later.types("implement");
    expect(states(later)).toEqual(["in progress", undefined, undefined]);
  });

  test("typing the Skill of an extra Step that is done goes back to it, and then on again", async () => {
    const run = await underWay();
    await run.says(reportOf("code-review"));
    await run.types("pr");
    await run.types("code-review");
    expect(states(run)).toEqual(["done", "in progress", undefined, undefined]);
    await run.says(reportOf("code-review"));
    expect(states(run)).toEqual(["done", "done", "in progress", undefined]);
  });

  test("one that the Agent itself starts is a part of the extra Step, and never leads back to one", async () => {
    // `implement` runs a review of its own.
    const run = await underWay();
    await run.says(reportOf("code-review", { extra: "implement", reason: "Findings to fix." }));
    await run.accept();
    await run.types("implement");
    for (const skill of ["code-review", "implement", "pr", "retro"]) await run.agentStarts(skill);
    expect(states(run)).toEqual(["done", "done", "in progress", undefined, undefined]);
    await run.says(reportOf("implement"));
    await run.types("pr");
    await run.agentStarts("code-review");
    expect(states(run)).toEqual(["done", "done", "done", "in progress", undefined]);
  });
});

test("the Agent running the Skill of a finished extra Step doesn't go back past it to a planned one either", async () => {
  const run = await openRun({ run: AT_REVIEW });
  await run.says(reportOf("code-review", { extra: "code-review", reason: "Much was fixed." }));
  await run.accept();
  await run.types("code-review");
  await run.says(reportOf("code-review"));
  await run.types("pr");
  await run.agentStarts("code-review");
  expect(run.steps()).toEqual({ diagnose: "done", "code-review": "done", pr: "in progress" });
  expect(extrasIn(run)).toMatchObject([{ state: "done" }]);
});

describe("Whose session it is", () => {
  const LAST = { workflow: "build-ticket", steps: { implement: "done", pr: "done", retro: "in progress" } };
  const OTHER = { workflow: "build-ticket", steps: { implement: "in progress" } };
  const ended = async () => {
    const run = await openRun({ run: LAST, other: OTHER });
    await run.click("retro", "Mark Done");
    expect(run.shown().hint).toBe("This Workflow Run is finished");
    return run;
  };

  test("after /clear, a late report on an ended Run counts once the new session is known, and only as long as it is this Run's", async () => {
    const run = await ended();
    // Nobody has told yet that s2 has come from s1.
    await run.says(reportOf("retro", REVIEW), "s2");
    expect(run.shown().suggestion).toBeUndefined();
    await run.clears("s1", "s2");
    await run.says(reportOf("retro", REVIEW), "s2");
    expect(run.shown().suggestion?.title).toBe("Review the code");

    const taken = await ended();
    await taken.clears("s1", "s2");
    await taken.open("other");
    await taken.types("implement", "s2");
    await taken.says(reportOf("retro", REVIEW), "s2");
    await taken.open("run");
    expect(taken.shown().suggestion).toBeUndefined();
  });

  test("a session where the user types the extra Step's Skill becomes the Run's while its start is still under way", async () => {
    for (const call of ["startNew", "continueSession"] as const) {
      const run = await underWay();
      // Its session has ended.
      await run.send({ type: "openSessions", sessions: ["s2"] });
      if (call === "startNew") {
        await run.open("run");
        run.agent.continueSession = async () => "lost" as never;
        await run.click(idOf(run), "Start in Fake Agent");
      }
      let done!: (result: StartResult) => void;
      run.agent[call] = () => new Promise((resolve) => (done = resolve));
      const starting =
        call === "startNew"
          ? run.view.receive({ type: "startInNewSession", runId: "run", stepId: idOf(run) })
          : run.click(idOf(run), "Start in Fake Agent");
      await new Promise((resolve) => setTimeout(resolve));
      await run.types("code-review", "s2");
      done("unconfirmed");
      await starting;
      await run.says(reportOf("code-review"), "s2");
      expect(states(run)).toEqual(["done", "done", "in progress", undefined]);
    }
  });
});

describe("The Run's file", () => {
  test("keeps the extra Step's Skill, place, state and reason, apart from the planned Steps", async () => {
    const run = await underWay();
    expect(parse(run.files[pathOf("run")])).toEqual({
      workflow: "build-ticket",
      startedAt: "2026-12-01T10:00:00Z",
      // An older version, which doesn't know extra Steps, finds the Run at the Step that comes next.
      steps: { implement: "done", pr: "in progress" },
      extraSteps: [{ id: "code-review-extra-1", skill: "code-review", after: "implement", state: "in progress", reason: "It is large." }],
    });
  });

  test("opened again, the Run is where it was", async () => {
    const extraSteps = [
      { id: "code-review-extra-1", skill: "code-review", after: "implement", state: "done", reason: "It is large.", note: "from a newer version" },
      { id: "code-review-extra-2", skill: "code-review", after: "implement", state: "in progress", reason: "Much was fixed." },
    ];
    const run = await openRun({ run: { workflow: "build-ticket", steps: { implement: "done", pr: "in progress" }, extraSteps } });
    expect(graphOf(run).slice(0, 3)).toEqual([["Write the code", "done"], ["Review the code", "done"], ["Review the code (2nd time)", "in progress"]]);
    await run.says(reportOf("code-review"));
    expect(extrasIn(run)).toEqual([extraSteps[0], { ...extraSteps[1], state: "done" }]);
  });

  test("an older version may have gone on or back meanwhile", async () => {
    const extra = { id: "code-review-extra-1", skill: "code-review", after: "pr", state: "in progress", reason: "It is large." };
    const on = await openRun({ run: { workflow: "build-ticket", steps: { implement: "done", pr: "done", retro: "done" }, extraSteps: [extra] } });
    await on.says(reportOf("code-review"));
    expect([states(on), on.shown().hint]).toEqual([["done", "done", "done", "done"], "This Workflow Run is finished"]);
    const back = await openRun({ run: { workflow: "build-ticket", steps: { implement: "in progress" }, extraSteps: [extra] } });
    expect(states(back)).toEqual(["in progress", undefined, undefined]);
  });

  test("an extra Step that an older version went back past is given up once another is added", async () => {
    const extra = { id: "code-review-extra-1", skill: "code-review", after: "pr", state: "in progress", reason: "It is large." };
    const run = await openRun({ run: { workflow: "build-ticket", steps: { implement: "in progress" }, extraSteps: [extra] } });
    await run.says(reportOf("implement", { extra: "tdd", reason: "A test is missing." }));
    await run.accept();
    expect(extrasIn(run)).toMatchObject([{ skill: "tdd", state: "in progress" }]);
  });

  test("an older version may have gone back to the very Step that the extra one follows, which then comes first", async () => {
    const extra = { id: "code-review-extra-1", skill: "code-review", after: "implement", state: "in progress", reason: "It is large." };
    const run = await openRun({ run: { workflow: "build-ticket", steps: { implement: "in progress" }, extraSteps: [extra] } });
    expect(states(run)).toEqual(["in progress", undefined, undefined]);
    await run.says(reportOf("implement"));
    expect(states(run)).toEqual(["done", "in progress", undefined, undefined]);
    await run.types("code-review");
    await run.says(reportOf("code-review"));
    expect(states(run)).toEqual(["done", "done", "in progress", undefined]);
  });

  test.each([
    ["no list", "none", '"extraSteps" must be a list'],
    ["an entry that is no mapping", ["code-review"], '"extraSteps[0]" must be a mapping'],
    ["an unknown state", [{ id: "x", skill: "tdd", after: "implement", state: "paused", reason: "Why" }], '"extraSteps[0].state" must be one of: in progress, done, skipped'],
    ["a missing Skill", [{ id: "x", after: "implement", state: "done", reason: "Why" }], '"extraSteps[0].skill" must be non-empty text'],
    ["a place that isn't there", [{ id: "x", skill: "tdd", after: "deploy", state: "done", reason: "Why" }], '"extraSteps[0].after": there is no Step "deploy" in this Workflow'],
    ["the id of another Step", [{ id: "pr", skill: "tdd", after: "implement", state: "done", reason: "Why" }], '"extraSteps[0].id": "pr" is already used'],
  ])("with %s, it can't be opened and says why", async (_, extraSteps, error) => {
    const { core, files } = await openRun();
    files[pathOf("run")] = JSON.stringify({ workflow: "build-ticket", startedAt: "2026-12-01T10:00:00Z", steps: { implement: "in progress" }, extraSteps });
    let state: ViewState | undefined;
    const other = core.attachView({ post: (message) => (state = message.state) });
    await core.loadRuns();
    await other.receive({ type: "selectRun", runId: "run" });
    expect(state).toMatchObject({ kind: "error", details: expect.arrayContaining([error]) });
  });
});

test("with loops, a second round leaves an extra Step of the first one as it is, and can get its own", async () => {
  const run = await openRun({
    allowLoops: true,
    pack: {
      namespace: "mattpocock-skills",
      skills: ["tdd", "pr", "code-review"],
      workflows: [{ id: "loop", title: "Loop", steps: [{ id: "build", skill: "tdd", next: "send" }, { id: "send", skill: "pr", next: [{ step: "build", when: "Again" }] }] }],
    },
    run: { workflow: "own/loop", steps: { build: "in progress" } },
  });
  for (const round of [1, 2]) {
    await run.says(reportOf("build", { extra: "code-review", reason: `Round ${round}` }));
    expect(run.shown().suggestion?.reason).toBe(`Round ${round}`);
    await run.accept();
    await run.types("code-review");
    await run.says(reportOf("code-review", { next: "send", reason: "Clean." }));
    expect(run.steps()).toEqual({ build: "done", send: "in progress" });
    await run.click("send", "Mark Done");
    expect(run.steps()).toEqual({ build: "in progress", send: "done" });
  }
  expect(extrasIn(run)!.map(({ state }) => state)).toEqual(["done", "done"]);
});
