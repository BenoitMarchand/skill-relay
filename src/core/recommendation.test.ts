import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { parse } from "yaml";
import { createCore, type AgentEvent, type AgentInstructions, type LaunchResult, type RepoFiles, type ViewState } from "./index";

const defaultSkillPack = readFileSync("skill-packs/default.yaml", "utf8");
const l10nBundle: Record<string, string> = JSON.parse(readFileSync("l10n/bundle.l10n.json", "utf8"));

const block = (content: unknown) =>
  `Here is my pick.\n\n\`\`\`skill-relay-recommendation\n${typeof content === "string" ? content : JSON.stringify(content, null, 2)}\n\`\`\`\n`;
const bugFix = { workflow: "bug-fix", reason: "Something is broken.", alternatives: [{ workflow: "refactor", reason: "If it is the design." }] };

async function open({ folder = true, files = {} as Record<string, string> } = {}) {
  const repo: RepoFiles = {
    list: async () => Object.keys(files).map((path) => path.split("/").at(-1)!),
    read: async (path) => files[path],
    write: async (path, text) => void (files[path] = text),
    delete: async (path) => void delete files[path],
  };
  const asked: { instructions: AgentInstructions; request: string; session?: string }[] = [];
  const agent = { ask: async (): Promise<LaunchResult> => "session" };
  let emit!: (event: AgentEvent) => void;
  const core = createCore({
    adapter: {
      name: "Fake Agent",
      findVersion: async () => undefined,
      listSkills: async () => [],
      followSession: (listener) => ((emit = listener), () => {}),
      sendAnswers: async () => "session",
      startSkill: async () => ({ session: "s1" }),
      launch: async () => ({ session: "s1" }),
      continueSession: async (session) => ({ session }),
      startNew: async () => ({ session: "new" }),
      ask: (instructions, request, session) => (asked.push({ instructions, request, session }), agent.ask()),
      install: async () => {},
      commandOf: ({ name }) => `/${name}`,
    },
    translate: (message, ...args) => {
      expect(l10nBundle).toHaveProperty([message]);
      return message.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)]));
    },
    defaultSkillPack,
    allowLoops: false,
    repo: folder ? repo : undefined,
    keepRunsOutOfGit: false,
  });
  await core.loadRuns();
  core.followAgent((error) => {
    throw error;
  });
  let state: ViewState | undefined;
  const view = core.attachView({ post: (message) => (state = message.state) });
  await view.receive({ type: "ready" });
  const shown = () => {
    if (state?.kind !== "workflows") throw new Error(`Expected a graph, got ${JSON.stringify(state)}`);
    return state;
  };
  return {
    files,
    agent,
    asked,
    view,
    shown,
    emit: (event: AgentEvent) => emit(event),
    request: (text: string) => view.receive({ type: "requestWorkflow", text }),
    says: (text: string, { session = "s1", endsTurn = true } = {}) => emit({ type: "agentMessage", text, endsTurn, session }),
  };
}

describe("Asking for a Workflow Recommendation", () => {
  test("the request goes to the session last heard from, with instructions that list every Workflow", async () => {
    const { asked, emit, request, shown } = await open();
    emit({ type: "userMessage", session: "s0" });
    await request("  Login fails\non Safari ");
    expect(asked).toMatchObject([{ request: "Login fails\non Safari", session: "s0" }]);
    const { name, text } = asked[0].instructions;
    expect(name).toBe("skill-relay-recommend");
    for (const id of ["new-feature", "build-ticket", "bug-fix", "refactor", "pr-review"]) expect(text).toContain(`\`${id}\``);
    expect(text).toContain("diagnosing-bugs");
    expect(text).toContain("```skill-relay-recommendation");
    expect(shown().request?.status).toBe("Waiting for Fake Agent to recommend a Workflow");
  });

  test("nothing is sent for a blank request, nor twice for a double click", async () => {
    const { asked, request } = await open();
    await request(" \n");
    await Promise.all([request("Fix it"), request("Fix it")]);
    expect(asked).toHaveLength(1);
  });

  test.each([
    ["clipboard", "Your request is on the clipboard: paste it into Fake Agent"],
    [
      "unconfirmed",
      "Fake Agent has not started yet. Look at its new terminal: it may be waiting for your reply, or may not be installed. Your request is on the clipboard: paste it once Fake Agent runs",
    ],
  ] as const)("the user is told what to do when it ends up as %s", async (result, notice) => {
    const { agent, emit, request, shown, says } = await open();
    agent.ask = async () => result;
    await request("Fix it");
    expect(shown().request?.status).toBe(notice);
    emit({ type: "userMessage", session: "s1" });
    expect(shown().request?.status).toBe("Waiting for Fake Agent to recommend a Workflow");
    says(block(bugFix));
    expect(shown().request?.status).toBeUndefined();
  });

  test("a failure is reported, and it can be tried again", async () => {
    const { agent, request, shown } = await open();
    agent.ask = () => Promise.reject(new Error("disk full"));
    await request("Fix it");
    expect(shown().request).toMatchObject({ error: "The request could not be sent: disk full" });
    expect(shown().request?.status).toBeUndefined();
    agent.ask = async () => "session";
    await request("Fix it");
    expect(shown().request?.error).toBeUndefined();
  });

  test("it isn't offered without a folder, where no Run can be started, nor inside a Run", async () => {
    const { shown } = await open({ folder: false });
    expect(shown().request).toBeUndefined();
    const inRun = await open();
    await inRun.view.receive({ type: "startRun", workflowId: "bug-fix", ticket: "" });
    expect(inRun.shown().request).toBeUndefined();
  });
});

describe("Reading a Workflow Recommendation", () => {
  test("it is shown with its reason and the alternatives", async () => {
    const { request, says, shown } = await open();
    await request("Fix it");
    says(block(bugFix));
    expect(shown().request?.recommendation).toEqual({
      options: [
        {
          title: "Bug fix",
          reason: "Something is broken.",
          badge: "Recommended",
          actions: [
            { label: "Start Workflow Run", message: { type: "startRun", workflowId: "bug-fix", ticket: "", description: "Fix it" } },
            { label: "Show Workflow", message: { type: "selectWorkflow", workflowId: "bug-fix" } },
          ],
        },
        { title: "Refactor", reason: "If it is the design.", actions: [expect.anything(), expect.anything()] },
      ],
    });
  });

  test("one made for a request in another session doesn't take over the description", async () => {
    const { request, emit, says, shown } = await open();
    await request("Fix it");
    emit({ type: "userMessage", session: "s1" });
    says(block(bugFix), { session: "s2" });
    expect(shown().request?.recommendation).toMatchObject({
      options: [{ actions: [{ message: { type: "startRun", workflowId: "bug-fix", ticket: "" } }, {}] }, {}],
    });
    expect(JSON.stringify(shown().request?.recommendation)).not.toContain("Fix it");
  });

  test("one made for a follow-up request doesn't keep the first one as its description", async () => {
    const { request, emit, says, shown } = await open();
    await request("Fix it");
    emit({ type: "userMessage", session: "s1" });
    says(block(bugFix));
    // The same reply may hold it twice.
    says(block(bugFix));
    expect(JSON.stringify(shown().request?.recommendation)).toContain("Fix it");
    emit({ type: "userMessage", session: "s1" });
    says(block({ ...bugFix, workflow: "new-feature" }));
    expect(shown().request?.recommendation).toMatchObject({ options: [{ title: "New feature" }, {}] });
    expect(JSON.stringify(shown().request?.recommendation)).not.toContain("Fix it");
  });

  test.each([0, 1])("starting option %i creates its Run, and the recommendation is done with", async (index) => {
    const { request, says, shown, view, files } = await open();
    await request("Fix it");
    says(block(bugFix));
    const { recommendation } = shown().request!;
    if (!recommendation || !("options" in recommendation)) throw new Error("Expected options");
    await view.receive(recommendation.options[index].actions[0].message);
    const runs = Object.keys(files).filter((path) => path.startsWith(".skill-relay/runs/"));
    expect(runs.map((path) => parse(files[path]).workflow)).toEqual([["bug-fix", "refactor"][index]]);
    expect(shown().run).toBeDefined();
    await view.receive({ type: "selectWorkflow", workflowId: "refactor" });
    expect(shown().request?.recommendation).toBeUndefined();
  });

  test("showing another Workflow keeps the recommendation", async () => {
    const { says, shown, view } = await open();
    says(block(bugFix));
    await view.receive({ type: "selectWorkflow", workflowId: "refactor" });
    expect(shown().graph.workflowId).toBe("refactor");
    expect(shown().request?.recommendation).toMatchObject({ options: [{ title: "Bug fix" }, {}] });
  });

  test("alternatives are optional; unknown or repeated ones are left out", async () => {
    const { says, shown } = await open();
    says(block({ workflow: "bug-fix", reason: "Broken." }));
    expect(shown().request?.recommendation).toMatchObject({ options: [{ title: "Bug fix" }] });
    const alternatives = ["bug-fix", "nope", "refactor", "refactor"].map((workflow) => ({ workflow, reason: "Why not." }));
    says(block({ ...bugFix, alternatives }).replaceAll("\n", "\r\n"));
    expect(shown().request?.recommendation).toMatchObject({ options: [{ title: "Bug fix" }, { title: "Refactor" }] });
    expect((shown().request?.recommendation as { options: unknown[] }).options).toHaveLength(2);
  });

  test.each([
    ["isn't JSON", "workflow: bug-fix"],
    ["names an unknown Workflow", { workflow: "nope", reason: "x" }],
    ["has no reason", { workflow: "bug-fix" }],
    ["isn't an object", "null"],
  ])("the raw reply is shown when the block %s", async (_, content) => {
    const { request, says, shown } = await open();
    await request("Fix it");
    says(block(content));
    expect(shown().request).toMatchObject({
      recommendation: { title: "No Workflow could be read from the reply of Fake Agent", raw: block(content).trim() },
    });
    expect(shown().request?.status).toBeUndefined();
  });

  test("a reply without a block is shown as it is, once the Agent's turn ends", async () => {
    const { request, emit, says, shown } = await open();
    await request("Fix it");
    emit({ type: "userMessage", session: "s1" });
    says("Let me look.", { endsTurn: false });
    says("Unrelated.", { session: "s2" });
    expect(shown().request?.recommendation).toBeUndefined();
    says("What is broken?");
    expect(shown().request?.recommendation).toMatchObject({ raw: "What is broken?" });
    emit({ type: "userMessage", session: "s1" });
    says(block(bugFix));
    expect(shown().request?.recommendation).toMatchObject({ options: [{ title: "Bug fix" }, {}] });
  });

  test("the reply doesn't become a Question Card of the active Run", async () => {
    const { request, emit, says, shown, view } = await open();
    await view.receive({ type: "startRun", workflowId: "bug-fix", ticket: "" });
    const run = shown().run!.id;
    await request("Fix it");
    emit({ type: "userMessage", session: "s1" });
    says("What is broken?");
    await view.receive({ type: "selectRun", runId: run });
    expect(shown().round).toBeUndefined();
  });
});
