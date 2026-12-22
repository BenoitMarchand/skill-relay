import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { parse } from "yaml";
import { createCore, type CoreDeps, type FromView, type RepoFiles, type ViewState } from "./index";

const pack = `
skills: [grill, prototype, tdd, review]
workflows:
  - id: feature
    title: New feature
    steps:
      - id: grill
        skill: grill
        next:
          - { step: prototype, when: Needs a prototype }
          - { step: build, when: Design is clear }
      - { id: prototype, skill: prototype, next: build }
      - { id: build, skill: tdd }
  - id: review
    title: PR review
    steps:
      - { id: review, skill: review }
setupChecks: []
questionRound: { question: '(?<number>)(?<title>)', recommendation: r }
`;

const l10nBundle: Record<string, string> = JSON.parse(readFileSync("l10n/bundle.l10n.json", "utf8"));
/** Checks that every text can be translated, then fills in its placeholders. */
const translate: CoreDeps["translate"] = (message, ...args) => {
  const fromPack = pack.includes(message);
  if (!fromPack) expect(l10nBundle).toHaveProperty([message]);
  return message.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)]));
};

/** A repo held in memory: file contents by path. */
function memoryRepo(files: Record<string, string> = {}) {
  const repo: RepoFiles = {
    list: async (folder) =>
      Object.keys(files)
        .filter((path) => path.startsWith(`${folder}/`))
        .map((path) => path.slice(folder.length + 1)),
    read: async (path) => files[path],
    write: async (path, text) => void (files[path] = text),
  };
  return { files, repo };
}

/** Opens VS Code on the repo. */
async function open(repo: RepoFiles | undefined, deps: Partial<CoreDeps> = {}) {
  const core = createCore({
    adapter: { name: "Fake Agent", listSkills: async () => [] },
    translate,
    defaultSkillPack: pack,
    allowLoops: false,
    repo,
    keepRunsOutOfGit: false,
    ...deps,
  });
  await core.loadRuns();
  let state: ViewState | undefined;
  const view = core.attachView({ post: (message) => (state = message.state) });
  await view.receive({ type: "ready" });

  const shown = () => {
    if (state?.kind !== "workflows") throw new Error(`Expected a graph, got ${JSON.stringify(state)}`);
    return state;
  };
  return {
    core,
    send: (message: FromView) => view.receive(message),
    state: () => state,
    shown,
    /** Each Step's state, and the labels of what the user can do in the graph. */
    steps: () => Object.fromEntries(shown().graph.nodes.map(({ id, progress }) => [id, progress?.state])),
    actions: () => shown().graph.nodes.flatMap(({ actions }) => (actions ?? []).map(({ label }) => label)),
    /** Clicks one of the actions in the graph. */
    click: async (label: string) => {
      const action = shown().graph.nodes.flatMap(({ actions }) => actions ?? []).find((a) => a.label === label);
      if (!action) throw new Error(`There is no "${label}" in the graph`);
      await view.receive(action.message);
    },
  };
}

const runPath = ".skill-relay/runs/2026-12-22-143005-feature.yaml";

beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-22T14:30:05Z") }));
afterEach(() => void vi.useRealTimers());

describe("Starting a Workflow Run", () => {
  test("creates a Run file with its Ticket, and shows the first Step in progress", async () => {
    const { files, repo } = memoryRepo();
    const { send, steps, shown } = await open(repo);

    await send({ type: "startRun", workflowId: "feature", ticket: "4" });

    expect(Object.keys(files)).toEqual([runPath]);
    expect(parse(files[runPath])).toEqual({
      workflow: "feature",
      ticket: "#4",
      startedAt: "2026-12-22T14:30:05.000Z",
      steps: { grill: "in progress" },
    });
    expect(steps()).toEqual({ grill: "in progress", prototype: undefined, build: undefined });
    expect(shown().run).toMatchObject({ ticket: { label: "#4" } });
  });

  test("needs no Ticket", async () => {
    const { files, repo } = memoryRepo();
    const { send, shown } = await open(repo);
    await send({ type: "startRun", workflowId: "review", ticket: "  " });
    expect(parse(Object.values(files)[0])).not.toHaveProperty("ticket");
    expect(shown().run).not.toHaveProperty("ticket");
  });

  test("a Ticket can be a web address, which the view can open", async () => {
    const { repo } = memoryRepo();
    const { send, shown } = await open(repo);
    const url = "https://example.com/issues/4";
    await send({ type: "startRun", workflowId: "feature", ticket: ` ${url} ` });
    expect(shown().run).toMatchObject({ ticket: { label: url, url } });
  });

  test.each(["four", "javascript:alert(1)", "https://", "4 5"])("the Ticket %j is refused, and nothing is created", async (ticket) => {
    const { files, repo } = memoryRepo();
    const { send, shown } = await open(repo);

    await send({ type: "startRun", workflowId: "feature", ticket });
    expect(shown().run).toBeUndefined();
    expect(shown().start).toMatchObject({ error: "The Ticket must be a number or a web address" });
    expect(files).toEqual({});

    await send({ type: "selectWorkflow", workflowId: "review" });
    expect(shown().start).not.toHaveProperty("error");
  });

  test("two Runs started in the same second get their own files", async () => {
    const { files, repo } = memoryRepo();
    const { send } = await open(repo);
    await Promise.all([
      send({ type: "startRun", workflowId: "feature", ticket: "1" }),
      send({ type: "startRun", workflowId: "feature", ticket: "2" }),
    ]);
    expect(Object.values(files).map((file) => parse(file).ticket)).toEqual(["#1", "#2"]);
  });

  test("a Workflow id that can't be a file name still gets a file in the Runs folder", async () => {
    const { files, repo } = memoryRepo();
    const { send } = await open(repo, { defaultSkillPack: pack.replace("- id: review", "- id: '../a:b'") });
    await send({ type: "startRun", workflowId: "../a:b", ticket: "" });
    expect(Object.keys(files)).toEqual([".skill-relay/runs/2026-12-22-143005-a-b.yaml"]);
  });

  test("isn't offered without an open folder", async () => {
    const { shown } = await open(undefined);
    expect(shown().start).toBeUndefined();
    expect(shown().hint).toBe("Open a folder to start a Workflow Run");
  });
});

describe("Moving through a Workflow Run", () => {
  const started = async () => {
    const { files, repo } = memoryRepo();
    const vscode = await open(repo);
    await vscode.send({ type: "startRun", workflowId: "feature", ticket: "" });
    return { ...vscode, repo, files, saved: () => parse(files[runPath]) };
  };

  test("marking a branching Step done waits for the user to choose the path", async () => {
    const { click, steps, actions, shown, saved } = await started();
    expect(actions()).toEqual(["Mark Done", "Skip"]);

    await click("Mark Done");

    expect(steps()).toEqual({ grill: "done", prototype: undefined, build: undefined });
    expect(actions()).toEqual(["Needs a prototype", "Design is clear"]);
    expect(shown().hint).toBe("Choose the path to take after grill");
    expect(saved().steps).toEqual({ grill: "done" });
  });

  test("choosing a path starts its Step, and marks the path taken", async () => {
    const { click, steps, shown, saved } = await started();
    await click("Mark Done");
    await click("Design is clear");

    expect(steps()).toEqual({ grill: "done", prototype: undefined, build: "in progress" });
    expect(shown().graph.edges.map(({ from, to, taken }) => [from, to, taken ?? false])).toEqual([
      ["grill", "prototype", false],
      ["grill", "build", true],
      ["prototype", "build", false],
    ]);
    expect(saved()).toMatchObject({ steps: { grill: "done", build: "in progress" }, paths: { grill: "build" } });
  });

  test("skipping a Step that has a single way on starts the next one", async () => {
    const { click, steps, saved } = await started();
    await click("Skip");
    await click("Needs a prototype");
    await click("Skip");
    expect(steps()).toEqual({ grill: "skipped", prototype: "skipped", build: "in progress" });
    expect(saved().steps).toEqual({ grill: "skipped", prototype: "skipped", build: "in progress" });
  });

  test("the Run is finished after its last Step", async () => {
    const { click, steps, actions, shown } = await started();
    await click("Mark Done");
    await click("Design is clear");
    await click("Mark Done");
    expect(steps()).toMatchObject({ build: "done" });
    expect(actions()).toEqual([]);
    expect(shown().hint).toBe("This Workflow Run is finished");
  });

  test("a double click counts once", async () => {
    const { send, shown, steps } = await started();
    const [markDone] = shown().graph.nodes[0].actions!;
    await send(markDone.message);
    const [, designIsClear] = shown().graph.nodes[0].actions!;
    await Promise.all([send(designIsClear.message), send(designIsClear.message), send(markDone.message)]);
    expect(steps()).toEqual({ grill: "done", prototype: undefined, build: "in progress" });
  });

  test("what someone else changed in the file meanwhile is kept", async () => {
    const { click, files, saved, steps } = await started();
    files[runPath] = files[runPath].replace("grill: in progress", "grill: done\n  build: in progress\npaths: { grill: build }\nanswers: [yes]");
    await click("Mark Done");
    expect(steps()).toEqual({ grill: "done", prototype: undefined, build: "in progress" });
    await click("Mark Done");
    expect(saved()).toMatchObject({ steps: { build: "done" }, answers: ["yes"] });
  });

  test("a change that can't be saved isn't shown as made", async () => {
    const { click, repo, steps } = await started();
    repo.write = async () => {
      throw new Error("Disk full");
    };
    await expect(click("Mark Done")).rejects.toThrow("Disk full");
    expect(steps()).toMatchObject({ grill: "in progress" });
  });

  test("a loop starts its Step again, and asks for the path again", async () => {
    const { repo } = memoryRepo();
    const { send, click, steps, actions } = await open(repo, {
      allowLoops: true,
      defaultSkillPack: pack.replace("skill: tdd }", "skill: tdd, next: grill }"),
    });
    await send({ type: "startRun", workflowId: "feature", ticket: "" });
    await click("Mark Done");
    await click("Design is clear");
    await click("Mark Done");
    expect(steps()).toEqual({ grill: "in progress", prototype: undefined, build: "done" });
    await click("Mark Done");
    expect(actions()).toEqual(["Needs a prototype", "Design is clear"]);
  });
});

describe("Saved Workflow Runs", () => {
  const file = (name: string) => `.skill-relay/runs/${name}.yaml`;
  const older = `
workflow: feature
ticket: "#4"
startedAt: 2026-12-01T10:00:00.000Z
steps: { grill: done, prototype: in progress }
paths: { grill: prototype }
`;

  test("are listed newest first, with where each one stands", async () => {
    const { repo } = memoryRepo({
      [file("a")]: older,
      [file("b")]: "workflow: review\nstartedAt: 2026-12-03T10:00:00.000Z\nsteps: { review: done }",
      [file("c")]: "workflow: feature\nstartedAt: 2026-12-02T10:00:00.000Z\nsteps: { grill: done }",
      ".skill-relay/runs/notes.txt": "not a Run",
    });
    const { core } = await open(repo);
    expect(core.listRuns()).toEqual([
      { id: "b", title: "PR review", status: "Finished", startedAt: "2026-12-03T10:00:00.000Z" },
      { id: "c", title: "New feature", status: "Path to choose", startedAt: "2026-12-02T10:00:00.000Z" },
      { id: "a", title: "New feature", status: "prototype", ticket: "#4", startedAt: "2026-12-01T10:00:00.000Z" },
    ]);
  });

  test("selecting one opens its graph where it was left, and it can go on", async () => {
    const { files, repo } = memoryRepo({ [file("a")]: older });
    const { send, steps, shown, click } = await open(repo);
    expect(shown().run).toBeUndefined();

    await send({ type: "selectRun", runId: "a" });
    expect(steps()).toEqual({ grill: "done", prototype: "in progress", build: undefined });
    expect(shown().start).toBeUndefined();

    await click("Mark Done");
    expect(parse(files[file("a")]).steps).toEqual({ grill: "done", prototype: "done", build: "in progress" });
  });

  test("a Run survives a restart of VS Code", async () => {
    const { repo } = memoryRepo();
    const before = await open(repo);
    await before.send({ type: "startRun", workflowId: "feature", ticket: "4" });
    await before.click("Mark Done");

    const after = await open(repo);
    expect(after.core.listRuns()).toEqual(before.core.listRuns());
    await after.send({ type: "selectRun", runId: after.core.listRuns()[0].id });
    expect(after.state()).toEqual(before.state());
  });

  test("the list tells when it changes, whoever makes the change", async () => {
    const { files, repo } = memoryRepo();
    const { core, send, click, shown, steps } = await open(repo);
    const titles: string[] = [];
    const stop = core.onRunsChange(() => titles.push(core.listRuns().map(({ status }) => status).join()));

    await send({ type: "startRun", workflowId: "feature", ticket: "" });
    await click("Skip");
    files[runPath] = older;
    await core.loadRuns();
    expect(steps()).toMatchObject({ prototype: "in progress" });
    delete files[runPath];
    await core.loadRuns();
    expect(titles).toEqual(["grill", "Path to choose", "prototype", ""]);
    expect(shown().run).toBeUndefined();
    expect(shown().graph.workflowId).toBe("feature");

    stop();
    await send({ type: "startRun", workflowId: "feature", ticket: "" });
    expect(titles).toHaveLength(4);
  });

  test("closing a Run by choosing a Workflow shows the plain Workflow", async () => {
    const { repo } = memoryRepo({ [file("a")]: older });
    const { send, steps, shown } = await open(repo);
    await send({ type: "selectRun", runId: "a" });
    await send({ type: "selectWorkflow", workflowId: "feature" });
    expect(shown().run).toBeUndefined();
    expect(shown().start).toBeDefined();
    expect(steps()).toEqual({ grill: undefined, prototype: undefined, build: undefined });
  });

  test.each([
    ["broken YAML", "workflow: [", [expect.stringMatching(/^Invalid YAML: /)]],
    ["plain text", "hello", ["The Run file must be a mapping"]],
    ["missing keys", "{}", ['"workflow" must be non-empty text', '"startedAt" must be a date', '"steps" must be a non-empty mapping']],
    ["wrong values", "{ workflow: feature, ticket: 4, startedAt: soon, steps: { grill: ok }, paths: { grill: 1 } }", [
      '"ticket" must be non-empty text',
      '"startedAt" must be a date',
      '"steps.grill" must be one of: in progress, done, skipped',
      '"paths.grill" must be non-empty text',
    ]],
    ["an unknown Workflow", older.replace("feature", "gone"), ['There is no Workflow "gone" in the Default Skill Pack']],
    ["Steps the Workflow no longer has", older.replaceAll("prototype", "sketch"), [
      '"steps.sketch": there is no Step "sketch" in this Workflow',
      '"paths.grill": no path leads to the Step "sketch"',
    ]],
  ])("a file with %s is listed, and opening it says what is wrong", async (_, text, details) => {
    const { files, repo } = memoryRepo({ [file("bad")]: text });
    const { core, send, state } = await open(repo);
    expect(core.listRuns()).toMatchObject([{ id: "bad", status: "Can't be opened" }]);

    await send({ type: "selectRun", runId: "bad" });
    expect(state()).toEqual({
      kind: "error",
      title: "The Workflow Run bad can't be opened",
      details,
      // The way back to the Workflows.
      workflows: [{ id: "feature", title: "New feature" }, { id: "review", title: "PR review" }],
    });
    await send({ type: "finishStep", runId: "bad", stepId: "grill", state: "done" });
    expect(files[file("bad")]).toBe(text);
  });

  test("are still listed when the Skill Pack can't be loaded", async () => {
    const { repo } = memoryRepo({ [file("a")]: older });
    const { core } = await open(repo, { defaultSkillPack: "" });
    expect(core.listRuns()).toMatchObject([{ id: "a", title: "a", status: "Can't be opened" }]);
  });
});

describe("Keeping Workflow Runs out of git", () => {
  const ENTRY = ".skill-relay/runs/";

  test.each([
    ["no .gitignore", undefined, `${ENTRY}\n`],
    ["other entries", "dist/\n", `dist/\n${ENTRY}\n`],
    ["no final line break", "dist/", `dist/\n${ENTRY}\n`],
    ["Windows line breaks", "a\r\nb\r\n", `a\r\nb\r\n${ENTRY}\r\n`],
    ["the entry already", `${ENTRY}\ndist/`, `${ENTRY}\ndist/`],
  ])("turning the setting on with %s adds the Runs folder once", async (_, before, after) => {
    const { files, repo } = memoryRepo(before === undefined ? {} : { ".gitignore": before });
    const { core } = await open(repo);
    await core.setKeepRunsOutOfGit(true);
    expect(files[".gitignore"]).toBe(after);
  });

  test.each([
    ["the entry among others", `a\r\n${ENTRY}\r\nb`, "a\r\nb"],
    ["the entry last", `a\n${ENTRY}`, "a\n"],
    ["no entry", "a\nb", "a\nb"],
    ["a stray carriage return", `a\rb\n${ENTRY}\n`, "a\rb\n"],
    ["no .gitignore", undefined, undefined],
  ])("turning the setting off with %s removes only the Runs folder", async (_, before, after) => {
    const { files, repo } = memoryRepo(before === undefined ? {} : { ".gitignore": before });
    const { core } = await open(repo, { keepRunsOutOfGit: true });
    await core.setKeepRunsOutOfGit(false);
    expect(files[".gitignore"]).toBe(after);
  });

  test("a repo is left alone until it has a Run, which is ignored from the start", async () => {
    const { files, repo } = memoryRepo();
    const { send } = await open(repo, { keepRunsOutOfGit: true });
    expect(files).toEqual({});
    await send({ type: "startRun", workflowId: "feature", ticket: "" });
    expect(Object.keys(files)).toEqual([".gitignore", runPath]);
  });

  test("Runs that were there before the setting was turned on elsewhere are ignored once loaded", async () => {
    const { files, repo } = memoryRepo({ [runPath]: "workflow: feature" });
    await open(repo, { keepRunsOutOfGit: true });
    expect(files[".gitignore"]).toBe(`${ENTRY}\n`);
  });

  test("with the setting off, starting a Run leaves a teammate's entry alone", async () => {
    const { files, repo } = memoryRepo({ ".gitignore": `${ENTRY}\n` });
    const { send } = await open(repo);
    await send({ type: "startRun", workflowId: "feature", ticket: "" });
    expect(files[".gitignore"]).toBe(`${ENTRY}\n`);
  });
});
