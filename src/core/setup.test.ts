import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { createCore, type AgentEvent, type InstalledSkill, type StartResult } from "./index";

const defaultSkillPack = readFileSync("skill-packs/default.yaml", "utf8");
const l10nBundle: Record<string, string> = JSON.parse(readFileSync("l10n/bundle.l10n.json", "utf8"));
const SETUP = "setup-matt-pocock-skills";
const fromPlugin = (name: string): InstalledSkill => ({ name, namespace: "mattpocock-skills" });
const allSkills = [
  ...["code-review", "diagnosing-bugs", "grill-with-docs", "implement", "improve-codebase-architecture"],
  ...["pr", "prototype", "retro", "tdd", "to-spec", "to-tickets", SETUP],
].map(fromPlugin);
const setUp = {
  "docs/agents/issue-tracker.md": "GitHub",
  "docs/agents/domain.md": "Docs",
  "AGENTS.md": "# Project\r\n\r\n## Agent skills\r\n",
};

async function open({
  files = {},
  installed = allSkills,
  manifest = defaultSkillPack,
  folder = true,
}: { files?: Record<string, string>; installed?: InstalledSkill[]; manifest?: string; folder?: boolean } = {}) {
  const started: { skill: InstalledSkill; session?: string }[] = [];
  const launched: InstalledSkill[] = [];
  const agent = {
    installed,
    listSkills: async (): Promise<InstalledSkill[]> => agent.installed,
    startSkill: async (): Promise<StartResult> => ({ session: "s1" }),
    launch: async (): Promise<StartResult> => ({ session: "s1" }),
  };
  const repo = {
    list: async () => [],
    read: async (path: string): Promise<string | undefined> => files[path],
    write: async () => {},
    delete: async () => {},
  };
  let emit!: (event: AgentEvent) => void;
  const core = createCore({
    adapter: {
      name: "Fake Agent",
      findVersion: async () => undefined,
      listSkills: () => agent.listSkills(),
      followSession: (listener) => ((emit = listener), () => {}),
      sendAnswers: async () => "session",
      startSkill: (skill, session) => (started.push({ skill, session }), agent.startSkill()),
      launch: (skill) => (launched.push(skill), agent.launch()),
      continueSession: async (session) => ({ session }),
      startNew: async () => ({ session: "new" }),
      ask: async () => "session",
      install: async () => {},
      commandOf: ({ name }) => `/${name}`,
    },
    translate: (message, ...args) => {
      expect(l10nBundle).toHaveProperty([message]);
      return message.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)]));
    },
    defaultSkillPack: manifest,
    allowLoops: false,
    repo: folder ? repo : undefined,
    keepRunsOutOfGit: false,
  });
  core.followAgent((error) => {
    throw error;
  });
  await core.refreshSetup();
  return {
    core,
    repo,
    files,
    agent,
    started,
    launched,
    emit: (event: AgentEvent) => emit(event),
    passed: () => Object.fromEntries(core.setupStatus()[0].items.map(({ label, passed }) => [label, passed])),
  };
}

describe("Setup status", () => {
  test("each check of the Skill Pack is shown as passed or failed", async () => {
    const { core, passed } = await open({ files: { "docs/agents/domain.md": "" } });
    expect(passed()).toEqual({
      "Issue Tracker chosen": false,
      "Domain docs located": true,
      "Agent instructions mention the Skills": false,
      "Skills installed in Fake Agent": true,
    });
    expect(core.setupStatus()[0].items.map(({ detail }) => detail)).toEqual([
      "docs/agents/issue-tracker.md is missing",
      undefined,
      'No "## Agent skills" heading in CLAUDE.md or AGENTS.md',
      undefined,
    ]);
    expect(core.setupStatus()[0].run).toEqual({ label: "Run Project Setup in Fake Agent" });
  });

  test("a repo that is set up passes them all, and needs no button", async () => {
    const { core, passed } = await open({ files: setUp });
    expect(Object.values(passed())).toEqual([true, true, true, true]);
    expect(core.setupStatus()[0].run).toBeUndefined();
  });

  test.each(["We need ## Agent skills", "### Agent skills", "## Agent skills later"])("%j is not the heading", async (text) => {
    const { passed } = await open({ files: { ...setUp, "AGENTS.md": text } });
    expect(passed()).toMatchObject({ "Agent instructions mention the Skills": false });
  });

  test("the checks follow the Skill Pack's manifest", async () => {
    const manifest = defaultSkillPack.replace("fileExists: docs/agents/domain.md", "fileExists: other.md");
    const { core, passed } = await open({ files: { "other.md": "" }, manifest });
    expect(passed()).toMatchObject({ "Domain docs located": true });
    expect(core.setupFiles()).toEqual(["docs/agents/issue-tracker.md", "other.md", "CLAUDE.md", "AGENTS.md"]);
  });

  test("a refresh takes up changed files and tells about it", async () => {
    const { core, files, passed } = await open();
    let changes = 0;
    const stop = core.onSetupChange(() => changes++);
    Object.assign(files, setUp);
    await core.refreshSetup();
    expect(Object.values(passed())).toEqual([true, true, true, true]);
    expect(changes).toBe(1);
    stop();
    await core.refreshSetup();
    expect(changes).toBe(1);
  });

  test("a slow refresh doesn't overwrite a later one", async () => {
    const { core, repo, files, passed } = await open();
    const read = repo.read;
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    repo.read = async () => (await held, undefined);
    const slow = core.refreshSetup();
    repo.read = read;
    Object.assign(files, setUp);
    await core.refreshSetup();
    release();
    await slow;
    expect(passed()).toMatchObject({ "Issue Tracker chosen": true });
  });

  test("a file that can't be read fails its check, with the reason", async () => {
    const { core, repo } = await open();
    repo.read = () => Promise.reject(new Error("no access"));
    await core.refreshSetup();
    expect(core.setupStatus()[0].items[0]).toMatchObject({ passed: false, detail: "Can't be read: no access" });
  });

  test("missing Skills are named, with where to get them", async () => {
    const { core } = await open({ files: setUp, installed: allSkills.slice(2) });
    expect(core.setupStatus()[0].items.at(-1)).toEqual({
      id: "skills",
      label: "Skills installed in Fake Agent",
      passed: false,
      detail: "Missing: code-review, diagnosing-bugs",
      installUrl: "https://github.com/mattpocock/skills#installation-30-second-setup",
    });
  });

  test("the repo is still checked when the installed Skills can't be read", async () => {
    const { core, agent } = await open({ files: setUp });
    agent.listSkills = () => Promise.reject(new Error("broken settings"));
    await core.refreshSetup();
    expect(core.setupStatus()[0].items.map(({ passed }) => passed)).toEqual([true, true, true, false]);
    expect(core.setupStatus()[0].items[3].detail).toBe("Can't be read: broken settings");
  });

  test("without a folder only the Skills are checked", async () => {
    const { core, passed } = await open({ folder: false });
    expect(passed()).toEqual({ "Skills installed in Fake Agent": true });
    expect(core.setupStatus()[0].run).toBeUndefined();
  });
});

describe("Running the Project Setup", () => {
  test("it starts the pack's setup Skill in the session last heard from", async () => {
    const { core, emit, started } = await open();
    emit({ type: "userMessage", session: "s1" });
    expect(await core.runSetup("default")).toBeUndefined();
    expect(started).toEqual([{ skill: fromPlugin(SETUP), session: "s1" }]);
  });

  test("it launches the Agent when it isn't running", async () => {
    const { core, emit, started, launched } = await open();
    emit({ type: "running", running: false });
    expect(await core.runSetup("default")).toBeUndefined();
    expect([launched, started]).toEqual([[fromPlugin(SETUP)], []]);
  });

  test("it tells what the user has to do when the Agent couldn't be reached", async () => {
    const { core, agent } = await open();
    agent.startSkill = async () => "clipboard";
    expect(await core.runSetup("default")).toBe(`The command that starts ${SETUP} is on the clipboard: paste it into Fake Agent`);
    agent.installed = [];
    expect(await core.runSetup("default")).toBe(`The Skill ${SETUP} is not installed in Fake Agent`);
  });

  test("a double click runs it once", async () => {
    const { core, started } = await open();
    await Promise.all([core.runSetup("default"), core.runSetup("default")]);
    expect(started).toHaveLength(1);
  });

  test("a pack without a setup Skill offers no button", async () => {
    const { core, started } = await open({ manifest: defaultSkillPack.replace(/^setupSkill:.*$/m, "") });
    expect(core.setupStatus()[0].run).toBeUndefined();
    await core.runSetup("default");
    expect(started).toEqual([]);
  });
});
