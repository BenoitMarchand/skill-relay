import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { parse } from "yaml";
import { createCore, type AgentAdapter, type CoreDeps, type ToView } from "./index";

/** Installed Skills are given as `name` or `namespace:name`. */
const fakeAdapter = (installed: string[] = []): AgentAdapter => ({
  name: "Fake Agent",
  findVersion: async () => undefined,
  followSession: () => () => {},
  sendAnswers: async () => "session",
  startSkill: async () => ({ session: "s1" }),
  launch: async () => ({ session: "s1" }),
  continueSession: async (session) => ({ session }),
  startNew: async () => ({ session: "new" }),
  ask: async () => "session",
  install: async () => {},
  commandOf: ({ name }) => `/${name}`,
  listSkills: async () =>
    installed.map((skill) => {
      const [name, namespace] = skill.split(":").reverse();
      return { namespace, name };
    }),
});
/** Fills in `{0}`-style placeholders, like VS Code's l10n does, without translating. */
const untranslated: CoreDeps["translate"] = (message, ...args) =>
  message.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)]));

const l10nBundle: Record<string, string> = JSON.parse(readFileSync("l10n/bundle.l10n.json", "utf8"));

const packWithTwoWorkflows = `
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
setupChecks:
  - { id: tracker, title: Tracker chosen, fileExists: docs/tracker.md }
questionRound:
  question: '^Q(?<number>\\d+): (?<title>.+)$'
  recommendation: '^=>'
`;

function openView(manifest: string, translate: CoreDeps["translate"] = untranslated) {
  const core = createCore({ adapter: fakeAdapter(), translate, defaultSkillPack: manifest, allowLoops: false, keepRunsOutOfGit: false });
  const posted: ToView[] = [];
  const view = core.attachView({ post: (message) => posted.push(message) });
  view.receive({ type: "ready" });
  return { core, view, posted, state: () => posted[posted.length - 1].state };
}

describe("Workflow graph", () => {
  test("a view that reports ready receives the Workflow list and the first Workflow's graph", () => {
    const { posted } = openView(packWithTwoWorkflows);

    expect(posted).toEqual([
      {
        type: "state",
        state: {
          kind: "workflows",
          packs: [
            {
              title: "Default Skill Pack",
              workflows: [
                { id: "feature", title: "New feature" },
                { id: "review", title: "PR review" },
              ],
            },
          ],
          graph: {
            workflowId: "feature",
            title: "New feature",
            nodes: [
              { id: "grill", skill: "grill", column: 0, row: 0 },
              { id: "prototype", skill: "prototype", column: 1, row: -0.5 },
              { id: "build", skill: "tdd", column: 2, row: 0 },
            ],
            edges: [
              { from: "grill", to: "prototype", label: "Needs a prototype", via: [] },
              // Passes below the prototype instead of behind it.
              { from: "grill", to: "build", label: "Design is clear", via: [{ column: 1, row: 0.5 }] },
              { from: "prototype", to: "build", via: [] },
            ],
          },
          hint: "Open a folder to start a Workflow Run",
        },
      },
    ]);
  });

  test("a path that skips Steps never runs behind one of them", () => {
    const { state } = openView(`
skills: [s]
workflows:
  - id: w
    title: Three paths
    steps:
      - id: a
        skill: s
        next: [{ step: b, when: x }, { step: c, when: y }, { step: d, when: z }]
      - { id: b, skill: s, next: d }
      - { id: c, skill: s, next: d }
      - { id: d, skill: s }
setupChecks: []
questionRound: { question: '(?<number>)(?<title>)', recommendation: r }
`);

    expect(state()).toMatchObject({
      graph: {
        nodes: [
          { id: "a", column: 0, row: 0 },
          { id: "b", column: 1, row: -1 },
          { id: "c", column: 1, row: 0 },
          { id: "d", column: 2, row: 0 },
        ],
        edges: [{ via: [] }, { via: [] }, { to: "d", via: [{ column: 1, row: 1 }] }, {}, {}],
      },
    });
  });

  test("choosing a Workflow shows its graph", () => {
    const { view, posted, state } = openView(packWithTwoWorkflows);

    view.receive({ type: "selectWorkflow", workflowId: "review" });

    expect(posted).toHaveLength(2);
    expect(state()).toMatchObject({
      graph: { workflowId: "review", title: "PR review", nodes: [{ id: "review", skill: "review" }], edges: [] },
    });
  });

  test("the chosen Workflow is still shown when the view reloads", () => {
    const { view, state } = openView(packWithTwoWorkflows);

    view.receive({ type: "selectWorkflow", workflowId: "review" });
    view.receive({ type: "ready" });

    expect(state()).toMatchObject({ graph: { workflowId: "review" } });
  });

  test("choosing a Workflow that doesn't exist keeps the current one", () => {
    const { view, state } = openView(packWithTwoWorkflows);

    view.receive({ type: "selectWorkflow", workflowId: "nope" });

    expect(state()).toMatchObject({ graph: { workflowId: "feature" } });
  });

  test("Workflow titles and branch labels reach the view translated", () => {
    const french: Record<string, string> = {
      "New feature": "Nouvelle fonctionnalité",
      "Design is clear": "La conception est claire",
    };
    const { state } = openView(packWithTwoWorkflows, (message) => french[message] ?? message);

    expect(state()).toMatchObject({
      packs: [{ workflows: [{ title: "Nouvelle fonctionnalité" }, { title: "PR review" }] }],
      graph: {
        title: "Nouvelle fonctionnalité",
        edges: [{ label: "Needs a prototype" }, { label: "La conception est claire" }, {}],
      },
    });
  });
});

describe("Step titles and descriptions", () => {
  const described = packWithTwoWorkflows.replace(
    "{ id: review, skill: review }",
    "{ id: review, skill: review, title: Check the code, description: Claude looks for mistakes }",
  );

  test("are shown along with the Skill, translated", () => {
    const french: Record<string, string> = {
      "Check the code": "Vérifier le code",
      "Claude looks for mistakes": "Claude cherche les erreurs",
    };
    const { view, state } = openView(described, (message) => french[message] ?? message);

    view.receive({ type: "selectWorkflow", workflowId: "review" });

    expect(state()).toMatchObject({
      graph: { nodes: [{ skill: "review", title: "Vérifier le code", description: "Claude cherche les erreurs" }] },
    });
  });

  test("each one is optional", () => {
    const { view, state } = openView(described.replace(", description: Claude looks for mistakes", ""));

    view.receive({ type: "selectWorkflow", workflowId: "review" });

    expect(state()).toMatchObject({
      graph: { nodes: [{ id: "review", skill: "review", title: "Check the code", column: 0, row: 0 }] },
    });
  });
});

describe("Invalid Skill Pack manifest", () => {
  const errorsFor = (manifest: string) => {
    const state = openView(manifest, (message, ...args) => {
      expect(l10nBundle).toHaveProperty([message]);
      return untranslated(message, ...args);
    }).state();
    if (state.kind !== "error") throw new Error("Expected the manifest to be rejected");
    expect(state.title).toBe("The Default Skill Pack can't be loaded");
    return state.details;
  };
  /** The valid manifest with one piece of text swapped. */
  const broken = (from: string, to: string) => {
    expect(packWithTwoWorkflows).toContain(from);
    return packWithTwoWorkflows.replace(from, to);
  };

  test("broken YAML is reported with its position", () => {
    const [error] = errorsFor("skills: [grill\nworkflows: []");
    expect(error).toMatch(/^Invalid YAML: .*line 2/s);
  });

  test("YAML that can't be resolved is reported", () => {
    expect(errorsFor("skills: *missing")[0]).toMatch(/^Invalid YAML: /);
  });

  test.each([["empty", ""], ["plain text", "hello"], ["a list", "- a"]])("a manifest that is %s is reported", (_, yaml) => {
    expect(errorsFor(yaml)).toEqual(["The manifest must be a mapping"]);
  });

  test("every missing section is reported at once, save the optional ones", () => {
    expect(errorsFor("{}")).toEqual([
      '"skills" must be a non-empty list',
      '"workflows" must be a non-empty list',
    ]);
  });

  test.each([
    ["a Skill that isn't text", "[grill,", "[42,", ['"skills[0]" must be non-empty text', '"workflows[0].steps[0].skill": the Skill "grill" is not listed in "skills"']],
    ["a Workflow without a title", "    title: PR review\n", "", ['"workflows[1].title" must be non-empty text']],
    ["a Workflow without Steps", "      - { id: review, skill: review }", "      []", ['"workflows[1].steps" must be a non-empty list']],
    ["two Workflows with the same id", "- id: review", "- id: feature", ['"workflows[1].id": "feature" is already used']],
    ["two Steps with the same id", "{ id: build,", "{ id: prototype,", [
      '"workflows[0].steps[2].id": "prototype" is already used',
      '"workflows[0].steps[0].next[1].step": there is no Step "build" in this Workflow',
      '"workflows[0].steps[1].next": there is no Step "build" in this Workflow',
    ]],
    ["a Step using an undeclared Skill", "skill: tdd", "skill: ttd", ['"workflows[0].steps[2].skill": the Skill "ttd" is not listed in "skills"']],
    ["a next Step that doesn't exist", "next: build", "next: biuld", ['"workflows[0].steps[1].next": there is no Step "biuld" in this Workflow']],
    ["a next of the wrong type", "next: build", "next: 3", ['"workflows[0].steps[1].next" must be a Step id or a list of paths']],
    ["an unlabelled branch path", ", when: Design is clear", "", ['"workflows[0].steps[0].next[1].when" must be non-empty text']],
    ["two branch paths to the same Step", "step: build", "step: prototype", [
      '"workflows[0].steps[0].next[1].step": "prototype" is already used',
    ]],
    ["a Step that leads back to an earlier one", "skill: tdd }", "skill: tdd, next: grill }", [
      '"workflows[0].steps": the Steps loop: grill → prototype → build → grill. The "Allow Loops" setting permits this.',
    ]],
    ["a Step nothing leads to", "skill: review }", "skill: review }\n      - { id: lost, skill: tdd }", ['"workflows[1].steps[1]": no path leads to the Step "lost"']],
    ["a Setup Check that checks nothing", ", fileExists: docs/tracker.md", "", ['"setupChecks[0]" must have either "fileExists" or "heading" with "inAnyOf"']],
    ["a Setup Check that checks two things", "fileExists: docs/tracker.md", "fileExists: x, heading: y, inAnyOf: [z]", ['"setupChecks[0]" must have either "fileExists" or "heading" with "inAnyOf"']],
    ["Setup Checks that aren't a list", "  - { id: tracker, title: Tracker chosen, fileExists: docs/tracker.md }", "  tracker: x", ['"setupChecks" must be a list']],
    ["a misspelt key", "skill: review }", "skill: review, nxt: x }", ['"workflows[1].steps[0]": unknown key "nxt"']],
    ["a Step title that isn't text", "skill: review }", "skill: review, title: 4 }", ['"workflows[1].steps[0].title" must be non-empty text']],
    ["an empty Step description", "skill: review }", "skill: review, description: '' }", ['"workflows[1].steps[0].description" must be non-empty text']],
    ["an install page that isn't a web address", "skills:", "installUrl: 'file:///x'\nskills:", ['"installUrl" must be an https address']],
    ["an unknown section", "skills:", "name: x\nskills:", ['"manifest": unknown key "name"']],
    ["a setup Skill that isn't listed", "setupChecks:", "setupSkill: other\nsetupChecks:", ['"setupSkill": the Skill "other" is not listed in "skills"']],
    ["a heading Setup Check without files", "fileExists: docs/tracker.md", "heading: '## Setup'", ['"setupChecks[0].inAnyOf" must be a non-empty list']],
    ["a question pattern without its named groups", "'^Q(?<number>\\d+): (?<title>.+)$'", "'^Q'", [
      '"questionRound.question" must have a named group "number"',
      '"questionRound.question" must have a named group "title"',
    ]],
  ])("%s is reported", (_, from, to, errors) => {
    expect(errorsFor(broken(from, to))).toEqual(errors);
  });

  test("a pattern that isn't a regular expression is reported", () => {
    const [error, ...others] = errorsFor(broken("'^=>'", "'(=>'"));
    expect(error).toMatch(/^"questionRound.recommendation" is not a valid regular expression: /);
    expect(others).toEqual([]);
  });

  test("choosing a Workflow while the pack is broken still shows the error", () => {
    const { view, state } = openView("");
    view.receive({ type: "selectWorkflow", workflowId: "feature" });
    expect(state().kind).toBe("error");
  });
});

describe("Loops", () => {
  const looping = packWithTwoWorkflows.replace("skill: tdd }", "skill: tdd, next: [{ step: grill, when: Again }] }");

  test("once allowed, a path back runs along a free row below every Step", () => {
    const { core, state } = openView(looping);
    expect(state().kind).toBe("error");

    core.setAllowLoops(true);

    expect(state()).toMatchObject({
      kind: "workflows",
      graph: {
        nodes: [{ id: "grill", column: 0 }, { id: "prototype", column: 1 }, { id: "build", column: 2 }],
        edges: [{}, {}, {}, { from: "build", to: "grill", label: "Again", via: [], loopRow: 1.5 }],
      },
    });
  });

  test("a Step may lead back to itself", () => {
    const { core, state } = openView(packWithTwoWorkflows.replace("skill: tdd }", "skill: tdd, next: build }"));
    core.setAllowLoops(true);
    expect(state()).toMatchObject({ graph: { edges: [{}, {}, {}, { from: "build", to: "build", loopRow: 1.5 }] } });
  });

  test("changing the setting keeps the chosen Workflow, and no longer reaches a closed view", () => {
    const { core, view, posted, state } = openView(packWithTwoWorkflows);
    view.receive({ type: "selectWorkflow", workflowId: "review" });

    core.setAllowLoops(true);
    expect(posted).toHaveLength(3);
    expect(state()).toMatchObject({ graph: { workflowId: "review" } });

    view.detach();
    core.setAllowLoops(false);
    expect(posted).toHaveLength(3);
  });
});

describe("Missing Skills", () => {
  const pack = `namespace: pack\ninstallUrl: https://example.com/install\n${packWithTwoWorkflows}`;
  const missing = (installed: string[], manifest = pack) =>
    createCore({
      adapter: fakeAdapter(installed),
      translate: untranslated,
      defaultSkillPack: manifest,
      allowLoops: false,
      keepRunsOutOfGit: false,
    }).findMissingSkills();

  test("nothing is reported when every Skill is installed, with or without the pack's namespace", async () => {
    expect(await missing(["pack:grill", "pack:prototype", "tdd", "review"])).toBeUndefined();
  });

  test("Skills that aren't installed are reported with where to get them", async () => {
    expect(await missing(["pack:grill", "tdd"])).toEqual({
      message: "The Default Skill Pack needs Skills that are not installed in Fake Agent: prototype, review",
      installUrl: "https://example.com/install",
    });
  });

  test("a Skill of the same name from another namespace doesn't count", async () => {
    expect(await missing(["pack:grill", "pack:prototype", "pack:tdd", "other:review"])).toMatchObject({
      message: expect.stringMatching(/: review$/),
    });
  });

  test("nothing is reported for a pack that can't be loaded", async () => {
    expect(await missing([], "")).toBeUndefined();
  });
});

describe("Default Skill Pack", () => {
  const manifest = readFileSync("skill-packs/default.yaml", "utf8");

  /** The Skills of each Workflow, and the paths between its Steps. */
  const shapeOf = (workflowId: string) => {
    const { view, state } = openView(manifest);
    view.receive({ type: "selectWorkflow", workflowId });
    const shown = state();
    if (shown.kind !== "workflows") throw new Error("The Default Skill Pack is invalid");
    expect(shown.graph.workflowId).toBe(workflowId);
    return {
      skills: shown.graph.nodes.map(({ skill }) => skill),
      paths: shown.graph.edges.map(({ from, to }) => `${from} → ${to}`),
    };
  };

  test("offers the Default Workflows", () => {
    expect(openView(manifest).state()).toMatchObject({
      kind: "workflows",
      packs: [
        {
          workflows: [
            { title: "New feature" },
            { title: "Build a ticket" },
            { title: "Bug fix" },
            { title: "Refactor" },
            { title: "PR review" },
          ],
        },
      ],
    });
  });

  test("looks for its Skills in the mattpocock-skills plugin", async () => {
    const skills: string[] = parse(manifest).skills;
    const core = createCore({
      adapter: fakeAdapter(skills.map((skill) => `mattpocock-skills:${skill}`)),
      translate: untranslated,
      defaultSkillPack: manifest,
      allowLoops: false,
      keepRunsOutOfGit: false,
    });
    expect(await core.findMissingSkills()).toBeUndefined();
  });

  const mainFlow = ["grill-with-docs", "prototype", "to-spec", "to-tickets", "implement", "pr", "retro"];
  const mainPaths = [
    "grill → prototype",
    "grill → spec",
    "grill → implement",
    "prototype → spec",
    "prototype → implement",
    "spec → tickets",
    "tickets → implement",
    "implement → pr",
    "pr → retro",
  ];

  test("New feature goes through a spec and tickets when the work is too big for one session", () => {
    expect(shapeOf("new-feature")).toEqual({ skills: mainFlow, paths: mainPaths });
  });

  test("Build a ticket goes straight to the code", () => {
    expect(shapeOf("build-ticket")).toEqual({
      skills: ["implement", "pr", "retro"],
      paths: ["implement → pr", "pr → retro"],
    });
  });

  test("Bug fix improves the architecture first when the code is too hard to test", () => {
    expect(shapeOf("bug-fix")).toEqual({
      skills: ["diagnosing-bugs", "improve-codebase-architecture", "tdd", "code-review", "pr", "retro"],
      paths: [
        "diagnose → improve-architecture",
        "diagnose → code-review",
        "improve-architecture → tdd",
        "tdd → code-review",
        "code-review → pr",
        "pr → retro",
      ],
    });
  });

  test("Refactor finds an improvement, then goes on like New feature", () => {
    expect(shapeOf("refactor")).toEqual({
      skills: ["improve-codebase-architecture", ...mainFlow],
      paths: ["find-improvement → grill", ...mainPaths],
    });
  });

  test("PR review is only a review", () => {
    expect(shapeOf("pr-review")).toEqual({ skills: ["code-review"], paths: [] });
  });

  test("every Step has a title and a description", () => {
    const { workflows } = parse(manifest) as { workflows: { id: string; steps: object[] }[] };
    for (const step of workflows.flatMap(({ steps }) => steps)) {
      expect(step).toMatchObject({ title: expect.any(String), description: expect.any(String) });
    }
  });

  test("every user-facing text of the pack is in the translation bundle", () => {
    const missing = new Set<string>();
    const { view, state } = openView(manifest, (message) => {
      if (!(message in l10nBundle)) missing.add(message);
      return message;
    });
    const shown = state();
    if (shown.kind !== "workflows") throw new Error("The Default Skill Pack is invalid");
    for (const { id } of shown.packs[0].workflows) view.receive({ type: "selectWorkflow", workflowId: id });
    for (const { title } of parse(manifest).setupChecks) {
      if (!(title in l10nBundle)) missing.add(title);
    }
    expect([...missing]).toEqual([]);
  });
});
