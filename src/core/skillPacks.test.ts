import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { parse } from "yaml";
import { createCore, type AgentEvent, type InstalledSkill, type RepoFiles, type ViewState } from "./index";

const l10nBundle: Record<string, string> = JSON.parse(readFileSync("l10n/bundle.l10n.json", "utf8"));

const defaultSkillPack = `
namespace: plugin
skills: [tdd, review]
workflows:
  - id: feature
    title: Feature
    steps:
      - { id: tdd, skill: tdd, next: review }
      - { id: review, skill: review }
questionRound:
  question: '^Q(?<number>\\d+): (?<title>.+?):'
  recommendation: '^=>'
`;

/** Its Workflow has the same id as the default one. Its Skills are the team's own, but for one of a plugin. */
const teamPack = `
title: Team process
skills: [plan, "plugin:tdd", ship]
workflows:
  - id: feature
    title: Team feature
    steps:
      - { id: plan, skill: plan, next: build }
      - { id: build, skill: "plugin:tdd", next: ship }
      - { id: ship, skill: ship }
`;
const withChecks = `${teamPack}
setupChecks: [{ id: board, title: Board chosen, fileExists: board.md }]
setupSkill: plan
`;
const broken = teamPack.replace("next: ship", "next: shop");
const NO_SUCH_STEP = '"workflows[0].steps[1].next": there is no Step "shop" in this Workflow';

const PACKS = ".skill-relay/packs";
const inRepo = (name: string) => `${PACKS}/${name}`;

function memoryFiles(files: Record<string, string>): RepoFiles {
  return {
    list: async (folder) =>
      Object.keys(files)
        .filter((path) => path.startsWith(`${folder}/`))
        .map((path) => path.slice(folder.length + 1)),
    read: async (path) => files[path],
    write: async (path, text) => void (files[path] = text),
    delete: async (path) => void delete files[path],
  };
}

async function open({
  repo = {},
  home = {},
  installed = [],
  defaults = defaultSkillPack,
}: { repo?: Record<string, string>; home?: Record<string, string>; installed?: InstalledSkill[]; defaults?: string } = {}) {
  const repoFiles = memoryFiles(repo);
  const homeFiles = memoryFiles(home);
  const started: InstalledSkill[] = [];
  const asked: string[] = [];
  let emit!: (event: AgentEvent) => void;
  const core = createCore({
    adapter: {
      name: "Fake Agent",
      findVersion: async () => undefined,
      listSkills: async () => installed,
      followSession: (listener) => ((emit = listener), () => {}),
      sendAnswers: async () => "session",
      startSkill: async (skill) => (started.push(skill), { session: "s1" }),
      launch: async () => ({ session: "s1" }),
      continueSession: async (session) => ({ session }),
      startNew: async () => ({ session: "new" }),
      ask: async (instructions) => (asked.push(instructions.text), "session"),
      install: async () => {},
      commandOf: ({ name }) => `/${name}`,
    },
    translate: (message, ...args) => {
      const fromPack = [defaults, ...Object.values(repo), ...Object.values(home)].some((text) => text.includes(message));
      if (!fromPack) expect(l10nBundle).toHaveProperty([message]);
      return message.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)]));
    },
    defaultSkillPack: defaults,
    allowLoops: false,
    repo: repoFiles,
    home: homeFiles,
    keepRunsOutOfGit: false,
  });
  const errors: unknown[] = [];
  core.followAgent((error) => errors.push(error));
  let state!: ViewState;
  let posts = 0;
  const view = core.attachView({ post: (message) => (posts++, (state = message.state)) });
  await core.loadSkillPacks();
  await core.loadRuns();
  await view.receive({ type: "ready" });
  const shown = () => {
    if (state.kind !== "workflows") throw new Error(`Expected a graph, got ${JSON.stringify(state)}`);
    return state;
  };
  return {
    core,
    view,
    started,
    asked,
    repoFiles,
    homeFiles,
    state: () => state,
    shown,
    posts: () => posts,
    picker: () => state.packs.map(({ title, workflows }) => [title, ...workflows.map((workflow) => workflow.id)]),
    progress: () => Object.fromEntries(shown().graph.nodes.map(({ id, progress }) => [id, progress?.state])),
    start: (workflowId: string) => view.receive({ type: "startRun", workflowId, ticket: "" }),
    /** Lets the Core deal with the event, which it does by itself. */
    emit: async (event: AgentEvent) => {
      emit(event);
      await new Promise((resolve) => setTimeout(resolve));
      expect(errors).toEqual([]);
    },
  };
}

describe("Finding Skill Packs", () => {
  test("packs of the repo and of the user are offered after the default one, each with its Workflows", async () => {
    const { picker, state } = await open({
      repo: { [inRepo("team.yaml")]: teamPack },
      home: { [inRepo("mine.yml")]: teamPack.replace("title: Team process\n", "") },
    });
    expect(picker()).toEqual([
      ["Default Skill Pack", "feature"],
      ["Team process", "team/feature"],
      // Without a title, a pack goes by its file's name.
      ["mine", "mine/feature"],
    ]);
    expect(state().problems).toBeUndefined();
  });

  test("the example in the documentation is a valid pack", async () => {
    const [, example] = /```yaml\r?\n([^]*?)```/.exec(readFileSync("docs/skill-packs.md", "utf8"))!;
    const { picker, state } = await open({ repo: { [inRepo("team.yaml")]: example } });
    expect(state().problems).toBeUndefined();
    expect(picker()[1]).toEqual(["Team process", "team/feature"]);
  });

  test("other files in the folder are ignored", async () => {
    const { picker, state } = await open({ repo: { [inRepo("README.md")]: "# Packs" } });
    expect(picker()).toEqual([["Default Skill Pack", "feature"]]);
    expect(state().problems).toBeUndefined();
  });

  test("a pack is taken up, changed and dropped along with its file", async () => {
    const repo: Record<string, string> = {};
    const { core, picker, posts } = await open({ repo });
    repo[inRepo("team.yaml")] = teamPack;
    await core.loadSkillPacks();
    expect(picker()).toHaveLength(2);

    const before = posts();
    await core.loadSkillPacks();
    expect(posts()).toBe(before);

    repo[inRepo("team.yaml")] = teamPack.replace("Team process", "Renamed");
    await core.loadSkillPacks();
    expect(picker()[1][0]).toBe("Renamed");

    delete repo[inRepo("team.yaml")];
    await core.loadSkillPacks();
    expect(picker()).toHaveLength(1);
  });

  test("a slow look at the files doesn't undo a later one", async () => {
    const repo: Record<string, string> = {};
    const { core, repoFiles, picker } = await open({ repo });
    const { list } = repoFiles;
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    repoFiles.list = async () => (await held, []);
    const slow = core.loadSkillPacks();
    repoFiles.list = list;
    repo[inRepo("team.yaml")] = teamPack;
    await core.loadSkillPacks();
    release();
    await slow;
    expect(picker()).toHaveLength(2);
  });
});

describe("Invalid Skill Packs", () => {
  test("one is reported with its file and every error, and the others still work", async () => {
    const { picker, state } = await open({
      repo: { [inRepo("bad.yaml")]: broken, [inRepo("team.yaml")]: teamPack },
      home: { [inRepo("worse.yaml")]: "- a list" },
    });
    expect(picker()).toEqual([["Default Skill Pack", "feature"], ["Team process", "team/feature"]]);
    expect(state().problems).toEqual([
      { title: `The Skill Pack ${inRepo("bad.yaml")} can't be loaded`, details: [NO_SUCH_STEP] },
      { title: `The Skill Pack ~/${inRepo("worse.yaml")} can't be loaded`, details: ["The manifest must be a mapping"] },
    ]);
  });

  test("the repo's pack is used rather than the user's of the same name, which is reported", async () => {
    const { picker, state } = await open({
      repo: { [inRepo("team.yaml")]: teamPack },
      home: { [inRepo("team.yaml")]: teamPack.replace("Team process", "Mine") },
    });
    expect(picker()).toEqual([["Default Skill Pack", "feature"], ["Team process", "team/feature"]]);
    expect(state().problems).toEqual([
      {
        title: `The Skill Pack ~/${inRepo("team.yaml")} can't be loaded`,
        details: [`${inRepo("team.yaml")} has the same name and is used instead`],
      },
    ]);
  });

  test("an invalid pack isn't replaced by another one of the same name", async () => {
    const { picker, state } = await open({ repo: { [inRepo("team.yaml")]: broken }, home: { [inRepo("team.yaml")]: teamPack } });
    expect(picker()).toEqual([["Default Skill Pack", "feature"]]);
    expect(state().problems).toHaveLength(2);
  });

  test("a file or folder that can't be read is reported", async () => {
    const { core, repoFiles, homeFiles, state, picker } = await open({ repo: { [inRepo("team.yaml")]: teamPack } });
    repoFiles.read = () => Promise.reject(new Error("no access"));
    homeFiles.list = () => Promise.reject(new Error("not a folder"));
    await core.loadSkillPacks();
    expect(picker()).toEqual([["Default Skill Pack", "feature"]]);
    expect(state().problems).toEqual([
      { title: `The Skill Pack ${inRepo("team.yaml")} can't be loaded`, details: ["no access"] },
      { title: `The Skill Packs in ~/${PACKS} can't be read`, details: ["not a folder"] },
    ]);
  });

  test("allowing loops makes a looping pack usable", async () => {
    const { core, picker } = await open({ repo: { [inRepo("loop.yaml")]: teamPack.replace("skill: ship }", "skill: ship, next: plan }") } });
    expect(picker()).toHaveLength(1);
    core.setAllowLoops(true);
    expect(picker()).toHaveLength(2);
  });

  test("a user's pack works even when the default one doesn't", async () => {
    const { picker, shown } = await open({ defaults: "", repo: { [inRepo("team.yaml")]: teamPack } });
    expect(picker()).toEqual([["Team process", "team/feature"]]);
    expect(shown().problems).toMatchObject([{ title: "The Default Skill Pack can't be loaded" }]);
  });
});

describe("Workflow Runs of a user's Skill Pack", () => {
  const team = { [inRepo("team.yaml")]: teamPack };
  /** The user starts this Skill. */
  const skill = (name: string, namespace?: string, session = "s"): AgentEvent => ({
    type: "skillStarted",
    skill: { name, ...(namespace && { namespace }) },
    startedBy: "user",
    session,
  });

  test("a Run is saved with its pack's name, and opens again from its file", async () => {
    const repo: Record<string, string> = { ...team };
    const { start, shown, core } = await open({ repo });
    await start("team/feature");
    expect(shown().graph.title).toBe("Team feature");
    const [path] = Object.keys(repo).filter((file) => file.startsWith(".skill-relay/runs/"));
    expect(path).toMatch(/^\.skill-relay\/runs\/[\d-]+-team-feature\.yaml$/);
    expect(parse(repo[path])).toMatchObject({ workflow: "team/feature", steps: { plan: "in progress" } });

    const again = await open({ repo });
    expect(again.core.listRuns()).toMatchObject([{ title: "Team feature", status: "plan" }]);
    expect(core.listRuns()).toHaveLength(1);
  });

  test("a Run whose pack is missing says so", async () => {
    const repo: Record<string, string> = { ...team };
    const { start, core, state } = await open({ repo });
    await start("team/feature");
    delete repo[inRepo("team.yaml")];
    await core.loadSkillPacks();
    expect(state()).toMatchObject({ kind: "error", details: ['There is no Workflow "team/feature" in any Skill Pack'] });
  });

  test("the Run follows the pack's Skills, a plugin's included, and no others of the same name", async () => {
    const { start, emit, progress } = await open({ repo: { ...team } });
    await start("team/feature");
    await emit(skill("tdd", "other"));
    await emit(skill("ship", "plugin"));
    expect(progress()).toMatchObject({ plan: "in progress" });
    await emit(skill("tdd", "plugin"));
    expect(progress()).toMatchObject({ plan: "done", build: "in progress" });
    await emit(skill("ship"));
    expect(progress()).toMatchObject({ build: "done", ship: "in progress" });
  });

  test("the default pack's Runs still follow its own namespace", async () => {
    const { start, emit, progress } = await open({ repo: { ...team } });
    await start("feature");
    await emit(skill("review", "other"));
    expect(progress()).toEqual({ tdd: "in progress", review: undefined });
    await emit(skill("review", "plugin"));
    expect(progress()).toEqual({ tdd: "done", review: "in progress" });
  });

  test("a plugin's Skill is started as the Agent names it", async () => {
    const { start, view, shown, started } = await open({
      repo: { [inRepo("team.yaml")]: teamPack.replace("skill: plan,", 'skill: "plugin:tdd",') },
      installed: [{ name: "tdd", namespace: "other" }, { name: "tdd", namespace: "plugin" }],
    });
    await start("team/feature");
    await view.receive({ type: "startSkill", runId: shown().run!.id, stepId: "plan" });
    expect(started).toEqual([{ name: "tdd", namespace: "plugin" }]);
  });

  const round: AgentEvent = { type: "agentMessage", text: "Q1: Name: Which one?\n=> Blue", endsTurn: true, session: "s" };

  test("without its own question pattern, a pack's rounds are read like the default ones", async () => {
    const { start, emit, shown } = await open({ repo: { ...team } });
    await start("team/feature");
    await emit(skill("plan"));
    await emit(round);
    expect(shown().round?.cards).toEqual([{ label: "Q1", title: "Name", question: "Which one?", recommendation: "Blue" }]);
  });

  test("a pack's own question pattern counts for its Runs only", async () => {
    const own = `${teamPack}\nquestionRound: { question: '^#(?<number>\\d+) (?<title>.+?):', recommendation: '^Pick' }`;
    const { start, emit, shown } = await open({ repo: { [inRepo("team.yaml")]: own } });
    await start("team/feature");
    await emit(skill("plan"));
    await emit({ ...round, text: "#1 Name: Which one?\nPick Blue" });
    expect(shown().round?.cards).toMatchObject([{ label: "Q1", title: "Name", recommendation: "Blue" }]);
    await start("feature");
    await emit(skill("tdd", "plugin", "s2"));
    await emit({ ...round, session: "s2" });
    expect(shown().round?.cards).toMatchObject([{ label: "Q1", title: "Name" }]);
  });
});

describe("Recommending among several Skill Packs", () => {
  test("every pack's Workflows can be recommended, and are told apart by their pack", async () => {
    const { view, asked, emit, shown } = await open({ repo: { [inRepo("team.yaml")]: teamPack } });
    await view.receive({ type: "requestWorkflow", text: "Add a page" });
    expect(asked[0]).toContain("`feature`: Feature");
    expect(asked[0]).toContain("`team/feature`: Team feature");
    const reply = { workflow: "team/feature", reason: "Theirs.", alternatives: [{ workflow: "feature", reason: "Shorter." }] };
    await emit({
      type: "agentMessage",
      text: `\`\`\`skill-relay-recommendation\n${JSON.stringify(reply)}\n\`\`\``,
      endsTurn: true,
      session: "s",
    });
    expect(shown().request?.recommendation).toMatchObject({
      options: [
        { title: "Team feature", pack: "Team process" },
        { title: "Feature", pack: "Default Skill Pack" },
      ],
    });
  });
});

describe("Setup of several Skill Packs", () => {
  test("each pack has its own checks, Skills and setup", async () => {
    const { core, started } = await open({
      repo: { [inRepo("team.yaml")]: withChecks, [inRepo("bad.yaml")]: broken },
      installed: [{ name: "plan" }, { name: "tdd", namespace: "plugin" }, { name: "review", namespace: "plugin" }],
    });
    await core.refreshSetup();
    const [defaults, team, bad, ...others] = core.setupStatus();
    expect(others).toEqual([]);
    expect(defaults).toMatchObject({ title: "Default Skill Pack", items: [{ id: "skills", passed: true }] });
    expect(team).toMatchObject({
      title: "Team process",
      items: [
        { label: "Board chosen", passed: false },
        { id: "skills", passed: false, detail: "Missing: ship" },
      ],
      run: { label: "Run Project Setup in Fake Agent" },
    });
    expect(bad).toMatchObject({
      title: `The Skill Pack ${inRepo("bad.yaml")} can't be loaded`,
      items: [{ label: NO_SUCH_STEP, passed: false }],
    });
    expect(core.setupFiles()).toEqual(["board.md"]);

    await core.runSetup(defaults.packId);
    expect(started).toEqual([]);
    await core.runSetup(team.packId);
    expect(started).toEqual([{ name: "plan" }]);
  });
});
