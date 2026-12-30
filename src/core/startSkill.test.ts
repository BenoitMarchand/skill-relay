import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { fakeAdapter } from "./fakeAdapter";
import { createCore, type AgentEvent, type ContinueResult, type InstalledSkill, type RepoFiles, type StartResult, type ViewState } from "./index";

const defaultSkillPack = readFileSync("skill-packs/default.yaml", "utf8");
const l10nBundle: Record<string, string> = JSON.parse(readFileSync("l10n/bundle.l10n.json", "utf8"));
const START = "Start in Fake Agent";
/** Without a session of its own, the Run gets a new one. */
const NEW = "Start in a new terminal";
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
  const anew: InstalledSkill[] = [];
  /** What the terminal of each start in the Run's own or a new session is called. */
  const names: string[] = [];
  /** What the Agent was told about the work, at each start or launch. */
  const told: (string | undefined)[] = [];
  const agent = {
    startSkill: async (): Promise<StartResult> => ({ session: "s1" }),
    launch: async (): Promise<StartResult> => ({ session: "s1" }),
    continueSession: async (): Promise<ContinueResult> => ({ session: "s1" }),
    startNew: async (): Promise<StartResult> => ({ session: "s2" }),
  };
  let emit!: (event: AgentEvent) => void;
  const core = createCore({
    adapter: fakeAdapter({
      listSkills: async () => installed,
      followSession: (listener) => ((emit = listener), () => {}),
      startSkill: (skill, session) => (started.push({ skill, session }), agent.startSkill()),
      launch: (skill) => (launched.push(skill), agent.launch()),
      continueSession: (session, skill, { name, about }) => (started.push({ skill, session }), names.push(name), told.push(about), agent.continueSession()),
      startNew: (skill, { name, about }) => (anew.push(skill), names.push(name), told.push(about), agent.startNew()),
    }),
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
    anew,
    names,
    told,
    shown,
    action,
    emit: (event: AgentEvent) => emit(event),
    click: (label: string) => view.receive(action(label)!.message),
    /** Clicks the button next to the notice. */
    act: () => view.receive(shown().noticeAction!.message),
    steps: () => Object.fromEntries(shown().graph.nodes.flatMap(({ id, progress }) => (progress ? [[id, progress.state]] : []))),
  };
}

describe("When a Run's own session can't simply go on", () => {
  const ANEW = "Start in a new session";
  /** The Run has the session `s1`. */
  const openWithSession = async (result: ContinueResult) => {
    const run = await openRun();
    run.emit({ type: "skillStarted", skill: fromPlugin("grill-with-docs"), startedBy: "user", session: "s1" });
    run.agent.continueSession = async () => result;
    return run;
  };

  test.each([
    ["elsewhere", "This Workflow Run's session is open where Skill Relay can't type. The command that starts grill-with-docs is on the clipboard: paste it there. Or start in a new session, which doesn't know what was said in this one"],
    ["lost", "The conversation of this Workflow Run can't be resumed. You can start grill-with-docs in a new session, which doesn't know what was said before"],
    ["unconfirmed", "Fake Agent has not started yet. Look at its new terminal: it may be waiting for your reply, or may not be installed. If it then starts without grill-with-docs, paste the command: it is on the clipboard"],
    ["clipboard", "The command that starts grill-with-docs is on the clipboard: paste it into Fake Agent"],
  ] as const)("the user is told and can start the Step in a new one (%s)", async (result, notice) => {
    const { click, shown, started, anew, act, agent } = await openWithSession(result);
    await click(START);
    expect(shown().notice).toBe(notice);
    expect(shown().noticeAction?.label).toBe(ANEW);
    await act();
    expect(anew).toEqual([fromPlugin("grill-with-docs")]);
    expect([shown().notice, shown().noticeAction]).toEqual([undefined, undefined]);
    // The new one is the Run's from then on.
    agent.continueSession = async () => ({ session: "s2" });
    await click(START);
    expect(started.map(({ session }) => session)).toEqual(["s1", "s2"]);
  });

  test("the notice about a session open elsewhere stays until the user writes there", async () => {
    const { click, shown, emit } = await openWithSession("elsewhere");
    await click(START);
    emit({ type: "userMessage", session: "other" });
    expect(shown().notice).toBeDefined();
    emit({ type: "userMessage", session: "s1" });
    expect([shown().notice, shown().noticeAction]).toEqual([undefined, undefined]);
  });

  test("the notice about a session that goes on under a new id stays until the user writes there", async () => {
    const { click, shown, emit } = await openWithSession("elsewhere");
    await click(START);
    emit({ type: "sessionReplaced", from: "s1", session: "s2" });
    expect(shown().notice).toBeDefined();
    emit({ type: "userMessage", session: "s2" });
    expect(shown().notice).toBeUndefined();
  });

  test("the notice about one still being resumed stays until the user writes there", async () => {
    const { click, shown, emit } = await openWithSession("unconfirmed");
    await click(START);
    emit({ type: "userMessage", session: "other" });
    expect(shown().notice).toBeDefined();
    emit({ type: "userMessage", session: "s1" });
    expect(shown().notice).toBeUndefined();
  });

  test("the offer is only for the Step it was made for", async () => {
    const { click, shown } = await openWithSession("elsewhere");
    await click(START);
    await click("Mark Done");
    expect(shown().noticeAction).toBeUndefined();
  });

  test("a new session that shows up late is the Run's all the same", async () => {
    const { click, act, agent, emit, started } = await openWithSession("elsewhere");
    agent.startNew = async () => "unconfirmed";
    await click(START);
    await act();
    emit({ type: "skillStarted", skill: fromPlugin("grill-with-docs"), startedBy: "user", session: "s3" });
    await new Promise((resolve) => setTimeout(resolve));
    await click(START);
    expect(started.map(({ session }) => session)).toEqual(["s1", "s3"]);
  });

  test("the Run keeps the one it has when no new one was started", async () => {
    const { click, act, agent, started } = await openWithSession("elsewhere");
    agent.startNew = async () => "clipboard";
    await click(START);
    await act();
    await click(START);
    expect(started.map(({ session }) => session)).toEqual(["s1", "s1"]);
  });

  test("one that goes on under a new id while a Step is started there stays the Run's under that id", async () => {
    const { click, agent, emit, started } = await openWithSession({ session: "s1" });
    agent.continueSession = async () => {
      emit({ type: "sessionReplaced", from: "s1", session: "s2" });
      return { session: "s1" };
    };
    await click(START);
    agent.continueSession = async () => ({ session: "s2" });
    await click(START);
    expect(started.map(({ session }) => session)).toEqual(["s1", "s2"]);
  });

  test("a new session that doesn't show up is told, even when the earlier one goes on under a new id meanwhile", async () => {
    const { click, act, action, agent, emit, shown } = await openWithSession("elsewhere");
    agent.startNew = async () => {
      emit({ type: "sessionReplaced", from: "s1", session: "s2" });
      return "unconfirmed";
    };
    await click(START);
    await act();
    expect(shown().notice).toContain("has not started yet");
    // The Run has none any more, so that it takes the new one once that shows up.
    expect(action(NEW)).toBeDefined();
  });

  test("the usual button goes on with it, even when the Agent isn't running", async () => {
    const { click, action, emit, started, anew } = await openWithSession({ session: "s1" });
    emit({ type: "running", running: false });
    expect(action(NEW)).toBeUndefined();
    await click(START);
    expect([started.map(({ session }) => session), anew]).toEqual([["s1"], []]);
  });
});

describe("Starting the current Step's Skill", () => {
  test("a Run without a session gets a new one, whatever other sessions there are, and goes on there", async () => {
    const { click, action, started, launched, anew, emit, shown } = await openRun();
    emit({ type: "running", running: true });
    emit({ type: "openSessions", sessions: ["s1"] });
    emit({ type: "agentMessage", text: "Hi.", endsTurn: true, session: "s1" });
    expect(action(START)).toBeUndefined();
    await click(NEW);
    expect([anew, started, launched]).toEqual([[fromPlugin("grill-with-docs")], [], []]);
    expect(shown().notice).toBeUndefined();
    expect(action(NEW)).toBeUndefined();
    await click(START);
    expect(started).toEqual([{ skill: fromPlugin("grill-with-docs"), session: "s2" }]);
    expect(anew).toHaveLength(1);
  });

  test("the same goes for one whose first Step was skipped, and when the Agent isn't running", async () => {
    const { click, anew, emit } = await openRun({ steps: { grill: "skipped", prototype: "in progress" } });
    emit({ type: "running", running: false });
    await click(NEW);
    expect(anew).toEqual([fromPlugin("prototype")]);
  });

  test("a copy the user installed directly will do, but not another plugin's Skill of the same name", async () => {
    const other = { name: "grill-with-docs", namespace: "someone-else" };
    const { click, anew } = await openRun({ installed: [other, { name: "grill-with-docs" }] });
    await click(NEW);
    expect(anew).toEqual([{ name: "grill-with-docs" }]);
  });

  test("only a Step in progress offers it, and choosing a path starts nothing", async () => {
    const { click, action, anew, shown } = await openRun();
    await click("Mark Done");
    expect(action(NEW)).toBeUndefined();
    await click("Needs a prototype");
    expect(anew).toEqual([]);
    expect(shown().graph.nodes.filter(({ actions }) => actions).map(({ id }) => id)).toEqual(["prototype"]);
    await click(NEW);
    expect(anew).toEqual([fromPlugin("prototype")]);
  });

  test("the Run stays on the Step once the Agent reports the Skill", async () => {
    const { click, emit, steps, core } = await openRun();
    await click(NEW);
    emit({ type: "skillStarted", skill: fromPlugin("grill-with-docs"), startedBy: "user", session: "s2" });
    await core.loadRuns();
    expect(steps()).toEqual({ grill: "in progress" });
  });

  test("a notice tells when the command is on the clipboard, until the user writes to the Agent", async () => {
    const { click, agent, shown, emit } = await openRun();
    agent.startNew = async () => "clipboard";
    await click(NEW);
    emit({ type: "running", running: true });
    expect(shown().notice).toBe("The command that starts grill-with-docs is on the clipboard: paste it into Fake Agent");
    emit({ type: "userMessage", session: "new" });
    expect(shown().notice).toBeUndefined();
  });

  const NOT_YET = "Fake Agent has not started yet. Look at its new terminal: it may be waiting for your reply, or may not be installed. ";

  test.each([true, false])("a notice points to the new terminal and the clipboard when the session doesn't show up in time (others run: %s)", async (running) => {
    const { click, agent, shown, emit } = await openRun();
    emit({ type: "running", running });
    agent.startNew = async () => "unconfirmed";
    await click(NEW);
    // Claude Code was given the command already, so that pasting it at once would start the Skill twice.
    expect(shown().notice).toBe(`${NOT_YET}If it then starts without grill-with-docs, paste the command: it is on the clipboard`);
    // Any session may do either.
    emit(running ? { type: "userMessage", session: "other" } : { type: "running", running: true });
    expect(shown().notice).toBeDefined();
    emit({ type: "skillStarted", skill: fromPlugin("grill-with-docs"), startedBy: "user", session: "new" });
    await new Promise((resolve) => setTimeout(resolve));
    expect(shown().notice).toBeUndefined();
  });

  test("a Skill that isn't installed is reported, not started", async () => {
    const { click, anew, shown } = await openRun({ installed: [] });
    await click(NEW);
    expect(anew).toEqual([]);
    expect(shown().notice).toBe("The Skill grill-with-docs is not installed in Fake Agent");
  });

  test("a failure is reported, and it can be tried again", async () => {
    const { click, agent, shown } = await openRun();
    agent.startNew = () => Promise.reject(new Error("no clipboard"));
    await click(NEW);
    expect(shown().notice).toBe("grill-with-docs could not be started: no clipboard");
    agent.startNew = async () => ({ session: "s2" });
    await click(NEW);
    expect(shown().notice).toBeUndefined();
  });

  test("a double click starts it once, without a notice", async () => {
    const { click, anew, shown } = await openRun();
    await Promise.all([click(NEW), click(NEW)]);
    expect(shown().notice).toBeUndefined();
    expect(anew).toHaveLength(1);
  });
});

describe("Naming the Run's terminal", () => {
  const STARTED = new Date("2026-12-22T14:30:05Z").toLocaleString(undefined, { dateStyle: "short", timeStyle: "medium" });
  test.each([
    ["its Ticket", { ticket: "#52", description: "Add a field" }, "New feature #52"],
    ["the number of a Ticket given by its web address", { ticket: "https://github.com/a/b/issues/52?x=1#top" }, "New feature #52"],
    ["the end of another web address", { ticket: "https://tracker.example/browse/ABC-7/" }, "New feature ABC-7"],
    ["the site, when the address has nothing else", { ticket: "https://tracker.example" }, "New feature tracker.example"],
    ["the first line of its description", { description: "\n Add\ta \u001b[31mfield\nto the form" }, "New feature: Add a [31mfield"],
    ["the start of a long one, and when it was started, since others may start alike", { description: "x".repeat(60) }, `New feature: ${"x".repeat(39)}… (${STARTED})`],
    ["the number in a web address's query", { ticket: "https://bugs.example/show_bug.cgi?x=1&id=52" }, "New feature #52"],
    ["the Ticket selected on a board", { ticket: "https://tracker.example/boards/12?selectedIssue=ABC-7" }, "New feature ABC-7"],
    ["the end of a web address that goes on after its #", { ticket: "https://tracker.example/#/issue/52" }, "New feature #52"],
    ["the end of its path, not the place on the page", { ticket: "https://github.com/a/b/issues/52#issuecomment-7" }, "New feature #52"],
    ["when it was started, without either", {}, `New feature: ${STARTED}`],
  ])("it shows the Workflow with %s, also when the session is resumed", async (_, about, name) => {
    const { click, names } = await openRun({ about });
    await click(NEW);
    await click(START);
    expect(names).toEqual([name, name]);
  });
});

describe("Telling the Agent what the Run is about", () => {
  const about = { ticket: "#52", description: "The form has no text field.\n\nAdd one." };

  test.each([
    ["its Ticket", { ticket: "#52" }, "#52"],
    ["its description", { description: about.description }, about.description],
    ["both", about, `#52\n\n${about.description}`],
    ["nothing, when the Run says nothing", {}, undefined],
  ])("the first Step's Skill gets %s, in a new session and in the Run's own", async (_, given, expected) => {
    const { click, told } = await openRun({ about: given });
    await click(NEW);
    await click(START);
    expect(told).toEqual([expected, expected]);
  });

  test("later Steps don't get it, since their Skills may take it for something else", async () => {
    const { click, told } = await openRun({ about, steps: { grill: "done", prototype: "in progress" } });
    await click(NEW);
    expect(told).toEqual([undefined]);
  });

  test("a new session that doesn't show up in time says that it is on the clipboard", async () => {
    const { click, agent, emit, shown } = await openRun({ about });
    emit({ type: "running", running: false });
    // It may get going just too late.
    agent.startNew = async () => (emit({ type: "running", running: true }), "unconfirmed");
    await click(NEW);
    expect(shown().notice).toContain("The command that starts grill-with-docs is on the clipboard: paste it once Fake Agent runs");
  });
});

describe("Starting Skills from two places at once", () => {
  test.each([true, false])("the Agent isn't launched twice (running elsewhere: %s)", async (running) => {
    const setup = "setup-matt-pocock-skills";
    const { core, click, emit, started, launched, anew } = await openRun({ installed: ["grill-with-docs", setup].map(fromPlugin) });
    await core.refreshSetup();
    emit({ type: "running", running });
    await Promise.all([click(NEW), core.runSetup("default")]);
    expect([...started, ...launched, ...anew]).toHaveLength(1);
    // It is only held back meanwhile.
    await core.runSetup("default");
    expect([...started, ...launched, ...anew]).toHaveLength(2);
  });
});
