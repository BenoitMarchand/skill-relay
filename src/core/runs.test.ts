import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { parse } from "yaml";
import { fakeAdapter } from "./fakeAdapter";
import { createCore, type AgentEvent, type CoreDeps, type FromView, type RepoFiles, type ViewState } from "./index";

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
    delete: async (path) => void delete files[path],
  };
  return { files, repo };
}

/** All but the list of the user's progress, which has its own tests. */
const savedFiles = (files: Record<string, string>) =>
  Object.fromEntries(Object.entries(files).filter(([path]) => !path.startsWith(".skill-relay/local/")));

/** Opens VS Code on the repo. */
async function open(repo: RepoFiles | undefined, deps: Partial<CoreDeps> = {}) {
  let emit: ((event: AgentEvent) => void) | undefined;
  const core = createCore({
    adapter: fakeAdapter({
      followSession: (listener) => {
        emit = listener;
        return () => (emit = undefined);
      },
    }),
    translate,
    defaultSkillPack: pack,
    allowLoops: false,
    repo,
    keepRunsOutOfGit: false,
    ...deps,
  });
  await core.loadRuns();
  const agentErrors: unknown[] = [];
  const stopFollowing = core.followAgent((error) => agentErrors.push(error));
  let state: ViewState | undefined;
  const view = core.attachView({ post: (message) => (state = message.state) });
  await view.receive({ type: "ready" });

  const shown = () => {
    if (state?.kind !== "workflows") throw new Error(`Expected a graph, got ${JSON.stringify(state)}`);
    return state;
  };
  return {
    core,
    agentErrors,
    stopFollowing,
    /** Gives the only unfinished Run, if there is one, the session in which the Agent starts Skills here. */
    linkSession: () => emit?.({ type: "skillStarted", skill: { name: "skill-relay" }, startedBy: "user", session: "s1", args: "1" }),
    /** The Agent starts a Skill, written like `pack:tdd` or `tdd`. */
    startSkill: async (skill: string, startedBy: "user" | "agent" = "agent") => {
      const [name, namespace] = skill.split(":").reverse();
      emit?.({ type: "skillStarted", skill: { name, namespace }, startedBy, session: "s1" });
      // Changes to the Runs happen in turn, so this one waits for the Skill to be dealt with.
      await core.loadRuns();
    },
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

    expect(Object.keys(savedFiles(files))).toEqual([runPath]);
    expect(parse(files[runPath])).toEqual({
      workflow: "feature",
      ticket: "#4",
      startedAt: "2026-12-22T14:30:05.000Z",
      steps: { grill: "in progress" },
    });
    expect(steps()).toEqual({ grill: "in progress", prototype: undefined, build: undefined });
    expect(shown().run).toMatchObject({ ticket: { label: "#4" } });
  });

  test("a Run keeps the description it was started with, next to its Ticket", async () => {
    const { files, repo } = memoryRepo();
    const { send, shown } = await open(repo);
    expect(shown()).toMatchObject({ start: { descriptionLabel: "What is it about? (optional)" } });
    await send({ type: "startRun", workflowId: "feature", ticket: "4", description: "  Add: a field\n\n# not a comment " });
    const [saved] = Object.values(savedFiles(files));
    expect(parse(saved)).toMatchObject({ ticket: "#4", description: "Add: a field\n\n# not a comment" });
    // Tells the view that the text it was given is in a Run now.
    expect(shown().run?.description).toBe("Add: a field\n\n# not a comment");
  });

  test("a blank description is left out", async () => {
    const { files, repo } = memoryRepo();
    const { send } = await open(repo);
    await send({ type: "startRun", workflowId: "feature", ticket: "", description: " \n" });
    expect(parse(Object.values(savedFiles(files))[0])).not.toHaveProperty("description");
  });

  test("needs no Ticket", async () => {
    const { files, repo } = memoryRepo();
    const { send, shown } = await open(repo);
    await send({ type: "startRun", workflowId: "review", ticket: "  " });
    expect(parse(Object.values(savedFiles(files))[0])).not.toHaveProperty("ticket");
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
    expect(Object.values(savedFiles(files)).map((file) => parse(file).ticket)).toEqual(["#1", "#2"]);
  });

  test("a Workflow id that can't be a file name still gets a file in the Runs folder", async () => {
    const { files, repo } = memoryRepo();
    const { send } = await open(repo, { defaultSkillPack: pack.replace("- id: review", "- id: '../a:b'") });
    await send({ type: "startRun", workflowId: "../a:b", ticket: "" });
    expect(Object.keys(savedFiles(files))).toEqual([".skill-relay/runs/2026-12-22-143005-a-b.yaml"]);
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
    expect(actions()).toEqual(["Start in a new terminal", "Mark Done", "Skip"]);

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
    const [, markDone] = shown().graph.nodes[0].actions!;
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

describe("Finishing a Workflow Run of any shape", () => {
  const ids = ["a", "b", "c"];
  /** Every way to lead on from a Step to the others, none included. */
  const waysOn = (from: string) => {
    const [x, y] = ids.filter((id) => id !== from);
    return [[], [x], [y], [x, y]];
  };
  const shapes = waysOn("a").flatMap((a) => waysOn("b").flatMap((b) => waysOn("c").map((c) => ({ a, b, c }))));
  /** Which path to take at each branch, the last one again and again. */
  const choices = Array.from({ length: 8 }, (_, bits) => [bits & 1, (bits >> 1) & 1, (bits >> 2) & 1]);

  test("tells how to go on from the Step it ended at, whatever branches and loops came before", async () => {
    let finishedAfterLoop = 0;
    for (const shape of shapes) {
      const steps = Object.entries(shape).map(([id, next]) => ({
        id,
        skill: id,
        ...(next.length > 0 ? { next: next.map((step) => ({ step, when: `To ${step}` })) } : { afterwards: `After ${id}` }),
      }));
      const defaultSkillPack = JSON.stringify({ skills: ids, workflows: [{ id: "w", title: "W", steps }] });
      const { core, send, click, actions, state, shown } = await open(memoryRepo().repo, {
        defaultSkillPack,
        allowLoops: true,
        translate: (message, ...args) => message.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)])),
      });
      const opened = state();
      if (opened?.kind === "error") {
        expect(opened.details.join()).toContain("no path leads to the Step");
        continue;
      }
      /** The choices that made a difference on each way so far, to go each way once. */
      const taken: number[][] = [];
      for (const choice of choices) {
        if (taken.some((made) => made.every((path, i) => path === choice[i]))) continue;
        await send({ type: "startRun", workflowId: "w", ticket: "" });
        const passed: string[] = [];
        let branches = 0;
        while (actions().length > 0 && passed.length < 6) {
          passed.push(shown().graph.nodes.find((node) => node.progress?.state === "in progress")!.id);
          await click("Mark Done");
          const paths = actions();
          if (paths[0]?.startsWith("To ")) await click(paths[choice[Math.min(branches++, 2)]]);
        }
        taken.push(choice.slice(0, branches));
        // Some loops have no way out.
        if (actions().length === 0) {
          expect(shown().hint, `${JSON.stringify(shape)} by ${passed.join(" → ")}`).toBe(`This Workflow Run is finished. After ${passed.at(-1)}`);
          if (new Set(passed).size < passed.length) finishedAfterLoop++;
        }
        // The more Runs there are, the longer each change takes.
        await core.deleteRun(shown().run!.id);
      }
    }
    expect(finishedAfterLoop).toBeGreaterThan(0);
    // CI takes several times as long as a computer of our own.
  }, 20_000);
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
      { id: "b", title: "PR review", status: "Finished", state: "finished", startedAt: "2026-12-03T10:00:00.000Z" },
      { id: "c", title: "New feature", status: "Path to choose", state: "unfinished", startedAt: "2026-12-02T10:00:00.000Z" },
      { id: "a", title: "New feature", status: "prototype", state: "unfinished", ticket: "#4", startedAt: "2026-12-01T10:00:00.000Z" },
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
    ["Answers that aren't a list", `${older}answers: yes`, ['"answers" must be a list']],
    ["an unknown Workflow", older.replace("feature", "gone"), ['There is no Workflow "gone" in any Skill Pack']],
    ["Steps the Workflow no longer has", older.replaceAll("prototype", "sketch"), [
      "This Workflow Run doesn't fit its Workflow, which may have changed since it was started",
      '"steps.sketch": there is no Step "sketch" in this Workflow',
      '"paths.grill": no path leads to the Step "sketch"',
    ]],
  ])("a file with %s is listed, and opening it says what is wrong", async (_, text, details) => {
    const { files, repo } = memoryRepo({ [file("bad")]: text });
    const { core, send, state } = await open(repo);
    expect(core.listRuns()).toMatchObject([{ id: "bad", status: "Can't be opened", state: "unreadable" }]);

    await send({ type: "selectRun", runId: "bad" });
    expect(state()).toEqual({
      kind: "error",
      title: "The Workflow Run bad can't be opened",
      details,
      // The way back to the Workflows.
      packs: [
        { title: "Default Skill Pack", workflows: [{ id: "feature", title: "New feature" }, { id: "review", title: "PR review" }] },
      ],
    });
    await send({ type: "finishStep", runId: "bad", stepId: "grill", state: "done" });
    expect(files[file("bad")]).toBe(text);
  });

  describe("that follow a Default Workflow as it was before it changed", () => {
    const defaultSkillPack = readFileSync("skill-packs/default.yaml", "utf8");
    const openSaved = async (workflow: string, steps: object, paths?: object) => {
      const { repo } = memoryRepo({ [file("a")]: JSON.stringify({ workflow, startedAt: "2026-12-01T00:00:00Z", steps, paths }) });
      return (await open(repo, { defaultSkillPack })).core.listRuns()[0].status;
    };

    test("still open when their Steps are all there", async () => {
      expect(await openSaved("new-feature", { grill: "in progress" })).toBe("Clarify the idea");
      expect(await openSaved("bug-fix", { diagnose: "done", "code-review": "done", pr: "done" }, { diagnose: "code-review" })).toBe("Finished");
      expect(await openSaved("pr-review", { "code-review": "in progress" })).toBe("Review the code");
      // Was waiting for a path to be chosen, but the review is now all there is to do.
      expect(await openSaved("pr-review", { "code-review": "done" })).toBe("Finished");
    });

    test("are reported when Steps are gone", async () => {
      expect(await openSaved("new-feature", { grill: "done", tdd: "in progress" }, { grill: "tdd" })).toBe("Can't be opened");
      // Was waiting for a path to be chosen, where there is no longer a choice.
      expect(await openSaved("refactor", { "improve-architecture": "done" })).toBe("Can't be opened");
    });
  });

  describe("that end at their tickets in the Default Skill Pack", () => {
    const defaultSkillPack = readFileSync("skill-packs/default.yaml", "utf8");
    const next = 'This Workflow Run is finished. Go on with "Build a ticket" for each ticket';
    const openSaved = async (workflow: string, steps: object, paths: object) => {
      const { files, repo } = memoryRepo({ [file("a")]: JSON.stringify({ workflow, startedAt: "2026-12-01T00:00:00Z", steps, paths }) });
      const opened = await open(repo, { defaultSkillPack });
      await opened.send({ type: "selectRun", runId: "a" });
      opened.linkSession();
      return {
        ...opened,
        saved: () => parse(files[file("a")]),
        /** What the Agent shows, without its first line and the time. */
        list: () => files[".skill-relay/local/progress.md"].split("\n\n").slice(1, -1).join("\n\n"),
      };
    };

    test.each([
      ["new-feature", {}],
      ["refactor", { "find-improvement": "done" }],
    ])("%s is finished after them, and tells how to go on", async (workflow, before) => {
      const { core, click, shown, list } = await openSaved(workflow, { ...before, grill: "done", spec: "done", tickets: "in progress" }, { grill: "spec" });
      expect(shown().hint).toBeUndefined();

      await click("Mark Done");

      expect(core.listRuns()).toMatchObject([{ state: "finished" }]);
      expect(shown().hint).toBe(next);
      await vi.waitFor(() => expect(list()).toMatch(new RegExp(`${next}$`)));
    });

    describe("when a Skill is started at them", () => {
      const atTickets = async () => {
        const opened = await openSaved("new-feature", { grill: "done", spec: "done", tickets: "in progress" }, { grill: "spec" });
        expect(opened.core.listRuns()).toMatchObject([{ status: "Split into tickets" }]);
        return opened;
      };

      test("the user going on to the code finishes the Run, which keeps its progress", async () => {
        const { startSkill, core, saved, shown } = await atTickets();
        await startSkill("mattpocock-skills:implement", "user");
        expect(saved()).toMatchObject({ steps: { grill: "done", spec: "done", tickets: "done" }, paths: { grill: "spec" } });
        expect(saved().steps).not.toHaveProperty("implement");
        expect(core.listRuns()).toMatchObject([{ state: "finished" }]);
        expect(shown().hint).toBe(next);
      });

      test("the Agent going on to the code changes nothing", async () => {
        const { startSkill, saved } = await atTickets();
        await startSkill("mattpocock-skills:implement", "agent");
        expect(saved().steps).toEqual({ grill: "done", spec: "done", tickets: "in progress" });
      });

      test.each([
        ["prototype", { grill: "done", prototype: "in progress" }],
        ["to-spec", { grill: "done", spec: "in progress" }],
        ["grill-with-docs", { grill: "in progress" }],
      ])("the user can still go back with %s", async (skill, steps) => {
        const { startSkill, saved } = await atTickets();
        await startSkill(`mattpocock-skills:${skill}`, "user");
        expect(saved().steps).toEqual(steps);
      });

      test("a Skill that several Steps run doesn't finish the Run when one of them leads back", async () => {
        const manifest = `
skills: [grill, tdd, review]
workflows:
  - id: feature
    title: New feature
    steps:
      - id: grill
        skill: grill
        next: [{ step: quick, when: Small }, { step: deep, when: Large }, { step: split, when: Clear }]
      - { id: quick, skill: tdd }
      - { id: deep, skill: tdd, next: split }
      - { id: split, skill: review, afterwards: Tell the team }
`;
        const { files, repo } = memoryRepo({
          [file("a")]: JSON.stringify({ workflow: "feature", startedAt: "2026-12-01T00:00:00Z", steps: { grill: "done", split: "in progress" }, paths: { grill: "split" } }),
        });
        const { send, startSkill, linkSession, steps } = await open(repo, { defaultSkillPack: manifest, translate: (message) => message });
        await send({ type: "selectRun", runId: "a" });
        linkSession();
        expect(steps()).toMatchObject({ split: "in progress" });
        await startSkill("tdd", "user");
        expect(parse(files[file("a")]).steps).toEqual({ grill: "done", quick: "in progress" });
      });
    });

    test("one that went straight to the code only says that it is finished", async () => {
      const { click, shown } = await openSaved("new-feature", { grill: "done", implement: "done", pr: "done", retro: "in progress" }, { grill: "implement" });
      await click("Mark Done");
      expect(shown().hint).toBe("This Workflow Run is finished");
    });

    test("a Step from an earlier round of a loop isn't taken for the last one", async () => {
      const loopPack = pack
        .replace("{ id: prototype, skill: prototype, next: build }", "{ id: build, skill: tdd, afterwards: Tell the team }")
        .replace("{ id: build, skill: tdd }", "{ id: prototype, skill: prototype, next: grill }");
      const { repo } = memoryRepo();
      const { send, click, steps, shown } = await open(repo, { defaultSkillPack: loopPack, allowLoops: true, translate: (message, ...args) => message.replace("{0}", String(args[0])) });
      await send({ type: "startRun", workflowId: "feature", ticket: "" });
      for (const label of ["Mark Done", "Needs a prototype", "Mark Done", "Mark Done", "Design is clear", "Mark Done"]) await click(label);
      expect(steps()).toEqual({ grill: "done", prototype: "done", build: "done" });
      expect(shown().hint).toBe("This Workflow Run is finished. Tell the team");
    });

    describe("but were already past them", () => {
      const before = { grill: "done", spec: "done", tickets: "done" };

      test("keep their progress and can be finished", async () => {
        const { core, click, shown, steps, list } = await openSaved("new-feature", { ...before, implement: "in progress" }, { grill: "spec" });
        expect(steps()).toEqual({ ...before, prototype: undefined, implement: "in progress", pr: undefined, retro: undefined });
        await vi.waitFor(() => expect(list()).toBe(`- ✅ Clarify the idea
- ✅ Write the spec
- ✅ Split into tickets
- ▶️ **Write the code**
- ⬜ Write the pull request
- ⬜ Learn from the session`));

        for (let i = 0; i < 3; i++) await click("Mark Done");

        expect(core.listRuns()).toMatchObject([{ state: "finished" }]);
        expect(steps()).toEqual({ ...before, prototype: undefined, implement: "done", pr: "done", retro: "done" });
        expect(shown().hint).toBe("This Workflow Run is finished");
      });

      test("keep it too when an earlier Step's Skill is started again", async () => {
        const { startSkill, saved } = await openSaved("new-feature", { ...before, implement: "done", pr: "in progress" }, { grill: "spec" });
        await startSkill("mattpocock-skills:implement", "user");
        expect(saved()).toMatchObject({ steps: { ...before, implement: "in progress" }, paths: { grill: "spec" } });
        expect(saved().steps).not.toHaveProperty("pr");
      });
    });
  });

  test("are still listed when the Skill Pack can't be loaded", async () => {
    const { repo } = memoryRepo({ [file("a")]: older });
    const { core } = await open(repo, { defaultSkillPack: "" });
    expect(core.listRuns()).toMatchObject([{ id: "a", title: "a", status: "Can't be opened" }]);
  });
});

describe("Deleting a Workflow Run", () => {
  const review = ".skill-relay/runs/r.yaml";
  const reviewRun = "workflow: review\nstartedAt: 2026-12-01T10:00:00.000Z\nsteps: { review: in progress }";

  test("removes its file and takes it off the list, and leaves the others", async () => {
    const { files, repo } = memoryRepo({ [review]: reviewRun });
    const { core, send } = await open(repo);
    await send({ type: "startRun", workflowId: "feature", ticket: "" });
    const [{ id }] = core.listRuns();

    await core.deleteRun(id);

    expect(Object.keys(savedFiles(files))).toEqual([review]);
    expect(core.listRuns().map(({ id }) => id)).toEqual(["r"]);
  });

  test("a view that shows it goes back to its Workflow", async () => {
    const { repo } = memoryRepo({ [review]: reviewRun });
    const { core, send, shown } = await open(repo);
    await send({ type: "selectRun", runId: "r" });
    await core.deleteRun("r");
    expect(shown().run).toBeUndefined();
    expect(shown().start).toBeDefined();
    expect(shown().graph.workflowId).toBe("review");
  });

  test("works for one that can't be opened", async () => {
    const { files, repo } = memoryRepo({ [review]: "workflow: [" });
    const { core } = await open(repo);
    await core.deleteRun("r");
    expect(files).not.toHaveProperty([review]);
    expect(core.listRuns()).toEqual([]);
  });

  test("one that is already gone is no problem", async () => {
    const { files, repo } = memoryRepo({ [review]: reviewRun });
    repo.delete = async () => {
      throw new Error("No such file");
    };
    const { core } = await open(repo);
    delete files[review];
    await core.deleteRun("r");
    expect(core.listRuns()).toEqual([]);
  });

  test("the Agent going on doesn't bring it back", async () => {
    const { files, repo } = memoryRepo();
    const { core, send, startSkill, agentErrors } = await open(repo);
    await send({ type: "startRun", workflowId: "feature", ticket: "" });
    await core.deleteRun(core.listRuns()[0].id);
    await startSkill("tdd");
    expect(savedFiles(files)).toEqual({});
    expect(agentErrors).toEqual([]);
  });

  test("stays listed when its file can't be deleted", async () => {
    const { repo } = memoryRepo({ [review]: reviewRun });
    repo.delete = async () => {
      throw new Error("Access denied");
    };
    const { core } = await open(repo);
    await expect(core.deleteRun("r")).rejects.toThrow("Access denied");
    expect(core.listRuns()).toHaveLength(1);
  });
});

describe("Telling that a Workflow Run is finished", () => {
  const following = async (repo: RepoFiles) => {
    const vscode = await open(repo);
    const finished: string[] = [];
    vscode.core.onRunFinished(({ title, ticket }) => finished.push(`${title} ${ticket}`));
    return { ...vscode, finished };
  };

  test.each(["Mark Done", "Skip"])("happens once, when the user clicks %j on its last Step", async (label) => {
    const { repo } = memoryRepo();
    const { send, click, shown, finished } = await following(repo);
    await send({ type: "startRun", workflowId: "feature", ticket: "4" });
    await click("Mark Done");
    await click("Design is clear");
    expect(finished).toEqual([]);

    const last = shown().graph.nodes.flatMap(({ actions }) => actions ?? []).find((action) => action.label === label)!;
    await Promise.all([send(last.message), send(last.message)]);
    expect(finished).toEqual(["New feature #4"]);
  });

  test("doesn't happen for one that was finished before, or elsewhere", async () => {
    const path = ".skill-relay/runs/r.yaml";
    const { files, repo } = memoryRepo({ [path]: "workflow: review\nstartedAt: 2026-12-01T10:00:00.000Z\nsteps: { review: in progress }" });
    const { core, send, finished } = await following(repo);
    files[path] = files[path].replace("in progress", "done");
    await core.loadRuns();
    await send({ type: "selectRun", runId: "r" });
    expect(finished).toEqual([]);
  });

  test("doesn't happen when the last Step can't be saved", async () => {
    const { repo } = memoryRepo();
    const { send, click, finished } = await following(repo);
    await send({ type: "startRun", workflowId: "review", ticket: "" });
    repo.write = async () => {
      throw new Error("Disk full");
    };
    await expect(click("Mark Done")).rejects.toThrow("Disk full");
    expect(finished).toEqual([]);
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
    expect(Object.keys(savedFiles(files))).toEqual([".gitignore", runPath]);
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

describe("Detecting the current Step from the Agent's session", () => {
  const longPack = `
namespace: team
skills: [grill, prototype, tdd, review, pr]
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
      - { id: build, skill: tdd, next: review }
      - { id: review, skill: review, next: pr }
      - { id: pr, skill: pr }
setupChecks: []
questionRound: { question: '(?<number>)(?<title>)', recommendation: r }
`;
  /** Opens a repo with a Run whose Steps are in these states. */
  const openAt = async (steps: object, paths?: object, manifest = longPack) => {
    const { files, repo } = memoryRepo({
      [runPath]: JSON.stringify({ workflow: "feature", startedAt: "2026-12-22T14:30:05Z", steps, paths }),
    });
    const opened = await open(repo, { defaultSkillPack: manifest, allowLoops: manifest !== longPack });
    await opened.send({ type: "selectRun", runId: "2026-12-22-143005-feature" });
    opened.linkSession();
    return { ...opened, files, saved: () => parse(files[runPath]) };
  };
  const building = [{ grill: "done", build: "in progress" }, { grill: "build" }] as const;

  test("starting the next Step's Skill finishes the current Step and moves there", async () => {
    const { startSkill, steps, saved } = await openAt(...building);
    await startSkill("team:review");
    expect(steps()).toMatchObject({ grill: "done", build: "done", review: "in progress" });
    expect(saved().steps).toEqual({ grill: "done", build: "done", review: "in progress" });
  });

  test.each(["tdd", "unknown", "someone-else:review"])("starting %j changes nothing while tdd is in progress", async (skill) => {
    const { startSkill, files } = await openAt(...building);
    const before = files[runPath];
    await startSkill(skill);
    expect(files[runPath]).toBe(before);
  });

  test("the pack's Skills are also recognised without their namespace", async () => {
    const { startSkill, steps } = await openAt(...building);
    await startSkill("review");
    expect(steps()).toMatchObject({ review: "in progress" });
  });

  test("Steps jumped over count as skipped", async () => {
    const { startSkill, saved } = await openAt(...building);
    await startSkill("pr");
    expect(saved().steps).toEqual({ grill: "done", build: "done", review: "skipped", pr: "in progress" });
  });

  test("at a branch, a Skill the Agent starts finishes the Step but leaves the path to the user", async () => {
    const { startSkill, steps, actions, click } = await openAt({ grill: "in progress" });
    await startSkill("prototype");
    expect(steps()).toMatchObject({ grill: "done", prototype: undefined, build: undefined });
    expect(actions()).toEqual(["Needs a prototype", "Design is clear"]);

    await startSkill("prototype");
    expect(steps()).toMatchObject({ grill: "done", prototype: undefined });

    await click("Needs a prototype");
    expect(steps()).toMatchObject({ prototype: "in progress" });
  });

  test("Skills the Agent starts while the path is still to choose count once it is chosen", async () => {
    const { startSkill, click, saved } = await openAt({ grill: "in progress" });
    for (const skill of ["tdd", "review", "pr"]) await startSkill(skill);
    expect(saved().steps).toEqual({ grill: "done" });
    await click("Design is clear");
    expect(saved().steps).toEqual({ grill: "done", build: "done", review: "done", pr: "in progress" });
  });

  test("a Skill the Agent started doesn't overrule the path the user then chooses", async () => {
    const { startSkill, click, saved } = await openAt({ grill: "in progress" });
    await startSkill("prototype");
    await click("Design is clear");
    expect(saved()).toMatchObject({ steps: { grill: "done", build: "in progress" }, paths: { grill: "build" } });
  });

  test("a Skill the user starts chooses the path that leads to it", async () => {
    const { startSkill, saved } = await openAt({ grill: "in progress" });
    await startSkill("prototype", "user");
    expect(saved()).toMatchObject({ steps: { grill: "done", prototype: "in progress" }, paths: { grill: "prototype" } });
  });

  test("starting an earlier Step's Skill again goes back to it, and the Steps after it start over", async () => {
    const { startSkill, saved, click, steps } = await openAt(
      { grill: "done", build: "skipped", review: "in progress" },
      { grill: "build" },
    );
    await startSkill("tdd");
    expect(saved()).toMatchObject({ steps: { grill: "done", build: "in progress" }, paths: { grill: "build" } });
    expect(saved().steps).not.toHaveProperty("review");

    await click("Mark Done");
    expect(steps()).toMatchObject({ build: "done", review: "in progress" });
  });

  test("going back to a branch asks for its path again", async () => {
    const { startSkill, saved, actions, click } = await openAt(...building);
    await startSkill("grill");
    expect(saved()).toMatchObject({ steps: { grill: "in progress" }, paths: {} });
    await click("Mark Done");
    expect(actions()).toEqual(["Needs a prototype", "Design is clear"]);
  });

  test("only the user can switch to the path not taken", async () => {
    const { startSkill, saved } = await openAt(...building);
    await startSkill("prototype", "agent");
    expect(saved()).toMatchObject({ steps: { build: "in progress" }, paths: { grill: "build" } });

    await startSkill("prototype", "user");
    expect(saved().steps).toEqual({ grill: "done", prototype: "in progress" });
    expect(saved().paths).toEqual({ grill: "prototype" });
  });

  test("in a loop, a branch passed before asks for its path again", async () => {
    const looping = longPack.replace(
      "skill: review, next: pr }",
      "skill: review, next: [{ step: build, when: Bug is fixed }, { step: pr, when: Fits in one session }] }",
    );
    const { startSkill, steps, actions } = await openAt(
      { grill: "done", build: "in progress", review: "done" },
      { grill: "build", review: "build" },
      looping,
    );
    await startSkill("pr");
    expect(steps()).toMatchObject({ build: "done", review: "done", pr: undefined });
    expect(actions()).toEqual(["Bug is fixed", "Fits in one session"]);
  });

  test("marking a Step done or skipping it still works after a detected move", async () => {
    const { startSkill, click, steps } = await openAt(...building);
    await startSkill("review");
    await click("Skip");
    expect(steps()).toMatchObject({ review: "skipped", pr: "in progress" });
  });

  test("a finished Run stays finished", async () => {
    const { startSkill, steps } = await openAt({ grill: "done", build: "done", review: "done", pr: "done" }, { grill: "build" });
    await startSkill("tdd", "user");
    expect(steps()).toMatchObject({ build: "done", pr: "done" });
  });

  test("a Run just started is followed, even while the user looks at a Workflow or a finished Run", async () => {
    const finished = ".skill-relay/runs/old.yaml";
    const { files, repo } = memoryRepo({
      [finished]: JSON.stringify({ workflow: "review", startedAt: "2026-12-01T00:00:00Z", steps: { review: "done" } }),
    });
    const { send, startSkill, core } = await open(repo);
    await send({ type: "startRun", workflowId: "feature", ticket: "" });
    await send({ type: "selectRun", runId: "old" });
    await startSkill("prototype", "user");
    await send({ type: "selectWorkflow", workflowId: "review" });
    await startSkill("tdd");

    expect(parse(files[runPath]).steps).toEqual({ grill: "done", prototype: "done", build: "in progress" });
    expect(parse(files[finished]).steps).toEqual({ review: "done" });
    expect(core.listRuns()[0]).toMatchObject({ status: "tdd" });
  });

  test("a Step with a title goes by it in the list of Runs and in the hint", async () => {
    const manifest = longPack.replace("        skill: grill\n", "        skill: grill\n        title: Clarify the idea\n");
    const { core, send, state } = await openAt({ grill: "in progress" }, undefined, manifest);
    expect(core.listRuns()[0]).toMatchObject({ status: "Clarify the idea" });
    await send({ type: "finishStep", runId: core.listRuns()[0].id, stepId: "grill", state: "done" });
    expect(state()).toMatchObject({ hint: "Choose the path to take after Clarify the idea" });
  });

  test("no Run moves until the user starts or opens one", async () => {
    const { files, repo } = memoryRepo({
      [runPath]: JSON.stringify({ workflow: "feature", startedAt: "2026-12-22T14:30:05Z", steps: { grill: "in progress" } }),
    });
    const { startSkill } = await open(repo);
    await startSkill("prototype", "user");
    expect(parse(files[runPath]).steps).toEqual({ grill: "in progress" });
  });

  test("a move that can't be saved is reported", async () => {
    const { repo } = memoryRepo();
    const { send, startSkill, agentErrors } = await open(repo);
    await send({ type: "startRun", workflowId: "feature", ticket: "" });
    repo.write = () => Promise.reject(new Error("disk full"));
    await startSkill("prototype", "user");
    expect(agentErrors).toEqual([new Error("disk full")]);
  });

  test("nothing moves once the Agent is no longer followed", async () => {
    const { startSkill, stopFollowing, steps } = await openAt(...building);
    stopFollowing();
    await startSkill("review");
    expect(steps()).toMatchObject({ build: "in progress" });
  });
});
