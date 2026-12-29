import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { createCore, type AgentEvent, type InstalledSkill, type RepoFiles, type StartResult, type ViewState } from "./index";

const defaultSkillPack = readFileSync("skill-packs/default.yaml", "utf8");
const l10nBundle: Record<string, string> = JSON.parse(readFileSync("l10n/bundle.l10n.json", "utf8"));
const START = "Start in Fake Agent";
const LAUNCH = "Launch Fake Agent and start";
const fromPlugin = (name: string): InstalledSkill => ({ name, namespace: "mattpocock-skills" });

/** Opens VS Code on a repo with one Run, which the user opens. */
async function openRun({ about = {} as object, steps = { grill: "in progress" } as object, installed = ["grill-with-docs", "prototype"].map(fromPlugin) } = {}) {
  const files: Record<string, string> = {
    ".skill-relay/runs/run.yaml": JSON.stringify({ workflow: "new-feature", startedAt: "2026-12-22T14:30:05Z", ...about, steps }),
  };
  const repo: RepoFiles = {
    list: async () => ["run.yaml"],
    read: async (file) => files[file],
    write: async (file, text) => void (files[file] = text),
    delete: async (file) => void delete files[file],
  };
  const started: { skill: InstalledSkill; session?: string }[] = [];
  const launched: InstalledSkill[] = [];
  /** What the Agent was told about the work, at each start or launch. */
  const told: (string | undefined)[] = [];
  const agent = {
    startSkill: async (): Promise<StartResult> => ({ session: "s1" }),
    launch: async (): Promise<StartResult> => ({ session: "s1" }),
  };
  let emit!: (event: AgentEvent) => void;
  const core = createCore({
    adapter: {
      name: "Fake Agent",
      findVersion: async () => undefined,
      listSkills: async () => installed,
      followSession: (listener) => ((emit = listener), () => {}),
      sendAnswers: async () => "session",
      startSkill: (skill, session, about) => (started.push({ skill, session }), told.push(about), agent.startSkill()),
      launch: (skill, about) => (launched.push(skill), told.push(about), agent.launch()),
      ask: async () => "session",
      install: async () => {},
      commandOf: ({ name }) => `/${name}`,
    },
    translate: (message, ...args) => {
      expect(l10nBundle).toHaveProperty([message]);
      return message.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)]));
    },
    defaultSkillPack,
    allowLoops: false,
    repo,
    keepRunsOutOfGit: false,
  });
  await core.loadRuns();
  core.followAgent((error) => {
    throw error;
  });
  let state: ViewState | undefined;
  const view = core.attachView({ post: (message) => (state = message.state) });
  await view.receive({ type: "selectRun", runId: "run" });

  const shown = () => {
    if (state?.kind !== "workflows") throw new Error(`Expected a graph, got ${JSON.stringify(state)}`);
    return state;
  };
  const action = (label: string) => shown().graph.nodes.flatMap(({ actions }) => actions ?? []).find((a) => a.label === label);
  return {
    core,
    agent,
    started,
    launched,
    told,
    shown,
    action,
    emit: (event: AgentEvent) => emit(event),
    click: (label: string) => view.receive(action(label)!.message),
    steps: () => Object.fromEntries(shown().graph.nodes.flatMap(({ id, progress }) => (progress ? [[id, progress.state]] : []))),
  };
}

describe("Starting the current Step's Skill", () => {
  test("starts it as installed, in the session last heard from", async () => {
    const { click, started, emit, shown } = await openRun();
    emit({ type: "agentMessage", text: "Hi.", endsTurn: true, session: "s1" });
    emit({ type: "userMessage", session: "s2" });
    await click(START);
    expect(started).toEqual([{ skill: fromPlugin("grill-with-docs"), session: "s2" }]);
    expect(shown().notice).toBeUndefined();
  });

  test("a copy the user installed directly will do, but not another plugin's Skill of the same name", async () => {
    const other = { name: "grill-with-docs", namespace: "someone-else" };
    const { click, started } = await openRun({ installed: [other, { name: "grill-with-docs" }] });
    await click(START);
    expect(started).toEqual([{ skill: { name: "grill-with-docs" }, session: undefined }]);
  });

  test("only a Step in progress offers it, and choosing a path starts nothing", async () => {
    const { click, action, started, shown } = await openRun();
    await click("Mark Done");
    expect(action(START)).toBeUndefined();
    await click("Needs a prototype");
    expect(started).toEqual([]);
    expect(shown().graph.nodes.filter(({ actions }) => actions).map(({ id }) => id)).toEqual(["prototype"]);
    await click(START);
    expect(started).toMatchObject([{ skill: fromPlugin("prototype") }]);
  });

  test("the Run stays on the Step once the Agent reports the Skill", async () => {
    const { click, emit, steps, core } = await openRun();
    await click(START);
    emit({ type: "skillStarted", skill: fromPlugin("grill-with-docs"), startedBy: "user", session: "s1" });
    await core.loadRuns();
    expect(steps()).toEqual({ grill: "in progress" });
  });

  test("a notice tells when the command is on the clipboard, until the user writes to the Agent", async () => {
    const { click, agent, shown, emit } = await openRun();
    agent.startSkill = async () => "clipboard";
    await click(START);
    expect(shown().notice).toBe("The command that starts grill-with-docs is on the clipboard: paste it into Fake Agent");
    emit({ type: "userMessage", session: "new" });
    expect(shown().notice).toBeUndefined();
  });

  test("a notice points to the new terminal when the Agent only ran elsewhere and doesn't get going", async () => {
    const { click, agent, shown, emit } = await openRun();
    emit({ type: "running", running: true });
    agent.startSkill = async () => "unconfirmed";
    await click(START);
    expect(shown().notice).toBe(
      "Fake Agent has not started yet. Look at its new terminal: it may be waiting for your reply, or may not be installed",
    );
    emit({ type: "userMessage", session: "new" });
    expect(shown().notice).toBeUndefined();
  });

  test("a Skill that isn't installed is reported, not started", async () => {
    const { click, started, shown } = await openRun({ installed: [] });
    await click(START);
    expect(started).toEqual([]);
    expect(shown().notice).toBe("The Skill grill-with-docs is not installed in Fake Agent");
  });

  test("a failure is reported, and it can be tried again", async () => {
    const { click, agent, shown } = await openRun();
    agent.startSkill = () => Promise.reject(new Error("no clipboard"));
    await click(START);
    expect(shown().notice).toBe("grill-with-docs could not be started: no clipboard");
    agent.startSkill = async () => ({ session: "s1" });
    await click(START);
    expect(shown().notice).toBeUndefined();
  });

  test("a double click starts it once", async () => {
    const { click, started } = await openRun();
    await Promise.all([click(START), click(START)]);
    expect(started).toHaveLength(1);
  });
});

describe("Telling the Agent what the Run is about", () => {
  const about = { ticket: "#52", description: "The form has no text field.\n\nAdd one." };

  test.each([
    ["its Ticket", { ticket: "#52" }, "#52"],
    ["its description", { description: about.description }, about.description],
    ["both", about, `#52\n\n${about.description}`],
    ["nothing, when the Run says nothing", {}, undefined],
  ])("the first Step's Skill gets %s, whether the Agent runs or is launched", async (_, given, expected) => {
    const { click, emit, told } = await openRun({ about: given });
    await click(START);
    emit({ type: "running", running: false });
    await click(LAUNCH);
    expect(told).toEqual([expected, expected]);
  });

  test("later Steps don't get it, since their Skills may take it for something else", async () => {
    const { click, told } = await openRun({ about, steps: { grill: "done", prototype: "in progress" } });
    await click(START);
    expect(told).toEqual([undefined]);
  });

  test("a launch that doesn't get going says that it is on the clipboard", async () => {
    const { click, agent, emit, shown } = await openRun({ about });
    emit({ type: "running", running: false });
    // It may get going just too late.
    agent.launch = async () => (emit({ type: "running", running: true }), "unconfirmed");
    await click(LAUNCH);
    expect(shown().notice).toContain("The command that starts grill-with-docs is on the clipboard: paste it once Fake Agent runs");
  });
});

describe("Starting Skills from two places at once", () => {
  test.each([true, false])("the Agent isn't launched twice (running elsewhere: %s)", async (running) => {
    const setup = "setup-matt-pocock-skills";
    const { core, click, emit, started, launched } = await openRun({ installed: ["grill-with-docs", setup].map(fromPlugin) });
    await core.refreshSetup();
    emit({ type: "running", running });
    await Promise.all([click(running ? START : LAUNCH), core.runSetup("default")]);
    expect([...started, ...launched]).toHaveLength(1);
    // It is only held back meanwhile.
    await core.runSetup("default");
    expect([...started, ...launched]).toHaveLength(2);
  });
});

describe("Launching the Agent when it isn't running", () => {
  const openWithoutAgent = async (options?: Parameters<typeof openRun>[0]) => {
    const run = await openRun(options);
    run.emit({ type: "running", running: false });
    return run;
  };

  test("the Step in progress offers it only while the Agent isn't running", async () => {
    const { action, emit } = await openWithoutAgent();
    expect(action(LAUNCH)).toBeDefined();
    expect(action(START)).toBeUndefined();
    emit({ type: "running", running: true });
    expect(action(LAUNCH)).toBeUndefined();
    expect(action(START)).toBeDefined();
  });

  test("the Agent is launched with the Step's Skill as installed", async () => {
    const { click, launched, started, shown } = await openWithoutAgent();
    await click(LAUNCH);
    expect(launched).toEqual([fromPlugin("grill-with-docs")]);
    expect(started).toEqual([]);
    expect(shown().notice).toBeUndefined();
  });

  test("a Skill that isn't installed is reported, and nothing is launched", async () => {
    const { click, launched, shown } = await openWithoutAgent({ installed: [] });
    await click(LAUNCH);
    expect(launched).toEqual([]);
    expect(shown().notice).toBe("The Skill grill-with-docs is not installed in Fake Agent");
  });

  test("a notice points to the terminal when the Agent doesn't get going, until it does", async () => {
    const { click, agent, shown, emit } = await openWithoutAgent();
    agent.launch = async () => "unconfirmed";
    await click(LAUNCH);
    expect(shown().notice).toBe(
      "Fake Agent has not started yet. Look at its new terminal: it may be waiting for your reply, or may not be installed",
    );
    emit({ type: "running", running: true });
    expect(shown().notice).toBeUndefined();
  });

  test("the Agent getting going leaves other notices alone", async () => {
    const { click, agent, shown, emit } = await openWithoutAgent();
    agent.launch = async () => "clipboard";
    await click(LAUNCH);
    emit({ type: "running", running: true });
    expect(shown().notice).toBe("The command that starts grill-with-docs is on the clipboard: paste it into Fake Agent");
  });

  test("clicking again while it is being launched does nothing", async () => {
    const { click, agent, launched } = await openWithoutAgent();
    let finish!: () => void;
    agent.launch = () => new Promise((resolve) => (finish = () => resolve({ session: "s1" })));
    const first = click(LAUNCH);
    await click(LAUNCH);
    finish();
    await first;
    expect(launched).toHaveLength(1);
  });
});
