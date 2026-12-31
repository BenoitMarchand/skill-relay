import { readFileSync } from "node:fs";
import { afterEach, describe, expect, test } from "vitest";
import { parse } from "yaml";
import { fakeAdapter } from "./fakeAdapter";
import { createCore, type AgentEvent, type InstalledSkill, type IsFree, type StartResult, type ViewState, type Work } from "./index";
import { memoryFiles } from "./memoryFiles";

const defaultSkillPack = readFileSync("skill-packs/default.yaml", "utf8");
const fromPlugin = (name: string): InstalledSkill => ({ name, namespace: "mattpocock-skills" });
const pathOf = (id: string) => `.skill-relay/runs/${id}.yaml`;
const NOT_FINISHED = "Not finished yet";

const block = (content: string) => `The Step is finished.\n\n\`\`\`skill-relay-step\n${content}\n\`\`\``;
const reportOf = (finished: string, more: object = { next: "pr", reason: "The tests pass." }) => block(JSON.stringify({ finished, ...more }));

/** What went wrong while the Agent was followed. */
const errors: unknown[] = [];
afterEach(() => expect(errors.splice(0)).toEqual([]));

/**
 * Opens VS Code on a repo with the Runs `run` and, when given, `other`. The user opens `run`, whose session is `s1` unless
 * `linked` is false.
 */
async function openRun({
  run = { workflow: "build-ticket", steps: { implement: "in progress" } } as object,
  other = undefined as object | undefined,
  linked = true,
} = {}) {
  const files: Record<string, string> = {
    [pathOf("run")]: JSON.stringify({ startedAt: "2026-12-01T10:00:00Z", ...run }),
    ...(other && { [pathOf("other")]: JSON.stringify({ startedAt: "2026-12-02T10:00:00Z", ...other }) }),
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
        listSkills: async () => ["implement", "pr", "retro", "tdd", "to-tickets", "diagnosing-bugs", "code-review"].map(fromPlugin),
        followSession: (listener) => ((emit = listener), () => {}),
        startNew: async ({ name }, work) => (started.push({ name, work }), agent.startNew()),
        continueSession: async (session, { name }, work) => (started.push({ name, work, session }), agent.continueSession(session)),
        ask: async (_, __, free) => ((isFree = free), "session"),
      }),
      translate: (message, ...args) => message.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)])),
      defaultSkillPack,
      allowLoops: false,
      repo: memoryFiles(files),
      keepRunsOutOfGit: false,
    });
    core.followAgent((error) => errors.push(error));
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

const AT_START = { implement: "in progress" };
const AFTER_IMPLEMENT = { implement: "done", pr: "in progress" };
const ALL_DONE = { implement: "done", pr: "done", retro: "done" };
const AT_LAST = { workflow: "build-ticket", steps: { implement: "done", pr: "done", retro: "in progress" } };
/** At a branch once it is finished. */
const BUG_FIX = { workflow: "bug-fix", steps: { diagnose: "in progress" } };

describe("The Agent reports the end of a Step", () => {
  test("the Step in progress is finished, and nothing starts", async () => {
    const { says, steps, started, shown } = await openRun();
    await says(reportOf("implement"));
    expect(steps()).toEqual(AFTER_IMPLEMENT);
    expect(started).toEqual([]);
    expect(shown().graph.nodes.map(({ progress }) => progress?.state)).toEqual(["done", "in progress", undefined]);
  });

  test.each([
    ["the Step by its Skill", reportOf("mattpocock-skills:implement")],
    ["no usable suggestion", reportOf("implement", { next: "deploy" })],
    ["broken JSON", block('{ "finished": "implement", "next": "pr", "reason": "It says "done"." }')],
  ])("a report with %s finishes it all the same", async (_, text) => {
    const { says, steps } = await openRun();
    await says(text);
    expect(steps()).toEqual(AFTER_IMPLEMENT);
  });

  test("at a branch, the user still chooses the path", async () => {
    const { says, steps, buttonsOf } = await openRun({ run: BUG_FIX });
    await says(reportOf("diagnose", { next: "code-review", reason: "It is fixed." }));
    expect(steps()).toEqual({ diagnose: "done" });
    expect(buttonsOf("diagnose")).toEqual(["Code is too hard to test", "Bug is fixed", NOT_FINISHED]);
  });

  test.each([
    ["from a session that belongs to no Run", reportOf("implement"), "s2", true],
    ["about another Step", reportOf("pr"), "s1", true],
    ["about no Step of the Workflow", reportOf("deploy"), "s1", true],
    ["that doesn't say which Step", reportOf(""), "s1", true],
    ["while the Agent is still at work", reportOf("implement"), "s1", false],
    ["missing", "All done.", "s1", true],
  ])("a report %s changes nothing", async (_, text, session, endsTurn) => {
    const { says, steps } = await openRun();
    expect(steps()).toEqual(AT_START);
    await says(text, session, endsTurn);
    expect(steps()).toEqual(AT_START);
    // Reports do count here.
    await says(reportOf("implement"));
    expect(steps()).toEqual(AFTER_IMPLEMENT);
  });

  test("it moves the Run that owns the session, not the active one", async () => {
    const { says, steps, open } = await openRun({ other: { workflow: "build-ticket", steps: AT_START } });
    await open("other");
    await says(reportOf("implement"));
    expect([steps(), steps("other")]).toEqual([AFTER_IMPLEMENT, AT_START]);
  });

  test("the next Step can't be reported before it has started", async () => {
    const { says, types, steps } = await openRun();
    await says(reportOf("implement"));
    await says(reportOf("pr"));
    expect(steps()).toEqual(AFTER_IMPLEMENT);
    await types("pr");
    await says(reportOf("pr", { next: "retro", reason: "It is open." }));
    expect(steps()).toEqual({ implement: "done", pr: "done", retro: "in progress" });
  });
});

describe("A Step that the Agent has finished", () => {
  /** The Agent has just reported it, in the session `s1`. */
  const finished = async (...given: Parameters<typeof openRun>) => {
    const run = await openRun(...given);
    await run.says(reportOf("implement"));
    expect(run.steps()).toEqual(AFTER_IMPLEMENT);
    return run;
  };

  test("goes back in progress when the user writes in the session, and can be finished again", async () => {
    const { writes, says, steps, buttonsOf } = await finished();
    expect(buttonsOf("implement")).toEqual([NOT_FINISHED]);
    await writes();
    expect(steps()).toEqual(AT_START);
    expect(buttonsOf("implement")).toEqual(["Start in Fake Agent", "Mark Done", "Skip"]);
    await says("Done, but one test still fails.");
    expect(steps()).toEqual(AT_START);
    await says(reportOf("implement"));
    expect(steps()).toEqual(AFTER_IMPLEMENT);
  });

  test("goes back in progress by its button, and then the report that comes next counts", async () => {
    const { click, says, steps, buttonsOf } = await finished();
    await click("implement", NOT_FINISHED);
    expect(steps()).toEqual(AT_START);
    expect(buttonsOf("implement")).not.toContain(NOT_FINISHED);
    await says(reportOf("implement"));
    expect(steps()).toEqual(AFTER_IMPLEMENT);
  });

  test("stays finished when the user writes in another session", async () => {
    const { writes, steps } = await finished();
    await writes("s2");
    expect(steps()).toEqual(AFTER_IMPLEMENT);
  });

  test("a message and a new report that come in together are taken in that order", async () => {
    const { send, steps, buttonsOf } = await finished();
    await send({ type: "userMessage", session: "s1" }, { type: "agentMessage", text: reportOf("implement"), endsTurn: true, session: "s1" });
    expect(steps()).toEqual(AFTER_IMPLEMENT);
    expect(buttonsOf("implement")).toEqual([NOT_FINISHED]);
  });

  test("goes back in progress from a branch, also once a path was chosen, which is then forgotten", async () => {
    const { says, writes, click, steps, paths } = await openRun({ run: BUG_FIX });
    await says(reportOf("diagnose"));
    await writes();
    expect(steps()).toEqual({ diagnose: "in progress" });
    await says(reportOf("diagnose"));
    await click("diagnose", "Bug is fixed");
    expect(steps()).toEqual({ diagnose: "done", "code-review": "in progress" });
    await writes();
    expect([steps(), paths()]).toEqual([{ diagnose: "in progress" }, undefined]);
  });

  test("a Skill that the Agent started before it was reopened no longer counts at the branch", async () => {
    const { says, writes, agentStarts, click, steps } = await openRun({ run: BUG_FIX });
    await says(reportOf("diagnose"));
    await agentStarts("tdd");
    await writes();
    await says(reportOf("diagnose"));
    await click("diagnose", "Code is too hard to test");
    expect(steps()).toEqual({ diagnose: "done", "improve-architecture": "in progress" });
  });

  test("stays finished once the next Step has started, whoever started it", async () => {
    for (const start of ["types", "agentStarts"] as const) {
      const run = await finished();
      await run[start]("pr");
      expect(run.buttonsOf("implement")).toEqual([]);
      await run.writes();
      expect(run.steps()).toEqual(AFTER_IMPLEMENT);
    }
  });

  test("stays finished once the Step on a chosen path has started, also when the Agent did so before the choice", async () => {
    const { says, agentStarts, click, writes, steps } = await openRun({ run: BUG_FIX });
    await says(reportOf("diagnose"));
    await agentStarts("code-review");
    await click("diagnose", "Bug is fixed");
    await writes();
    expect(steps()).toEqual({ diagnose: "done", "code-review": "in progress" });
  });

  test("stays finished when the user ends or skips the next Step", async () => {
    for (const [label, state] of [["Mark Done", "done"], ["Skip", "skipped"]]) {
      const { click, writes, steps } = await finished();
      await click("pr", label);
      await writes();
      expect(steps()).toEqual({ implement: "done", pr: state, retro: "in progress" });
    }
  });

  test("a Step that the user marked stays done, whatever is written or reported afterwards", async () => {
    const { click, writes, says, steps, buttonsOf } = await openRun();
    await click("implement", "Mark Done");
    await writes();
    await says(reportOf("implement"));
    expect(steps()).toEqual(AFTER_IMPLEMENT);
    expect(buttonsOf("implement")).toEqual([]);
  });

  test("a Skill typed for more work on it is a message like any other", async () => {
    for (const skill of ["implement", "some-other-skill"]) {
      const { types, steps } = await finished();
      await types(skill);
      expect(steps()).toEqual(AT_START);
    }
  });

  test("another Step's Skill moves the Run on from there, so that the Step in between counts as skipped", async () => {
    const { types, steps, writes } = await finished();
    await types("retro");
    const jumped = { implement: "done", pr: "skipped", retro: "in progress" };
    expect(steps()).toEqual(jumped);
    await writes();
    expect(steps()).toEqual(jumped);
  });

  test("stays finished after /clear, except by its button", async () => {
    const { clears, writes, click, steps } = await finished();
    await clears("s1", "s2");
    await writes("s2");
    expect(steps()).toEqual(AFTER_IMPLEMENT);
    await click("implement", NOT_FINISHED);
    expect(steps()).toEqual(AT_START);
  });

  test("after /clear, a Skill of no Step doesn't reopen it either, and what comes next is about the next Step", async () => {
    const { clears, types, says, steps } = await finished();
    await clears("s1", "s2");
    await types("some-other-skill", "s2");
    expect(steps()).toEqual(AFTER_IMPLEMENT);
    await says(reportOf("pr"), "s2");
    expect(steps()).toEqual({ implement: "done", pr: "done", retro: "in progress" });
  });

  test("the next Step counts as skipped when it is jumped over before it started, also after /clear or by the Agent", async () => {
    const jumped = { implement: "done", pr: "skipped", retro: "in progress" };
    const cleared = await finished();
    await cleared.clears("s1", "s2");
    await cleared.types("retro", "s2");
    expect(cleared.steps()).toEqual(jumped);
    const byAgent = await finished();
    await byAgent.agentStarts("retro");
    expect(byAgent.steps()).toEqual(jumped);
  });

  test("an Answer to a question that came with the report is kept with that Step", async () => {
    for (const [run, step] of [[undefined, "implement"], [AT_LAST, "retro"]] as const) {
      const { says, shown, view, files } = await openRun(run && { run });
      await says(`Shall I also fix the title?\n\n${reportOf(step)}`);
      await view.receive({ type: "sendAnswers", roundId: shown().round!.id, answers: ["Yes"] });
      expect(parse(files[pathOf("run")]).answers).toMatchObject([{ step, answer: "Yes" }]);
    }
  });

  test("after /clear, /skill-relay done ends the next Step", async () => {
    const { clears, command, steps } = await finished();
    await clears("s1", "s2");
    await command("done", "s2");
    expect(steps()).toEqual({ implement: "done", pr: "done", retro: "in progress" });
  });

  test("a Skill of no Step doesn't make a Run at a branch forget what the Agent has started", async () => {
    const { click, agentStarts, types, steps } = await openRun({ run: BUG_FIX });
    await click("diagnose", "Mark Done");
    await agentStarts("tdd");
    await types("some-other-skill");
    await click("diagnose", "Code is too hard to test");
    expect(steps()).toEqual({ diagnose: "done", "improve-architecture": "done", tdd: "in progress" });
  });

  test("stays finished after VS Code was reloaded", async () => {
    const { reload, writes, says, steps } = await finished();
    await reload();
    await writes();
    expect(steps()).toEqual(AFTER_IMPLEMENT);
    // The session is still the Run's.
    await says(reportOf("pr"));
    expect(steps()).toEqual({ implement: "done", pr: "done", retro: "in progress" });
  });

  test("isn't reopened when a teammate has taken the Run further", async () => {
    const { core, files, writes, steps, buttonsOf } = await finished();
    const further = { implement: "done", pr: "done", retro: "in progress" };
    files[pathOf("run")] = JSON.stringify({ workflow: "build-ticket", startedAt: "2026-12-01T10:00:00Z", steps: further });
    await core.loadRuns();
    expect(buttonsOf("implement")).toEqual([]);
    await writes();
    expect(steps()).toEqual(further);
  });
});

describe("Typing /skill-relay after the Agent has finished a Step", () => {
  test.each(["", "list", "help", "1"])("%j doesn't reopen it", async (args) => {
    const { says, command, steps, buttonsOf } = await openRun();
    await says(reportOf("implement"));
    await command(args);
    await says("The Run's progress");
    expect(steps()).toEqual(AFTER_IMPLEMENT);
    expect(buttonsOf("implement")).toEqual([NOT_FINISHED]);
  });

  test("done confirms it and leaves the next Step alone, which a second one ends", async () => {
    const { says, command, writes, steps, answer, buttonsOf } = await openRun();
    await says(reportOf("implement"));
    await command("done");
    expect(steps()).toEqual(AFTER_IMPLEMENT);
    expect(answer()).toContain("✅ Write the code: Done");
    expect(buttonsOf("implement")).toEqual([]);
    await writes();
    expect(steps()).toEqual(AFTER_IMPLEMENT);
    await command("done");
    expect(steps()).toEqual({ implement: "done", pr: "done", retro: "in progress" });
  });

  test("skip skips the next Step", async () => {
    const { says, command, writes, steps, answer } = await openRun();
    await says(reportOf("implement"));
    await command("skip");
    expect(answer()).toContain("⏭️ Write the pull request: Skipped");
    await writes();
    expect(steps()).toEqual({ implement: "done", pr: "skipped", retro: "in progress" });
  });

  test("start starts the next Step", async () => {
    const { says, command, types, writes, started, steps } = await openRun();
    await says(reportOf("implement"));
    await command("start");
    await says("Skill Relay starts it.");
    expect(started).toMatchObject([{ name: "pr", session: "s1" }]);
    await types("pr");
    await writes();
    expect(steps()).toEqual(AFTER_IMPLEMENT);
  });

  test("done confirms the last Step of a Run that has ended", async () => {
    const { says, command, writes, steps, answer } = await openRun({ run: AT_LAST });
    await says(reportOf("retro", { end: true, reason: "That was all." }));
    await command("done");
    expect(answer()).toContain("✅ Learn from the session: Done");
    await writes();
    expect(steps()).toEqual(ALL_DONE);
  });
});

describe("The Agent finishes the last Step", () => {
  const ended = async (given: Parameters<typeof openRun>[0] = {}) => {
    const run = await openRun({ run: AT_LAST, ...given });
    await run.says(reportOf("retro", { end: true, reason: "That was all." }));
    expect(run.steps()).toEqual(ALL_DONE);
    return run;
  };
  const OTHER = { workflow: "build-ticket", steps: AT_START };

  test("the Run ends, and the user is told so as usual", async () => {
    const { finished, shown, core } = await ended();
    expect(finished).toEqual(["run"]);
    expect(shown().hint).toBe("This Workflow Run is finished");
    expect(core.listRuns()[0].state).toBe("finished");
  });

  test("a message in its session puts the Step back in progress, and the Run goes on there", async () => {
    const { writes, says, steps, finished, buttonsOf } = await ended();
    expect(buttonsOf("retro")).toEqual([NOT_FINISHED]);
    await writes();
    expect(steps()).toEqual(AT_LAST.steps);
    await says(reportOf("retro", { end: true, reason: "Now it was." }));
    expect(steps()).toEqual(ALL_DONE);
    expect(finished).toEqual(["run", "run"]);
  });

  test("what comes in right after that message reaches the reopened Run", async () => {
    const { send, shown } = await ended();
    await send({ type: "userMessage", session: "s1" }, { type: "agentMessage", text: "Which database?", endsTurn: true, session: "s1" });
    expect(shown().round?.cards[0].question).toBe("Which database?");
  });

  test("a Run that the user ended stays ended", async () => {
    const { click, writes, steps } = await openRun({ run: AT_LAST });
    await click("retro", "Mark Done");
    await writes();
    expect(steps()).toEqual(ALL_DONE);
  });

  test("it stays ended once another Run uses the session, also by its button", async () => {
    const { open, types, writes, steps, buttonsOf } = await ended({ other: OTHER });
    await open("other");
    await types("implement");
    await types("pr");
    expect(steps("other")).toEqual(AFTER_IMPLEMENT);
    await writes();
    expect(steps()).toEqual(ALL_DONE);
    await open("run");
    expect(buttonsOf("retro")).toEqual([]);
  });

  test("it stays ended after /clear, also when nobody was told of that", async () => {
    const { clears, writes, types, freeSessions, buttonsOf, steps } = await ended();
    await writes("s2");
    await clears("s1", "s2");
    await writes("s2");
    // Such as a setup, which may go there now.
    expect(await freeSessions("s2")).toEqual(["s2"]);
    await types("setup-matt-pocock-skills", "s2");
    expect(steps()).toEqual(ALL_DONE);
    expect(buttonsOf("retro")).toEqual([NOT_FINISHED]);
  });

  test("a session cleared after the end can become another Run's, which keeps this one ended", async () => {
    const { open, clears, types, steps, buttonsOf } = await ended({ other: OTHER });
    await open("other");
    await clears("s1", "s2");
    await types("implement", "s2");
    await types("pr", "s2");
    expect(steps("other")).toEqual(AFTER_IMPLEMENT);
    await open("run");
    expect(buttonsOf("retro")).toEqual([]);
  });

  test("another Step's Skill is for other work and leaves it ended, for good", async () => {
    const { types, writes, steps, finished } = await ended();
    await types("implement");
    await writes();
    expect(steps()).toEqual(ALL_DONE);
    expect(finished).toEqual(["run"]);
  });

  test("any other Skill is a message like any other", async () => {
    for (const skill of ["retro", "some-other-skill"]) {
      const { types, steps } = await ended();
      await types(skill);
      expect(steps()).toEqual(AT_LAST.steps);
    }
  });

  test("nothing that is for no Run goes to its session, since that would reopen it", async () => {
    const { freeSessions, command } = await ended();
    expect(await freeSessions("s1", "s2")).toEqual(["s2"]);
    await command("done");
    expect(await freeSessions("s1", "s2")).toEqual(["s1", "s2"]);
  });

  test("it keeps its session when it is reopened while another Run is being started", async () => {
    for (const call of ["startNew", "continueSession"] as const) {
      const run = await ended({ other: OTHER });
      await run.open("other");
      if (call === "continueSession") await run.types("implement", "s2");
      const label = call === "startNew" ? "Start in a new terminal" : "Start in Fake Agent";
      let done!: (result: StartResult) => void;
      run.agent[call] = () => new Promise((resolve) => (done = resolve));
      const starting = run.click("implement", label);
      await new Promise((resolve) => setTimeout(resolve));
      expect(run.started).toHaveLength(1);
      await run.writes();
      expect(run.steps()).toEqual(AT_LAST.steps);
      done({ session: call === "startNew" ? "new" : "s2" });
      await starting;
      await run.says(reportOf("retro"));
      expect([run.steps(), run.steps("other")]).toEqual([ALL_DONE, AT_START]);
    }
  });
});

describe("Telling the Agent to report", () => {
  test("a Run's Steps come with the instruction for its Workflow, in a new session and in its own", async () => {
    const fresh = await openRun({ linked: false });
    await fresh.click("implement", "Start in a new terminal");
    const own = await openRun();
    await own.click("implement", "Start in Fake Agent");
    expect([fresh.started[0].session, own.started[0].session]).toEqual([undefined, "s1"]);
    for (const { started } of [fresh, own]) {
      expect(started[0].work.instructions).toContain('the Workflow "Build a ticket"');
      expect(started[0].work.instructions).toContain("`pr` runs the Skill `pr`");
    }
  });
});
