import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createCore, type AgentEvent, type AgentInstructions, type InstalledSkill, type RepoFiles, type ViewState } from "./index";

const pack = `
namespace: pack
skills: [grill, prototype, tdd, review]
workflows:
  - id: feature
    title: New feature
    steps:
      - id: grill
        skill: grill
        title: Clarify the idea
        next:
          - { step: prototype, when: Needs a prototype }
          - { step: build, when: Design is clear }
      - { id: prototype, skill: prototype, title: Try it out, next: build }
      - { id: build, skill: tdd, title: Write the code, next: review }
      - { id: review, skill: review }
setupChecks: []
questionRound: { question: '^Q(?<number>\\d+) (?<title>.+)', recommendation: '^R' }
`;
const l10nBundle: Record<string, string> = JSON.parse(readFileSync("l10n/bundle.l10n.json", "utf8"));
const FILE = ".skill-relay/local/progress.md";
const RUN = ".skill-relay/runs/run.yaml";

beforeEach(() => vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 28, 14, 5) }));
afterEach(() => vi.useRealTimers());

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

/** Opens VS Code on a repo with one Run, whose Steps are in these states. */
async function open({
  run = { steps: { grill: "in progress" } } as object,
  files = {} as Record<string, string>,
  installed = ["grill", "prototype", "tdd", "review"].map((name): InstalledSkill => ({ name, namespace: "pack" })),
} = {}) {
  files[RUN] ??= JSON.stringify({ workflow: "feature", startedAt: "2026-12-22T14:30:05Z", ...run });
  const repo: RepoFiles = {
    list: async (folder) => Object.keys(files).flatMap((path) => (path.startsWith(`${folder}/`) ? [path.slice(folder.length + 1)] : [])),
    read: async (path) => files[path],
    write: async (path, text) => void (files[path] = text),
    delete: async (path) => void delete files[path],
  };
  const agent = { installs: [] as AgentInstructions[], install: async () => {}, listSkills: async () => installed };
  let emit!: (event: AgentEvent) => void;
  const core = createCore({
    adapter: {
      name: "Fake Agent",
      findVersion: async () => undefined,
      listSkills: () => agent.listSkills(),
      followSession: (listener) => ((emit = listener), () => {}),
      sendAnswers: async () => "session",
      startSkill: async () => ({ session: "s1" }),
      launch: async () => ({ session: "s1" }),
      continueSession: async (session) => ({ session }),
      startNew: async () => ({ session: "new" }),
      ask: async () => "session",
      install: (instructions) => (agent.installs.push(instructions), agent.install()),
      commandOf: ({ name, namespace }) => `/${namespace ? `${namespace}:` : ""}${name}`,
    },
    translate: (message, ...args) => {
      if (!pack.includes(message)) expect(l10nBundle).toHaveProperty([message]);
      return message.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)]));
    },
    defaultSkillPack: pack,
    allowLoops: false,
    repo,
    keepRunsOutOfGit: false,
  });
  await core.loadRuns();
  await core.refreshSetup();
  core.followAgent((error) => {
    throw error;
  });
  let state: ViewState | undefined;
  const view = core.attachView({ post: (message) => (state = message.state) });
  await settle();
  return {
    agent,
    core,
    files,
    repo,
    view,
    state: () => state as Extract<ViewState, { kind: "workflows" }>,
    openRun: async () => (await view.receive({ type: "selectRun", runId: "run" }), settle()),
    emit: async (event: AgentEvent) => (emit(event), settle()),
    /** The session becomes the Run's. */
    linkTo: async (session: string) => {
      emit({ type: "skillStarted", skill: { name: "skill-relay" }, startedBy: "user", session, args: "1" });
      emit({ type: "agentMessage", text: "The Run's progress", endsTurn: true, session });
      await settle();
    },
  };
}

describe("The list of where the user is in the Workflow", () => {
  test("shows the Steps behind, the current one with its command, and those to come", async () => {
    const { files, openRun } = await open({
      run: { ticket: "#42", steps: { grill: "done", prototype: "skipped", build: "in progress" }, paths: { grill: "prototype" } },
    });
    await openRun();
    expect(files[FILE]).toBe(`**New feature** · #42

- ✅ Clarify the idea
- ⏭️ Try it out (Skipped)
- ▶️ **Write the code**: \`/pack:tdd\`
- ⬜ review

Last updated: 2026-12-28 14:05
`);
  });

  /** The list without the line that says when it was updated. */
  const listFor = async (run: object, options: Parameters<typeof open>[0] = {}) => {
    const { files, openRun } = await open({ run, ...options });
    await openRun();
    return files[FILE].split("\n\nLast updated")[0];
  };

  test("stops at a branch still to come, and names its paths", async () => {
    expect(await listFor({ steps: { grill: "in progress" } })).toBe(`**New feature**

- ▶️ **Clarify the idea**: \`/pack:grill\`
- Then one of: Try it out, Write the code`);
  });

  test("at a branch, gives each path with the command that takes it", async () => {
    expect(await listFor({ steps: { grill: "done" } })).toBe(`**New feature**

- ✅ Clarify the idea

Choose the path to take after Clarify the idea:

- Needs a prototype → **Try it out**: \`/pack:prototype\`
- Design is clear → **Write the code**: \`/pack:tdd\``);
  });

  test("leaves out the command of a Skill that isn't installed", async () => {
    expect(await listFor({ steps: { grill: "in progress" } }, { installed: [] })).toContain("- ▶️ **Clarify the idea**\n");
  });

  test("says that a Run is finished", async () => {
    const { files, view, openRun } = await open({
      run: { steps: { grill: "done", build: "done", review: "in progress" }, paths: { grill: "build" } },
    });
    await openRun();
    await view.receive({ type: "finishStep", runId: "run", stepId: "review", state: "done" });
    await settle();
    expect(files[FILE]).toBe(`**New feature**

- ✅ Clarify the idea
- ✅ Write the code
- ✅ review

This Workflow Run is finished

Last updated: 2026-12-28 14:05
`);
  });

  test("keeps the Steps already done when a loop leads back to a branch before them", async () => {
    expect(await listFor({ steps: { grill: "in progress", prototype: "done" } })).toBe(`**New feature**

- ✅ Try it out
- ▶️ **Clarify the idea**: \`/pack:grill\`
- Then one of: Try it out, Write the code`);
  });
});

describe("Without an active Workflow Run", () => {
  const finished = { steps: { grill: "done", build: "done", review: "done" }, paths: { grill: "build" } };

  test("no file is made when no Run is left to finish", async () => {
    const { files, agent } = await open({ run: finished });
    expect(Object.keys(files)).toEqual([RUN]);
    expect(agent.installs).toEqual([]);
  });

  test("the list of an earlier time is replaced", async () => {
    const { files } = await open({ run: finished, files: { [FILE]: "old" } });
    expect(files[FILE]).toBe(`There is no active Workflow Run. Start or open one in Skill Relay, in VS Code

Last updated: 2026-12-28 14:05
`);
  });

  test("so is that of a Run whose file has gone", async () => {
    const { core, files, openRun } = await open();
    await openRun();
    delete files[RUN];
    await core.loadRuns();
    await settle();
    expect(files[FILE]).toMatch(/^There is no active Workflow Run/);
  });
});

test("a Run that no longer fits its Workflow says so in place of its progress", async () => {
  const { core, files, openRun } = await open();
  await openRun();
  files[RUN] = JSON.stringify({ workflow: "gone", startedAt: "2026-12-22T14:30:05Z", steps: { a: "done" } });
  await core.loadRuns();
  await settle();
  expect(files[FILE]).toMatch(/^The Workflow Run run can't be opened/);
});

test("git ignores the folder of the list, whose own .gitignore says so", async () => {
  const { files, openRun } = await open();
  await openRun();
  expect(files[".skill-relay/local/.gitignore"]).toBe("*\n");
  expect(files[".gitignore"]).toBeUndefined();
});

describe("Several unfinished Workflow Runs", () => {
  const LIST = ".skill-relay/local/runs.md";
  const numbered = (n: number) => `.skill-relay/local/run-${n}.md`;
  const skill: InstalledSkill = { name: "skill-relay" };
  const day = (n: number, steps: object, more: object = {}) =>
    JSON.stringify({ workflow: "feature", startedAt: `2026-12-0${n}T10:00:00Z`, steps, ...more });
  const several = () => ({
    [RUN]: day(3, { grill: "in progress" }),
    ".skill-relay/runs/old.yaml": day(1, { grill: "in progress" }, { ticket: "#15" }),
    ".skill-relay/runs/over.yaml": day(2, { grill: "done", build: "done", review: "done" }, { paths: { grill: "build" } }),
    ".skill-relay/runs/broken.yaml": "workflow: [",
  });
  const typed = (args?: string): AgentEvent => ({ type: "skillStarted", skill, startedBy: "user", session: "s1", ...(args && { args }) });

  test("are numbered from the oldest, so that a new one doesn't shift the others, with the active one marked", async () => {
    const { files, openRun } = await open({ files: several() });
    await openRun();
    expect(files[LIST]).toBe(`**Unfinished Workflow Runs**

1. New feature · #15 · Clarify the idea
2. ▶️ **New feature · Clarify the idea**

To switch to one, type its number after the command, such as \`/skill-relay 1\`

Last updated: 2026-12-28 14:05
`);
    expect(files[FILE]).toContain("More unfinished Workflow Runs: `/skill-relay list`");
  });

  test("each have their progress ready under their number", async () => {
    const { files } = await open({ files: several() });
    expect(files[numbered(1)]).toMatch(/^\*\*New feature\*\* · #15\n\n- ▶️ \*\*Clarify the idea\*\*: `\/pack:grill`/);
    expect(files[numbered(2)]).toMatch(/^\*\*New feature\*\*\n/);
    expect(files).not.toHaveProperty([numbered(3)]);
  });

  test("are what the user sees when none is active, and the Skill is there to switch to one", async () => {
    const { files, agent } = await open({ files: several() });
    expect(files[FILE]).toMatch(/^There is no active Workflow Run\n\n\*\*Unfinished Workflow Runs\*\*\n\n1\. New/);
    expect(agent.installs.map(({ name }) => name)).toEqual(["skill-relay"]);
  });

  test("the only one isn't told to have others", async () => {
    const { files, openRun } = await open();
    await openRun();
    expect(files[FILE]).not.toContain("/skill-relay list");
  });

  test("typing the number of one makes it the active one, and the open view follows", async () => {
    const { files, openRun, emit, state } = await open({ files: several() });
    await openRun();
    await emit(typed(" 1 "));
    expect(files[FILE]).toMatch(/^\*\*New feature\*\* · #15\n/);
    expect(files[LIST]).toContain("1. ▶️ **New feature · #15 · Clarify the idea**\n2. New feature");
    expect(state().run?.id).toBe("old");

    // From now on the Agent works on that one.
    await emit({ type: "agentMessage", text: "the list", endsTurn: true, session: "s1" });
    await emit({ type: "skillStarted", skill: { name: "tdd", namespace: "pack" }, startedBy: "user", session: "s1" });
    expect(files[".skill-relay/runs/old.yaml"]).toContain("build: in progress");
    expect(files[RUN]).toBe(several()[RUN]);
  });

  test.each([undefined, "list", "help", "0", "3", "1.5", "-1", "1 2", "constructor"])("typing %j switches to none", async (args) => {
    const { files, openRun, emit, state } = await open({ files: several() });
    await openRun();
    const before = files[FILE];
    await emit(typed(args));
    expect(files[FILE]).toBe(before);
    expect(state().run?.id).toBe("run");
  });

  test("a number that no longer has a Run says so", async () => {
    const { core, files } = await open({ files: { ...several(), [numbered(7)]: "of an earlier time" } });
    expect(files[numbered(7)]).toMatch(/^There is no unfinished Workflow Run with this number\. See `\/skill-relay list`/);
    await core.deleteRun("old");
    await settle();
    expect(files[numbered(1)]).toMatch(/^\*\*New feature\*\*\n/);
    expect(files[numbered(2)]).toMatch(/^There is no unfinished Workflow Run with this number/);
  });

  test("the list says when there are none left", async () => {
    const { core, files } = await open();
    await core.deleteRun("run");
    await settle();
    expect(files[LIST]).toMatch(/^There is no unfinished Workflow Run\n/);
  });

  test("they all say when VS Code no longer runs", async () => {
    const { core, files } = await open({ files: several() });
    await core.close();
    for (const file of [FILE, LIST, numbered(1), numbered(2)]) expect(files[file]).toMatch(/^⚠️ Skill Relay is not running/);
  });

  test("the Skill explains each command", async () => {
    const { agent } = await open();
    const { text } = agent.installs[0];
    for (const command of ["/skill-relay", "/skill-relay list", "/skill-relay 2", "/skill-relay help"]) expect(text).toContain(`\`${command}\``);
    for (const file of [FILE, LIST, numbered(2)]) expect(text).toContain(file);
  });
});

describe("When VS Code closes", () => {
  test("the list says that it may be out of date from then on", async () => {
    const { core, files, openRun } = await open();
    await openRun();
    vi.setSystemTime(new Date(2026, 11, 28, 18, 30));
    await core.close();
    expect(files[FILE]).toMatch(/^⚠️ Skill Relay is not running in VS Code, so this may be out of date\n\n\*\*New feature\*\*\n/);
    expect(files[FILE]).toContain("Last updated: 2026-12-28 18:30");
    await core.loadRuns();
    await settle();
    expect(files[FILE]).toMatch(/^⚠️/);
  });

  test("no file is made without an unfinished Run", async () => {
    const { core, files } = await open({ run: { steps: { grill: "done", build: "done", review: "done" }, paths: { grill: "build" } } });
    await core.close();
    expect(Object.keys(files)).toEqual([RUN]);
  });
});

describe("While VS Code runs", () => {
  test("the time is renewed, so that an old one tells that VS Code has stopped", async () => {
    const { core, files, openRun } = await open();
    await openRun();
    const list = files[FILE];
    vi.setSystemTime(new Date(2026, 11, 28, 14, 6));
    await core.renewProgress();
    expect(files[FILE]).toBe(list.replace("14:05", "14:06"));
  });

  test("renewing makes no file without an unfinished Run", async () => {
    const { core, files } = await open({ run: { steps: { grill: "done", build: "done", review: "done" }, paths: { grill: "build" } } });
    await core.renewProgress();
    expect(Object.keys(files)).toEqual([RUN]);
  });

  test("a list that couldn't be written is there after renewing, or with its warning after closing", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const next of ["renewProgress", "close"] as const) {
      const { core, files, repo, openRun } = await open();
      const before = files[FILE];
      const { write } = repo;
      repo.write = async () => {
        throw new Error("locked");
      };
      await openRun();
      expect(files[FILE]).toBe(before);
      repo.write = write;
      await core[next]();
      expect(files[FILE]).toContain("**New feature**");
    }
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  test("the commands stay when the installed Skills can't be read for once", async () => {
    const { agent, core, files, openRun } = await open();
    await openRun();
    agent.listSkills = async () => {
      throw new Error("locked");
    };
    await core.refreshSetup();
    await settle();
    expect(files[FILE]).toContain("/pack:grill");
  });
});

describe("The Skill that shows the list", () => {
  const skill: InstalledSkill = { name: "skill-relay" };

  test("is installed once there is a Run to finish", async () => {
    const { agent } = await open();
    expect(agent.installs.map(({ name }) => name)).toEqual(["skill-relay"]);
    expect(agent.installs[0].text).toContain(FILE);
  });

  test("the user is told when it can't be installed, and the Run goes on", async () => {
    const { agent, openRun, state } = await open();
    await openRun();
    agent.install = async () => {
      throw new Error("disk full");
    };
    await openRun();
    expect(state().notice).toBe("The Skill /skill-relay could not be installed in Fake Agent: disk full");
    expect(state().run?.id).toBe("run");
  });

  test("starting it doesn't move the Run, and its reply isn't taken for a question", async () => {
    const { emit, files, openRun, state, linkTo } = await open();
    await openRun();
    await linkTo("s1");
    const before = files[RUN];
    await emit({ type: "skillStarted", skill, startedBy: "user", session: "s1" });
    await emit({ type: "agentMessage", text: "**New feature**\n\n- ▶️ **Ready to ship?**", endsTurn: true, session: "s1" });
    expect(files[RUN]).toBe(before);
    expect(state().round).toBeUndefined();
    // What comes next is the Agent's work again.
    await emit({ type: "agentMessage", text: "Which database?", endsTurn: true, session: "s1" });
    expect(state().round?.cards).toEqual([{ question: "Which database?" }]);
  });

  test("a list asked for in another session doesn't hide the Run's question", async () => {
    const { emit, openRun, state, linkTo } = await open();
    await openRun();
    await linkTo("s2");
    await emit({ type: "skillStarted", skill, startedBy: "user", session: "s1" });
    await emit({ type: "agentMessage", text: "Which database?", endsTurn: true, session: "s2" });
    expect(state().round?.cards).toEqual([{ question: "Which database?" }]);
  });

  test("an interrupted reply doesn't hide what follows the user's next message", async () => {
    const { emit, openRun, state, linkTo } = await open();
    await openRun();
    await linkTo("s1");
    await emit({ type: "skillStarted", skill, startedBy: "user", session: "s1" });
    await emit({ type: "userMessage", session: "s1" });
    await emit({ type: "agentMessage", text: "Which database?", endsTurn: true, session: "s1" });
    expect(state().round?.cards).toEqual([{ question: "Which database?" }]);
  });
});
