import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { parse } from "yaml";
import { createCore, type AgentAdapter, type CoreDeps, type ToView } from "./index";

const fakeAdapter = (): AgentAdapter => ({ name: "Fake Agent" });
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
  const core = createCore({ adapter: fakeAdapter(), translate, defaultSkillPack: manifest });
  const posted: ToView[] = [];
  const view = core.attachView({ post: (message) => posted.push(message) });
  view.receive({ type: "ready" });
  return { view, posted, state: () => posted[posted.length - 1].state };
}

describe("Workflow graph", () => {
  test("a view that reports ready receives the Workflow list and the first Workflow's graph", () => {
    const { posted } = openView(packWithTwoWorkflows);

    expect(posted).toEqual([
      {
        type: "state",
        state: {
          kind: "workflows",
          workflows: [
            { id: "feature", title: "New feature" },
            { id: "review", title: "PR review" },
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
      workflows: [{ title: "Nouvelle fonctionnalité" }, { title: "PR review" }],
      graph: {
        title: "Nouvelle fonctionnalité",
        edges: [{ label: "Needs a prototype" }, { label: "La conception est claire" }, {}],
      },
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

  test("every missing section is reported at once", () => {
    expect(errorsFor("{}")).toEqual([
      '"skills" must be a non-empty list',
      '"workflows" must be a non-empty list',
      '"setupChecks" must be a list',
      '"questionRound" must be a mapping',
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
    ["a Step that leads back to an earlier one", "skill: tdd }", "skill: tdd, next: grill }", ['"workflows[0].steps": the Steps must not loop: grill → prototype → build → grill']],
    ["a Step nothing leads to", "skill: review }", "skill: review }\n      - { id: lost, skill: tdd }", ['"workflows[1].steps[1]": no path leads to the Step "lost"']],
    ["a Setup Check that checks nothing", ", fileExists: docs/tracker.md", "", ['"setupChecks[0]" must have either "fileExists" or "heading" with "inAnyOf"']],
    ["a Setup Check that checks two things", "fileExists: docs/tracker.md", "fileExists: x, heading: y, inAnyOf: [z]", ['"setupChecks[0]" must have either "fileExists" or "heading" with "inAnyOf"']],
    ["a misspelt key", "skill: review }", "skill: review, nxt: x }", ['"workflows[1].steps[0]": unknown key "nxt"']],
    ["an unknown section", "skills:", "name: x\nskills:", ['"manifest": unknown key "name"']],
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

describe("Default Skill Pack", () => {
  const manifest = readFileSync("skill-packs/default.yaml", "utf8");

  test("offers the four Default Workflows", () => {
    expect(openView(manifest).state()).toMatchObject({
      kind: "workflows",
      workflows: [{ title: "New feature" }, { title: "Bug fix" }, { title: "Refactor" }, { title: "PR review" }],
    });
  });

  test("New feature branches after the grilling: prototype first, or straight to tdd", () => {
    expect(openView(manifest).state()).toMatchObject({
      graph: {
        nodes: ["grill-with-docs", "prototype", "tdd", "code-review", "pr"].map((skill) => ({ skill })),
        edges: [
          { from: "grill", to: "prototype", label: expect.any(String) },
          { from: "grill", to: "tdd", label: expect.any(String) },
          { from: "prototype", to: "tdd" },
          { from: "tdd", to: "code-review" },
          { from: "code-review", to: "pr" },
        ],
      },
    });
  });

  test("every user-facing text of the pack is in the translation bundle", () => {
    const missing = new Set<string>();
    const { view, state } = openView(manifest, (message) => {
      if (!(message in l10nBundle)) missing.add(message);
      return message;
    });
    const shown = state();
    if (shown.kind !== "workflows") throw new Error("The Default Skill Pack is invalid");
    for (const { id } of shown.workflows) view.receive({ type: "selectWorkflow", workflowId: id });
    for (const { title } of parse(manifest).setupChecks) {
      if (!(title in l10nBundle)) missing.add(title);
    }
    expect([...missing]).toEqual([]);
  });
});
