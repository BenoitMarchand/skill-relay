import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { parse } from "yaml";
import { fakeAdapter } from "./fakeAdapter";
import { createCore, type AgentEvent, type InstalledSkill, type RepoFiles, type StartResult, type ViewState } from "./index";

const defaultSkillPack = readFileSync("skill-packs/default.yaml", "utf8");
const START = "Start in Fake Agent";
const skill = (name: string): InstalledSkill => ({ name, namespace: "mattpocock-skills" });
const pathOf = (id: string) => `.skill-relay/runs/${id}.yaml`;

/** What a second Run that follows the same Workflow as `ticket` looks like. */
const ANOTHER_TICKET = { workflow: "build-ticket", steps: { implement: "in progress" } };

/** Opens VS Code on a repo with two Runs: `ticket` is number 1 and `bug` number 2. The user opens `ticket`. */
async function openTwoRuns(second: object = { workflow: "bug-fix", steps: { diagnose: "in progress" } }, saved: Record<string, string> = {}, early: AgentEvent[] = []) {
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
  const starts: { name: string; session?: string; avoid?: string[] }[] = [];
  const sent: { text: string; session: string }[] = [];
  const agent = { startSkill: async (session?: string): Promise<StartResult> => ({ session: session ?? "new" }) };
  /** What was started in a Run's own session. */
  const continued: { name: string; session: string }[] = [];
  let emit!: (event: AgentEvent) => void;
  const core = createCore({
    adapter: fakeAdapter({
      listSkills: async () => ["implement", "pr", "retro", "diagnosing-bugs", "code-review"].map(skill),
      followSession: (listener) => ((emit = listener), () => {}),
      sendAnswers: async (text, session) => (sent.push({ text, session }), "session"),
      startSkill: async ({ name }, session, _about, avoid) => (starts.push({ name, session, avoid }), agent.startSkill(session)),
      launch: async () => ({ session: "new" }),
      continueSession: async (session, { name }) => (continued.push({ name, session }), agent.startSkill(session)),
    }),
    translate: (message, ...args) => message.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)])),
    defaultSkillPack,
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
  return {
    core,
    files,
    errors,
    agent,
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
    writes: (session: string) => send({ type: "userMessage", session }),
    asks: (session: string, text: string) => send({ type: "agentMessage", text, endsTurn: true, session }),
    submit: (...answers: string[]) => view.receive({ type: "sendAnswers", roundId: shown().round!.id, answers }),
    question: () => shown().round?.cards[0].question,
    click: (label: string) => view.receive(shown().graph.nodes.flatMap(({ actions }) => actions ?? []).find((a) => a.label === label)!.message),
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
    const { click, open, starts, continued, writes } = await openLinkedRuns();
    await writes("s1");
    await click(START);
    await open("ticket");
    await click(START);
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

  test("a Step may start there, unless it has come to belong to another Run", async () => {
    const { agent, writes, click, starts, open, types } = await openTwoRuns();
    // Links nothing.
    agent.startSkill = async () => "clipboard";
    await writes("s1");
    await click(START);
    await open("bug");
    await types("s1", "diagnosing-bugs");
    await open("ticket");
    await click(START);
    expect(starts).toEqual([
      { name: "implement", session: "s1", avoid: [] },
      { name: "implement", session: undefined, avoid: ["s1"] },
    ]);
  });

  test("is left alone when the active Run can't be opened", async () => {
    const { core, files, types, errors } = await openTwoRuns();
    files[pathOf("ticket")] = JSON.stringify({ workflow: "gone", startedAt: "2026-12-01T10:00:00Z", steps: { implement: "in progress" } });
    await core.loadRuns();
    await types("s1", "implement");
    expect(errors).toEqual([]);
  });

  test("a finished Run's session is free again", async () => {
    const { agent, types, finish, open, steps, click, starts } = await openTwoRuns();
    // Links nothing.
    agent.startSkill = async () => "clipboard";
    await types("s1", "implement");
    await finish("ticket", "implement", "pr", "retro");
    await open("bug");
    await click(START);
    expect(starts).toMatchObject([{ avoid: [] }]);
    await types("s1", "diagnosing-bugs");
    await types("s1", "code-review");
    expect(steps("bug")).not.toEqual({ diagnose: "in progress" });
  });
});

describe("A session in which Skill Relay starts a Step", () => {
  const build = { implement: "in progress" };

  test("belongs to that Run at once, even if the user opens another one before the Skill shows up", async () => {
    const { agent, click, open, types, asks, question } = await openTwoRuns();
    agent.startSkill = async () => ({ session: "s1" });
    await click(START);
    await open("bug");
    await types("s1", "implement");
    await asks("s1", "Which database?");
    expect(question()).toBeUndefined();
    await open("ticket");
    expect(question()).toBe("Which database?");
  });

  test("replaces the Run's earlier one, such as one whose terminal was closed", async () => {
    const { agent, types, asks, question, click, steps } = await openTwoRuns();
    await types("s1", "implement");
    await asks("s1", "Which database?");
    agent.startSkill = async () => ({ session: "s2" });
    await click(START);
    expect(question()).toBeUndefined();
    await types("s2", "pr");
    await types("s1", "retro");
    expect(steps("ticket")).toEqual({ implement: "done", pr: "in progress" });
  });

  test("isn't used for another Run started before the Skill shows up, even with the same Skill", async () => {
    const { agent, click, open, types, starts, steps } = await openTwoRuns(ANOTHER_TICKET);
    agent.startSkill = async () => ({ session: "s1" });
    await click(START);
    await open("bug");
    agent.startSkill = async () => ({ session: "s2" });
    await click(START);
    expect(starts[1].avoid).toEqual(["s1"]);
    await types("s1", "implement");
    await types("s1", "pr");
    expect(steps("ticket")).toEqual({ implement: "done", pr: "in progress" });
    expect(steps("bug")).toEqual(build);
  });

  test.each(["clipboard", "unconfirmed"] as const)("is nobody's when the command may never have got there (%s)", async (result) => {
    const { agent, click, open, types, steps } = await openTwoRuns(ANOTHER_TICKET);
    agent.startSkill = async () => result;
    await click(START);
    await open("bug");
    await types("s2", "implement");
    await types("s2", "pr");
    expect(steps("ticket")).toEqual(build);
    expect(steps("bug")).toEqual({ implement: "done", pr: "in progress" });
  });

  test("a Skill that never shows up there doesn't let another session take its place", async () => {
    const { agent, click, open, types, finish, steps } = await openTwoRuns(ANOTHER_TICKET);
    agent.startSkill = async () => ({ session: "s1" });
    await click(START);
    await finish("ticket", "implement");
    await open("bug");
    await types("s2", "implement");
    await types("s1", "retro");
    expect(steps("ticket")).toEqual({ implement: "done", pr: "done", retro: "in progress" });
    expect(steps("bug")).toEqual(build);
  });

  test("a start that failed leaves the Run with the one it has", async () => {
    const { types, click, agent, steps } = await openTwoRuns();
    await types("s1", "implement");
    await types("s1", "pr");
    agent.startSkill = () => Promise.reject(new Error("no clipboard"));
    await click(START);
    await types("s2", "retro");
    expect(steps("ticket")).toEqual({ implement: "done", pr: "in progress" });
  });
});

describe("After VS Code was closed", () => {
  const LINKS = ".skill-relay/local/sessions.json";
  /** Opens VS Code again on what the files say now. */
  const reopen = (files: Record<string, string>, early?: AgentEvent[]) => openTwoRuns(undefined, files, early);

  test("each Run still has its own session", async () => {
    const { files } = await openLinkedRuns();
    const { agentStarts, steps, click, continued } = await reopen(files);
    await agentStarts("s1", "pr");
    expect(steps("ticket")).toEqual({ implement: "done", pr: "in progress" });
    expect(steps("bug")).toEqual({ diagnose: "in progress" });
    await click(START);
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
    const { types, steps, files, click, starts } = await reopen({ [LINKS]: text });
    await click(START);
    expect(starts).toMatchObject([{ name: "implement", session: undefined }]);
    await types("new", "pr");
    expect(steps("ticket")).toEqual({ implement: "done", pr: "in progress" });
    expect(JSON.parse(files[LINKS])).toEqual({ ticket: "new" });
  });

  test("a teammate, who has no link, starts the next Step in a session of their own", async () => {
    const { files } = await openLinkedRuns();
    const { click, starts, continued } = await reopen(Object.fromEntries(Object.entries(files).filter(([path]) => !path.includes("/local/"))));
    await click(START);
    expect([starts, continued]).toMatchObject([[{ name: "implement", session: undefined }], []]);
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
