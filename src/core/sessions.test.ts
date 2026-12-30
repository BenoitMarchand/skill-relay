import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { parse } from "yaml";
import { fakeAdapter } from "./fakeAdapter";
import { createCore, type AgentEvent, type InstalledSkill, type IsFree, type RepoFiles, type StartResult, type ViewState } from "./index";

const defaultSkillPack = readFileSync("skill-packs/default.yaml", "utf8");
const skill = (name: string): InstalledSkill => ({ name, namespace: "mattpocock-skills" });
const SETUP = "setup-matt-pocock-skills";
const pathOf = (id: string) => `.skill-relay/runs/${id}.yaml`;

/** What a second Run that follows the same Workflow as `ticket` looks like. */
const ANOTHER_TICKET = { workflow: "build-ticket", steps: { implement: "in progress" } };

/** Opens VS Code on a repo with two Runs: `ticket` is number 1 and `bug` number 2. The user opens `ticket`. */
async function openTwoRuns(second: object = { workflow: "bug-fix", steps: { diagnose: "in progress" } }, saved: Record<string, string> = {}, early: AgentEvent[] = [], manifest = defaultSkillPack) {
  const files: Record<string, string> = {
    [pathOf("ticket")]: JSON.stringify({ workflow: "build-ticket", startedAt: "2026-12-01T10:00:00Z", steps: { implement: "in progress" } }),
    [pathOf("bug")]: JSON.stringify({ startedAt: "2026-12-02T10:00:00Z", ...second }),
    ...saved,
  };
  const repo: RepoFiles = {
    list: async (folder) => Object.keys(files).flatMap((path) => (path.startsWith(`${folder}/`) ? [path.slice(folder.length + 1)] : [])),
    read: async (file) => files[file],
    write: async (file, text) => void (files[file] = text),
    delete: async (file) => void delete files[file],
  };
  /** What was started in a new session. */
  const starts: string[] = [];
  const sent: { text: string; session: string }[] = [];
  const agent = { start: async (session?: string): Promise<StartResult> => ({ session: session ?? "new" }) };
  /** By session: the Run whose terminal it runs in. */
  const openedFor: Record<string, string> = {};
  /** What was started in a Run's own session. */
  const continued: { name: string; session: string }[] = [];
  /** Where the Adapter was told that a recommendation or a setup may go. */
  let isFree: IsFree | undefined;
  /** The terminals that Skill Relay opened: the session that runs in each, and whether it was closed. */
  const terminals: { runId?: string; session?: string; closed?: true }[] = [];
  let emit!: (event: AgentEvent) => void;
  const core = createCore({
    adapter: fakeAdapter({
      listSkills: async () => ["implement", "pr", "retro", "diagnosing-bugs", "code-review", SETUP].map(skill),
      followSession: (listener) => ((emit = listener), () => {}),
      sendAnswers: async (text, session) => (sent.push({ text, session }), "session"),
      startNew: async ({ name }) => (starts.push(name), agent.start()),
      continueSession: async (session, { name }) => (continued.push({ name, session }), agent.start(session)),
      openedFor: async (session) => openedFor[session],
      findTerminal: async (runId, session, isAnotherRuns) => {
        const open = terminals.filter(({ closed }) => !closed);
        const found =
          open.find((terminal) => terminal.session !== undefined && terminal.session === session) ??
          open.find((terminal) => terminal.runId === runId && (terminal.session === undefined || (session === undefined && !isAnotherRuns(terminal.session))));
        return found && { close: () => void (found.closed = true) };
      },
      startSkill: async (_, free) => ((isFree = free), { session: "s3" }),
      ask: async (_, __, free) => ((isFree = free), "session"),
    }),
    translate: (message, ...args) => message.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)])),
    defaultSkillPack: manifest,
    allowLoops: false,
    repo,
    keepRunsOutOfGit: false,
  });
  const errors: unknown[] = [];
  core.followAgent((error) => errors.push(error));
  for (const event of early) emit(event);
  await core.loadRuns();
  let state: ViewState | undefined;
  const view = core.attachView({ post: (message) => (state = message.state) });
  const open = (runId: string) => view.receive({ type: "selectRun", runId });
  const shown = () => {
    if (state?.kind !== "workflows") throw new Error(`Expected a graph, got ${JSON.stringify(state)}`);
    return state;
  };
  /** Lets what the event set off be saved. */
  const send = async (event: AgentEvent) => {
    emit(event);
    await new Promise((resolve) => setTimeout(resolve));
  };
  await open("ticket");
  await core.refreshSetup();
  return {
    core,
    files,
    errors,
    agent,
    openedFor,
    terminals,
    emit: (event: AgentEvent) => emit(event),
    starts,
    continued,
    sent,
    open,
    shown,
    /** The user types the Skill's command there. */
    types: async (session: string, name: string) => {
      emit({ type: "userMessage", session });
      await send({ type: "skillStarted", skill: skill(name), startedBy: "user", session });
    },
    agentStarts: (session: string, name: string) => send({ type: "skillStarted", skill: skill(name), startedBy: "agent", session }),
    switches: (session: string, args: string) =>
      send({ type: "skillStarted", skill: { name: "skill-relay" }, startedBy: "user", session, args }),
    /** These are all that are open now. */
    sessionsOpen: (...open: string[]) => send({ type: "openSessions", sessions: open }),
    /** The user clears the conversation, which goes on empty in the same terminal: the only one still open. */
    clears: async (from: string, session: string) => {
      await send({ type: "openSessions", sessions: [session] });
      await send({ type: "sessionReplaced", from, session });
    },
    writes: (session: string) => send({ type: "userMessage", session }),
    asks: (session: string, text: string) => send({ type: "agentMessage", text, endsTurn: true, session }),
    submit: (...answers: string[]) => view.receive({ type: "sendAnswers", roundId: shown().round!.id, answers }),
    /** Something that is for no Run. Yields which sessions it may use. */
    forNoRun: {
      "a recommendation": async () => (await view.receive({ type: "requestWorkflow", text: "Fix it" }), isFree!),
      "a setup": async () => (await core.runSetup("default"), isFree!),
    },
    /** Shows the Workflows instead of a Run. */
    leaveRun: () => view.receive({ type: "selectWorkflow", workflowId: "bug-fix" }),
    question: () => shown().round?.cards[0].question,
    /** Starts another Run, which is shown from then on. */
    startRun: () => view.receive({ type: "startRun", workflowId: "build-ticket", ticket: "67" }),
    /** Clicks the first button of the current Step, which starts its Skill. */
    startStep: () => view.receive(shown().graph.nodes.flatMap(({ actions }) => actions ?? [])[0].message),
    finish: async (id: string, ...steps: string[]) => {
      for (const stepId of steps) await view.receive({ type: "finishStep", runId: id, stepId, state: "done" });
    },
    steps: (id: string) => parse(files[pathOf(id)]).steps as Record<string, string>,
  };
}

/** Both Runs have their own session: `s1` for `ticket`, `s2` for `bug`, which is the one shown and active. */
async function openLinkedRuns() {
  const runs = await openTwoRuns();
  await runs.types("s1", "implement");
  await runs.open("bug");
  await runs.types("s2", "diagnosing-bugs");
  return runs;
}

describe("Two Workflow Runs, each with its own session", () => {
  test("a Skill moves only its session's Run, whichever Run the user looks at", async () => {
    const { types, agentStarts, steps, open } = await openLinkedRuns();
    await types("s1", "pr");
    expect(steps("ticket")).toEqual({ implement: "done", pr: "in progress" });
    expect(steps("bug")).toEqual({ diagnose: "in progress" });
    await open("ticket");
    await agentStarts("s2", "code-review");
    await agentStarts("s1", "retro");
    expect(steps("ticket")).toEqual({ implement: "done", pr: "done", retro: "in progress" });
    expect(steps("bug").pr).toBeUndefined();
  });

  test("a question shows only in its session's Run, and the Answer goes back there", async () => {
    const { asks, open, question, submit, sent } = await openLinkedRuns();
    await asks("s1", "Which database?");
    expect(question()).toBeUndefined();
    await asks("s2", "Which browser?");
    expect(question()).toBe("Which browser?");
    await open("ticket");
    expect(question()).toBe("Which database?");
    await submit("SQLite");
    await open("bug");
    expect(question()).toBe("Which browser?");
    await submit("Safari");
    expect(sent).toEqual([{ text: "SQLite", session: "s1" }, { text: "Safari", session: "s2" }]);
  });

  test("a Step starts in its own Run's session, and never in the other's", async () => {
    const { startStep, open, starts, continued, writes } = await openLinkedRuns();
    await writes("s1");
    await startStep();
    await open("ticket");
    await startStep();
    expect(continued).toEqual([
      { name: "diagnosing-bugs", session: "s2" },
      { name: "implement", session: "s1" },
    ]);
    expect(starts).toEqual([]);
  });
});

describe("A session that belongs to no Workflow Run", () => {
  test("joins the active Run once the user starts one of its Skills there", async () => {
    const { types, asks, steps, question, open } = await openTwoRuns();
    await types("s1", "pr");
    expect(steps("ticket")).toEqual({ implement: "done", pr: "in progress" });
    await open("bug");
    await asks("s1", "Which database?");
    expect(question()).toBeUndefined();
    await open("ticket");
    expect(question()).toBe("Which database?");
  });

  test("doesn't join by a Skill of another Workflow, nor by one the Agent starts, nor by a question", async () => {
    const { types, agentStarts, asks, steps, question } = await openTwoRuns();
    await types("s1", "diagnosing-bugs");
    await agentStarts("s1", "pr");
    await asks("s1", "Which database?");
    expect(steps("ticket")).toEqual({ implement: "in progress" });
    expect(question()).toBeUndefined();
    // So the Run is still free for the one where its work is done.
    await types("s2", "pr");
    expect(steps("ticket")).toEqual({ implement: "done", pr: "in progress" });
  });

  test("becomes the Run's once the one it had has ended, such as with its terminal", async () => {
    const { types, sessionsOpen, steps } = await openTwoRuns();
    await sessionsOpen("s1");
    await types("s1", "implement");
    await sessionsOpen("s2");
    await types("s2", "pr");
    expect(steps("ticket")).toEqual({ implement: "done", pr: "in progress" });
  });

  test("doesn't move a Run that has another one", async () => {
    const { types, asks, steps, question } = await openTwoRuns();
    await types("s1", "implement");
    await types("s2", "pr");
    await asks("s2", "Which database?");
    expect(steps("ticket")).toEqual({ implement: "in progress" });
    expect(question()).toBeUndefined();
  });

  test("isn't where a Step starts, even when it is the only one open", async () => {
    const { sessionsOpen, writes, asks, startStep, starts, question } = await openTwoRuns();
    await sessionsOpen("s1");
    await writes("s1");
    await startStep();
    expect(starts).toEqual(["implement"]);
    await asks("s1", "Which database?");
    expect(question()).toBeUndefined();
    await asks("new", "Which browser?");
    expect(question()).toBe("Which browser?");
  });

  test("is left alone when the active Run can't be opened", async () => {
    const { core, files, types, errors } = await openTwoRuns();
    files[pathOf("ticket")] = JSON.stringify({ workflow: "gone", startedAt: "2026-12-01T10:00:00Z", steps: { implement: "in progress" } });
    await core.loadRuns();
    await types("s1", "implement");
    expect(errors).toEqual([]);
  });

  test("a finished Run's session is free again", async () => {
    const { types, finish, open, steps } = await openTwoRuns();
    await types("s1", "implement");
    await finish("ticket", "implement", "pr", "retro");
    await open("bug");
    await types("s1", "diagnosing-bugs");
    await types("s1", "code-review");
    expect(steps("bug")).not.toEqual({ diagnose: "in progress" });
  });
});

describe("A session in which Skill Relay starts a Step", () => {
  const build = { implement: "in progress" };

  test("belongs to that Run at once, even if the user opens another one before the Skill shows up", async () => {
    const { agent, startStep, open, types, asks, question } = await openTwoRuns();
    agent.start = async () => ({ session: "s1" });
    await startStep();
    await open("bug");
    await types("s1", "implement");
    await asks("s1", "Which database?");
    expect(question()).toBeUndefined();
    await open("ticket");
    expect(question()).toBe("Which database?");
  });

  test("replaces the Run's earlier one, such as one whose terminal was closed", async () => {
    const { agent, types, asks, question, startStep, steps } = await openTwoRuns();
    await types("s1", "implement");
    await asks("s1", "Which database?");
    agent.start = async () => ({ session: "s2" });
    await startStep();
    expect(question()).toBeUndefined();
    await types("s2", "pr");
    await types("s1", "retro");
    expect(steps("ticket")).toEqual({ implement: "done", pr: "in progress" });
  });

  test("isn't used for another Run started before the Skill shows up, even with the same Skill", async () => {
    const { agent, startStep, open, types, starts, steps } = await openTwoRuns(ANOTHER_TICKET);
    agent.start = async () => ({ session: "s1" });
    await startStep();
    await open("bug");
    agent.start = async () => ({ session: "s2" });
    await startStep();
    expect(starts).toEqual(["implement", "implement"]);
    await types("s1", "implement");
    await types("s1", "pr");
    expect(steps("ticket")).toEqual({ implement: "done", pr: "in progress" });
    expect(steps("bug")).toEqual(build);
  });

  test.each(["clipboard", "unconfirmed"] as const)("is nobody's when the command may never have got there (%s)", async (result) => {
    const { agent, startStep, open, types, steps } = await openTwoRuns(ANOTHER_TICKET);
    agent.start = async () => result;
    await startStep();
    await open("bug");
    await types("s2", "implement");
    await types("s2", "pr");
    expect(steps("ticket")).toEqual(build);
    expect(steps("bug")).toEqual({ implement: "done", pr: "in progress" });
  });

  test("a Skill that never shows up there doesn't let another session take its place", async () => {
    const { agent, startStep, open, types, finish, steps } = await openTwoRuns(ANOTHER_TICKET);
    agent.start = async () => ({ session: "s1" });
    await startStep();
    await finish("ticket", "implement");
    await open("bug");
    await types("s2", "implement");
    await types("s1", "retro");
    expect(steps("ticket")).toEqual({ implement: "done", pr: "done", retro: "in progress" });
    expect(steps("bug")).toEqual(build);
  });

  test("a start that failed leaves the Run with the one it has", async () => {
    const { types, startStep, agent, steps } = await openTwoRuns();
    await types("s1", "implement");
    await types("s1", "pr");
    agent.start = () => Promise.reject(new Error("no clipboard"));
    await startStep();
    await types("s2", "retro");
    expect(steps("ticket")).toEqual({ implement: "done", pr: "in progress" });
  });
});

describe("A new session that shows up late", () => {
  const build = { implement: "in progress" };
  /** `ticket` is started in a new terminal, whose session will be `late`. The user then opens `bug`, which has the same Skills. */
  const startLate = async () => {
    const runs = await openTwoRuns(ANOTHER_TICKET);
    let settle!: (result: StartResult) => void;
    runs.agent.start = () => new Promise((resolve) => (settle = resolve));
    runs.openedFor.late = "ticket";
    const starting = runs.startStep();
    await new Promise((resolve) => setTimeout(resolve));
    return { ...runs, settles: (result: StartResult) => (settle(result), starting) };
  };

  test.each(["before", "after"])("is its own Run's, even when another one is active (%s the start has timed out)", async (when) => {
    const { settles, open, types, steps } = await startLate();
    await open("bug");
    if (when === "after") await settles("unconfirmed");
    await types("late", "implement");
    if (when === "before") await settles("unconfirmed");
    await types("late", "pr");
    expect(steps("ticket")).toEqual({ implement: "done", pr: "in progress" });
    expect(steps("bug")).toEqual(build);
    // The active Run is still free for another one.
    await types("s2", "pr");
    expect(steps("bug")).toEqual({ implement: "done", pr: "in progress" });
  });

  test("keeps what the Agent says right after the Skill has started", async () => {
    const { settles, open, emit, question } = await startLate();
    await settles("unconfirmed");
    await open("bug");
    emit({ type: "skillStarted", skill: skill("implement"), startedBy: "user", session: "late" });
    emit({ type: "agentMessage", text: "Which database?", endsTurn: true, session: "late" });
    await new Promise((resolve) => setTimeout(resolve));
    expect(question()).toBeUndefined();
    await open("ticket");
    expect(question()).toBe("Which database?");
  });

  test("doesn't take the place of the user's own, where they started the Skill meanwhile", async () => {
    const { settles, open, types, steps, shown } = await startLate();
    await types("s1", "implement");
    await settles("unconfirmed");
    expect(shown().notice).toBeUndefined();
    await open("bug");
    await types("late", "implement");
    await types("late", "retro");
    await types("s1", "pr");
    expect(steps("ticket")).toEqual({ implement: "done", pr: "in progress" });
    expect(steps("bug")).toEqual(build);
  });

  test("keeps its notice until it has started the Skill, whatever the user writes elsewhere", async () => {
    const { settles, writes, types, shown } = await startLate();
    await settles("unconfirmed");
    await writes("s2");
    await writes("late");
    expect(shown().notice).toContain("has not started yet");
    await types("late", "implement");
    expect(shown().notice).toBeUndefined();
  });

  test("has no notice any more once its Step is done", async () => {
    const { settles, finish, shown } = await startLate();
    await settles("unconfirmed");
    expect(shown().notice).toContain("has not started yet");
    await finish("ticket", "implement");
    expect(shown().notice).toBeUndefined();
  });

  test("keeps another Run from starting, which is told until it can", async () => {
    const { settles, open, startStep, starts, shown } = await startLate();
    await open("bug");
    await startStep();
    expect(starts).toEqual(["implement"]);
    expect(shown().notice).toBe("Fake Agent is still being started for something else. Start implement once that is done");
    await settles({ session: "late" });
    expect(shown().notice).toBeUndefined();
  });
});

describe("A session that goes on under a new id", () => {
  test("keeps its Run: a Skill started there moves it, and its next Step starts there", async () => {
    const { clears, agentStarts, steps, open, startStep, starts, continued } = await openLinkedRuns();
    await clears("s1", "s3");
    await agentStarts("s3", "pr");
    expect(steps("ticket")).toEqual({ implement: "done", pr: "in progress" });
    expect(steps("bug")).toEqual({ diagnose: "in progress" });
    await open("ticket");
    await startStep();
    expect([continued, starts]).toEqual([[{ name: "pr", session: "s3" }], []]);
  });

  test("keeps its Run a second time too", async () => {
    const { clears, agentStarts, steps } = await openLinkedRuns();
    await clears("s1", "s3");
    await clears("s3", "s4");
    await agentStarts("s4", "pr");
    expect(steps("ticket")).toEqual({ implement: "done", pr: "in progress" });
  });

  test("gets no Run when it had none", async () => {
    const { clears, agentStarts, steps, startStep, starts, files } = await openTwoRuns();
    await clears("s1", "s3");
    await agentStarts("s3", "pr");
    expect(steps("ticket")).toEqual({ implement: "in progress" });
    expect(files[".skill-relay/local/sessions.json"]).toBeUndefined();
    await startStep();
    expect(starts).toEqual(["implement"]);
  });

  test("gets no Run when its own has another one by now", async () => {
    const { switches, clears, agentStarts, steps } = await openLinkedRuns();
    await switches("s3", "1");
    await clears("s1", "s4");
    await agentStarts("s4", "pr");
    expect(steps("ticket")).toEqual({ implement: "in progress" });
  });

  test("changes no other Run by a command once its own has finished, until another one takes it", async () => {
    const { types, finish, open, clears, switches, steps } = await openTwoRuns();
    await types("s1", "implement");
    await finish("ticket", "implement", "pr", "retro");
    await open("bug");
    await clears("s1", "s3");
    await switches("s3", "done");
    expect(steps("bug")).toEqual({ diagnose: "in progress" });
    await types("s3", "diagnosing-bugs");
    await switches("s3", "done");
    expect(steps("bug").diagnose).toBe("done");
  });

  test("no longer waits for the Answers to what was asked before", async () => {
    const { clears, asks, question } = await openLinkedRuns();
    await asks("s2", "Which browser?");
    expect(question()).toBe("Which browser?");
    await clears("s2", "s3");
    expect(question()).toBeUndefined();
    await asks("s3", "Which version?");
    expect(question()).toBe("Which version?");
  });
});

describe("Starting a Workflow Run while another one is under way", () => {
  /** `bug` has the session `s2`. */
  const openLinkedBug = async () => {
    const runs = await openTwoRuns({ workflow: "bug-fix", ticket: "#52", steps: { diagnose: "in progress" } });
    await runs.open("bug");
    await runs.types("s2", "diagnosing-bugs");
    return runs;
  };

  test("warns that they share files when the other one's session is open, and starts all the same", async () => {
    const { sessionsOpen, startRun, startStep, starts, shown } = await openLinkedBug();
    await sessionsOpen("s2");
    await startRun();
    expect(shown().notice).toBe(
      "This Workflow Run shares its files and Git branch with others whose session is open: Bug fix #52. If they write code at the same time, they can overwrite each other's work",
    );
    await startStep();
    expect(starts).toEqual(["implement"]);
    expect(shown().notice).toBeUndefined();
  });

  test("names each of them when there are several", async () => {
    const { open, types, sessionsOpen, startRun, shown } = await openLinkedBug();
    await sessionsOpen("s1", "s2");
    await startRun();
    await types("s1", "implement");
    await open("ticket");
    await startRun();
    expect(shown().notice).toContain("session is open: Bug fix #52, Build a ticket #67. If");
  });

  test("keeps the warning while the user writes in the other session, until the first Step is done", async () => {
    const { sessionsOpen, startRun, writes, finish, shown } = await openLinkedBug();
    await sessionsOpen("s2");
    await startRun();
    await writes("s2");
    expect(shown().notice).toContain("Bug fix #52");
    await finish(shown().run!.id, "implement");
    expect(shown().notice).toBeUndefined();
  });

  type Runs = Awaited<ReturnType<typeof openLinkedBug>>;
  test.each<[string, (runs: Runs) => Promise<void>]>([
    ["is finished", async ({ core, types, finish }) => {
      await types("s2", "code-review");
      await types("s2", "retro");
      await finish("bug", "retro");
      expect(core.listRuns().find(({ id }) => id === "bug")?.state).toBe("finished");
    }],
    ["has a session that isn't open any more", ({ sessionsOpen }) => sessionsOpen("s1")],
    ["is deleted", ({ core }) => core.deleteRun("bug")],
  ])("doesn't warn once the other one %s", async (_, change) => {
    const runs = await openLinkedBug();
    await runs.sessionsOpen("s2");
    await runs.startRun();
    expect(runs.shown().notice).toContain("Bug fix #52");
    await change(runs);
    await runs.startRun();
    expect(runs.shown().run).toBeDefined();
    expect(runs.shown().notice).toBeUndefined();
  });

  test("doesn't warn when the other one has no session, even if one that belongs to no Run is open", async () => {
    const { sessionsOpen, startRun, open, types, shown } = await openTwoRuns();
    await sessionsOpen("s2");
    await startRun();
    expect(shown().run).toBeDefined();
    expect(shown().notice).toBeUndefined();
    // It was the missing link that made the difference.
    await open("bug");
    await types("s2", "diagnosing-bugs");
    await startRun();
    expect(shown().notice).toContain("session is open: Bug fix");
  });
});

describe("Closing a Run's terminal", () => {
  type Runs = Awaited<ReturnType<typeof openTwoRuns>>;
  const finishTicket = async ({ finish, core }: Runs) => {
    await finish("ticket", "implement", "review", "pr", "retro");
    expect(core.listRuns().find(({ id }) => id === "ticket")?.state).toBe("finished");
  };

  test.each<[string, (runs: Runs) => Promise<void>]>([
    ["under way", async () => {}],
    ["finished", finishTicket],
  ])("closes the one with its session, and no other, while the Run is %s", async (_, prepare) => {
    const runs = await openLinkedRuns();
    runs.terminals.push({ runId: "bug", session: "s2" }, { runId: "ticket", session: "s1" });
    await prepare(runs);
    expect(await runs.core.hasTerminal("ticket")).toBe(true);
    expect(runs.terminals.some(({ closed }) => closed)).toBe(false);
    expect(await runs.core.closeTerminal("ticket")).toBe(true);
    expect(runs.terminals.map(({ closed }) => !!closed)).toEqual([false, true]);
    expect(await runs.core.hasTerminal("ticket")).toBe(false);
    expect(await runs.core.closeTerminal("ticket")).toBe(false);
  });

  test("follows the session through /clear, also once the Run is finished", async () => {
    const runs = await openLinkedRuns();
    await finishTicket(runs);
    runs.terminals.push({ runId: "ticket", session: "cleared" });
    expect(await runs.core.hasTerminal("ticket")).toBe(false);
    await runs.clears("s1", "cleared");
    expect(await runs.core.hasTerminal("ticket")).toBe(true);
  });

  test("leaves it open when another Run has taken its session since the user was asked", async () => {
    const runs = await openLinkedRuns();
    runs.terminals.push({ runId: "ticket", session: "s1" });
    await finishTicket(runs);
    expect(await runs.core.hasTerminal("ticket")).toBe(true);
    // The only unfinished one left is `bug`.
    await runs.switches("s1", "1");
    expect(await runs.core.closeTerminal("ticket")).toBe(false);
    expect(runs.terminals[0].closed).toBeUndefined();
    expect(await runs.core.hasTerminal("bug")).toBe(true);
  });

  test("finds the one opened for a Run that never got a session, but no other's", async () => {
    const { core, terminals } = await openTwoRuns();
    terminals.push({ runId: "ticket", session: "late" });
    expect([await core.hasTerminal("ticket"), await core.hasTerminal("bug")]).toEqual([true, false]);
  });

  test("finishing or deleting a Run closes nothing by itself", async () => {
    const runs = await openLinkedRuns();
    runs.terminals.push({ runId: "ticket", session: "s1" });
    await finishTicket(runs);
    await runs.core.deleteRun("ticket");
    expect(runs.terminals).toEqual([{ runId: "ticket", session: "s1" }]);
  });
});

describe("After VS Code was closed", () => {
  const LINKS = ".skill-relay/local/sessions.json";
  /** Opens VS Code again on what the files say now. */
  const reopen = (files: Record<string, string>, early?: AgentEvent[]) => openTwoRuns(undefined, files, early);

  test("each Run still has its own session", async () => {
    const { files } = await openLinkedRuns();
    const { agentStarts, steps, startStep, continued } = await reopen(files);
    await agentStarts("s1", "pr");
    expect(steps("ticket")).toEqual({ implement: "done", pr: "in progress" });
    expect(steps("bug")).toEqual({ diagnose: "in progress" });
    await startStep();
    expect(continued).toEqual([{ name: "pr", session: "s1" }]);
  });

  test("what the Agent does before the Runs are read still counts", async () => {
    const { files } = await openLinkedRuns();
    const { steps, question } = await reopen(files, [
      { type: "skillStarted", skill: skill("pr"), startedBy: "agent", session: "s1" },
      { type: "agentMessage", text: "Which branch?", endsTurn: true, session: "s1" },
    ]);
    // Saved in the background.
    await new Promise((resolve) => setTimeout(resolve));
    expect(steps("ticket")).toEqual({ implement: "done", pr: "in progress" });
    expect(question()).toBe("Which branch?");
  });

  test("the link is only in the local folder, which Git ignores", async () => {
    const { files } = await openLinkedRuns();
    expect(Object.keys(files).filter((path) => /"s[12]"/.test(files[path]))).toEqual([LINKS]);
    expect(files[".skill-relay/local/.gitignore"]).toBe("*\n");
  });

  test.each(["{ broken", "[]", "null", '{ "ticket": 1 }'])("a link that can't be read counts as missing (%s)", async (text) => {
    const { types, steps, files, startStep, starts } = await reopen({ [LINKS]: text });
    await startStep();
    expect(starts).toEqual(["implement"]);
    await types("new", "pr");
    expect(steps("ticket")).toEqual({ implement: "done", pr: "in progress" });
    expect(JSON.parse(files[LINKS])).toEqual({ ticket: "new" });
  });

  test("a teammate, who has no link, starts the next Step in a session of their own", async () => {
    const { files } = await openLinkedRuns();
    const { startStep, starts, continued } = await reopen(Object.fromEntries(Object.entries(files).filter(([path]) => !path.includes("/local/"))));
    await startStep();
    expect([starts, continued]).toEqual([["implement"], []]);
  });

  test("a deleted Run leaves no link behind", async () => {
    const { core, files } = await openLinkedRuns();
    await core.deleteRun("ticket");
    await new Promise((resolve) => setTimeout(resolve));
    expect(JSON.parse(files[LINKS])).toEqual({ bug: "s2" });
  });
});

describe("Typing a Run's number", () => {
  test("gives it this session, and both lose what they had before", async () => {
    const { switches, types, steps, asks, question, open } = await openLinkedRuns();
    // `ticket` had s1, and s2 belonged to `bug`.
    await switches("s2", "1");
    await types("s2", "pr");
    expect(steps("ticket")).toEqual({ implement: "done", pr: "in progress" });
    expect(steps("bug")).toEqual({ diagnose: "in progress" });
    await asks("s1", "Which database?");
    expect(question()).toBeUndefined();
    // `bug` has none now, so it takes the next one where the user starts its Skill.
    await open("bug");
    await types("s1", "diagnosing-bugs");
    await asks("s1", "Which browser?");
    expect(question()).toBe("Which browser?");
  });

  test("takes away the questions of the Run's earlier session, so that those of the new one show", async () => {
    const { types, asks, switches, question } = await openTwoRuns();
    await types("s1", "implement");
    await asks("s1", "❓ **Q1** - **Database**: Which one?\n\n➡️ SQLite.");
    expect(question()).toBe("Which one?");
    await switches("s2", "1");
    expect(question()).toBeUndefined();
    await asks("s2", "The Run's progress");
    await asks("s2", "Which browser?");
    expect(question()).toBe("Which browser?");
  });
});

describe.each([
  ["a recommendation", "skill-relay-recommend"],
  ["a setup", SETUP],
] as const)("Where %s goes", (what, name) => {
  test("never to a Run's session, whichever Run is active, but to any other", async () => {
    const { forNoRun, open } = await openLinkedRuns();
    for (const active of ["bug", "ticket"]) {
      await open(active);
      const isFree = await forNoRun[what]();
      expect(["s1", "s2", "s3"].map((session) => isFree(session))).toEqual([false, false, true]);
    }
  });

  test("a session that becomes a Run's while it is looked for isn't free any more", async () => {
    const { forNoRun, types } = await openTwoRuns();
    const isFree = await forNoRun[what]();
    expect(isFree("s1")).toBe(true);
    await types("s1", "implement");
    expect(isFree("s1")).toBe(false);
  });

  test("not to a terminal opened for a Run that has yet to get its session, as long as there is work to do in it", async () => {
    const { forNoRun, finish } = await openTwoRuns();
    const isFree = await forNoRun[what]();
    expect([isFree("late", "ticket"), isFree("late", "deleted")]).toEqual([false, true]);
    await finish("ticket", "implement", "review", "pr", "retro");
    expect(isFree("late", "ticket")).toBe(true);
  });

  test("to a terminal opened for a Run that has got another session since", async () => {
    const { forNoRun, types } = await openTwoRuns();
    await types("s1", "implement");
    const isFree = await forNoRun[what]();
    expect([isFree("s1", "ticket"), isFree("late", "ticket")]).toEqual([false, true]);
  });

  test("a cleared session is its Run's as before, and the one that it replaced is nobody's", async () => {
    const { forNoRun, clears } = await openLinkedRuns();
    await clears("s1", "cleared");
    const isFree = await forNoRun[what]();
    expect([isFree("cleared"), isFree("s1")]).toEqual([false, true]);
  });

  test("the session it goes to doesn't become the Run's, not even that of an active one without any", async () => {
    const { forNoRun, writes, types, open, startStep, starts, continued } = await openTwoRuns();
    await forNoRun[what]();
    await writes("s3");
    await types("s3", name);
    await open("ticket");
    await startStep();
    expect([starts, continued]).toEqual([["implement"], []]);
  });
});

describe("Reading a recommendation while Runs go on", () => {
  const block = '```skill-relay-recommendation\n{ "workflow": "refactor", "reason": "It is the design." }\n```';

  test("what the user writes to a Run's session isn't taken for the request", async () => {
    const { forNoRun, writes, asks, leaveRun, shown } = await openLinkedRuns();
    await leaveRun();
    await forNoRun["a recommendation"]();
    await writes("s1");
    await asks("s1", "Done.");
    expect(shown().request?.recommendation).toBeUndefined();
    await writes("s3");
    await asks("s3", block);
    expect(shown().request?.recommendation).toMatchObject({
      options: [{ title: "Refactor", actions: [{ message: { type: "startRun", description: "Fix it" } }, {}] }],
    });
  });

  test("a session that only becomes a Run's after its first message isn't taken for the one with the request", async () => {
    const { forNoRun, types, writes, asks, open, leaveRun, shown, question } = await openTwoRuns();
    await leaveRun();
    await forNoRun["a recommendation"]();
    // The message comes before the Skill's start, which gives the Run its session.
    await types("s1", "implement");
    await writes("s3");
    await asks("s1", "Which one?");
    expect(shown().request?.recommendation).toBeUndefined();
    await asks("s3", block);
    expect(JSON.stringify(shown().request?.recommendation)).toContain("Fix it");
    await open("ticket");
    expect(question()).toBe("Which one?");
  });

  test("when the session taken for the one with the request becomes a Run's, the next one that was written to is", async () => {
    const { forNoRun, types, writes, asks, leaveRun, shown } = await openTwoRuns();
    await leaveRun();
    await forNoRun["a recommendation"]();
    await writes("s1");
    await writes("s3");
    await types("s1", "implement");
    await asks("s3", "What is broken?");
    expect(shown().request).toMatchObject({ recommendation: { raw: "What is broken?" } });
  });

  test("once the reply is there, no other session is taken for the one with the request", async () => {
    const { forNoRun, types, writes, asks, leaveRun, shown } = await openTwoRuns();
    await leaveRun();
    await forNoRun["a recommendation"]();
    await writes("s3");
    await writes("s1");
    await asks("s3", "What is broken?");
    await types("s3", "implement");
    await writes("s1");
    await asks("s1", "Done.");
    expect(shown().request).toMatchObject({ recommendation: { raw: "What is broken?" } });
  });

  test("a session that has become a Run's after its reply isn't waited for any more", async () => {
    const { forNoRun, types, writes, asks, leaveRun, shown } = await openTwoRuns();
    await leaveRun();
    await forNoRun["a recommendation"]();
    await writes("s3");
    await asks("s3", "What is broken?");
    await types("s3", "implement");
    expect(shown().request?.status).toBeUndefined();
    await asks("s3", "Done.");
    expect(shown().request).toMatchObject({ recommendation: { raw: "What is broken?" } });
    expect(shown().request?.status).toBeUndefined();
  });

  test("one is still shown when it comes from a Run's session, where the user may have pasted the request", async () => {
    const { forNoRun, writes, asks, leaveRun, shown } = await openLinkedRuns();
    await leaveRun();
    await forNoRun["a recommendation"]();
    await writes("s1");
    await asks("s1", block);
    expect(shown().request).toMatchObject({ recommendation: { options: [{ title: "Refactor" }] } });
    expect(shown().request?.status).toBeUndefined();
  });
});

describe("A setup Skill that is also a Step", () => {
  const manifest = defaultSkillPack.replace(/^setupSkill:.*$/m, "setupSkill: implement");

  test("it gives the active Run no session, except in the terminal opened for it", async () => {
    const { forNoRun, types, startStep, starts, continued } = await openTwoRuns(undefined, {}, [], manifest);
    await forNoRun["a setup"]();
    await types("s3", "implement");
    await startStep();
    expect([starts, continued]).toEqual([["implement"], []]);
    const other = await openTwoRuns(undefined, {}, [], manifest);
    other.openedFor.late = "ticket";
    await other.types("late", "implement");
    await other.startStep();
    expect(other.continued).toEqual([{ name: "implement", session: "late" }]);
  });
});
