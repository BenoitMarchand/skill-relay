import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { parse } from "yaml";
import { createCore, type AgentEvent, type RepoFiles, type ViewState } from "./index";

const defaultSkillPack = readFileSync("skill-packs/default.yaml", "utf8");
const l10nBundle: Record<string, string> = JSON.parse(readFileSync("l10n/bundle.l10n.json", "utf8"));

const round = `Two things to settle first.

❓ **Q1** - **Storage**: Where should Runs live?

- (a) in the repo
- (b) in the user's folder

➡️ (a), so that teammates see them.

---

❓ **Q2** - **Format**: Is YAML fine?

➡️ Yes.
`;

/** Opens VS Code on a repo with one Run, which the user opens. Its session is `s1`, unless it is finished. */
async function openRun({ sentTo = "session" as "session" | "clipboard", steps = { grill: "in progress" } as object } = {}) {
  const path = ".skill-relay/runs/run.yaml";
  const files: Record<string, string> = {
    [path]: JSON.stringify({ workflow: "new-feature", startedAt: "2026-12-22T14:30:05Z", steps }),
  };
  const repo: RepoFiles = {
    list: async () => ["run.yaml"],
    read: async (file) => files[file],
    write: async (file, text) => void (files[file] = text),
    delete: async (file) => void delete files[file],
  };
  const sent: { text: string; session: string }[] = [];
  const agent = { sendAnswers: async (text: string, session: string) => (sent.push({ text, session }), sentTo) };
  let emit!: (event: AgentEvent) => void;
  const core = createCore({
    adapter: {
      name: "Fake Agent",
      findVersion: async () => undefined,
      listSkills: async () => [],
      followSession: (listener) => ((emit = listener), () => {}),
      sendAnswers: (text, session) => agent.sendAnswers(text, session),
      startSkill: async () => ({ session: "s1" }),
      launch: async () => ({ session: "s1" }),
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
  emit({ type: "skillStarted", skill: { name: "skill-relay" }, startedBy: "user", session: "s1", args: "1" });
  emit({ type: "agentMessage", text: "The Run's progress", endsTurn: true, session: "s1" });

  const shown = () => {
    if (state?.kind !== "workflows") throw new Error(`Expected a graph, got ${JSON.stringify(state)}`);
    return state;
  };
  return {
    agent,
    repo,
    sent,
    view,
    shown,
    says: (text: string, { endsTurn = true, session = "s1" } = {}) => emit({ type: "agentMessage", text, endsTurn, session }),
    userWrites: (session = "s1") => emit({ type: "userMessage", session }),
    cards: () => shown().round?.cards,
    submit: (...answers: string[]) => view.receive({ type: "sendAnswers", roundId: shown().round!.id, answers }),
    savedAnswers: () => parse(files[path]).answers,
  };
}

describe("Showing a Question Round", () => {
  test("each question becomes a card with its recommendation", async () => {
    const { says, cards, shown } = await openRun();
    says(round);
    expect(cards()).toEqual([
      {
        label: "Q1",
        title: "Storage",
        question: "Where should Runs live?\n\n- (a) in the repo\n- (b) in the user's folder",
        recommendation: "(a), so that teammates see them.",
      },
      { label: "Q2", title: "Format", question: "Is YAML fine?", recommendation: "Yes." },
    ]);
    expect(shown().round).toMatchObject({ intro: "Two things to settle first." });
  });

  test("the number and title may share their bold text, and the recommendation may be missing", async () => {
    const { says, cards } = await openRun();
    says("❓ **Q8 - The interface**: Is this it?\n\n➡️ Yes.\n\n---\n\n❓ **Q9 - The name**: Which one?");
    expect(cards()).toEqual([
      { label: "Q8", title: "The interface", question: "Is this it?", recommendation: "Yes." },
      { label: "Q9", title: "The name", question: "Which one?" },
    ]);
  });

  test("what follows the last question is kept apart from its recommendation", async () => {
    const { says, cards, shown } = await openRun();
    says(`${round}\n---\n\nStill looking into the rest.`);
    expect(cards()![1].recommendation).toBe("Yes.");
    expect(shown().round).toMatchObject({ outro: "Still looking into the rest." });
  });

  test("a round written in another way becomes one card with the whole text", async () => {
    const { says, cards } = await openRun();
    const text = "1. Where should Runs live? I'd say the repo.\n2. Is YAML fine?";
    says(text);
    expect(cards()).toEqual([{ question: text }]);
  });

  test("a line across the last question doesn't cut it", async () => {
    const { says, cards } = await openRun();
    says("❓ **Q1** - **A**: One?\n\n---\n\nMore.\n\n➡️ Yes.");
    expect(cards()).toEqual([{ label: "Q1", title: "A", question: "One?\n\n---\n\nMore.", recommendation: "Yes." }]);
  });

  test.each([
    ["first", "❓ **Q1** **A**\nOne?\n\n➡️ Yes.\n\n❓ **Q2** - **B**: Two?\n\n➡️ No."],
    ["middle", "❓ **Q1** - **A**: One?\n\n❓ **Q2** **B**\nTwo?\n\n❓ **Q3** - **C**: Three?"],
    ["last", "❓ **Q1** - **A**: One?\n\n➡️ Yes.\n\n❓ **Q2** **B**\nTwo?\n\n➡️ No."],
  ])("when only the %s question is written in another way, the whole text is shown instead", async (_, text) => {
    const { says, cards } = await openRun();
    says(text);
    expect(cards()).toEqual([{ question: text }]);
  });

  test.each([
    ["asks nothing", "Done. All tests pass.", true],
    ["only has a question mark in code", "Done, with `a?.b`:\n```ts\nconst x = a ? b : c;\n```\nand https://example.com/?q=1", true],
    ["is written while the Agent works on", "Why does this fail? Let me look.", false],
  ])("a message that %s is not a round", async (_, text, endsTurn) => {
    const { says, cards } = await openRun();
    says(text, { endsTurn });
    expect(cards()).toBeUndefined();
  });

  test("a later round replaces it, but a passing question doesn't", async () => {
    const { says, cards } = await openRun();
    says(round);
    says("The search is over. Could you answer the questions above?");
    says("Shall I merge?");
    expect(cards()).toHaveLength(2);
    says("❓ **Q3** - **Next**: Go on?");
    expect(cards()).toMatchObject([{ label: "Q3" }]);
  });

  test("it goes away once the user answers in the Agent itself", async () => {
    const { says, cards, userWrites } = await openRun();
    says(round);
    userWrites("another session");
    expect(cards()).toHaveLength(2);
    userWrites();
    expect(cards()).toBeUndefined();
  });

  test("it shows in its Run only, and a finished Run gets none", async () => {
    const { says, shown, view, cards } = await openRun();
    says(round);
    await view.receive({ type: "selectWorkflow", workflowId: "bug-fix" });
    expect(shown().round).toBeUndefined();
    await view.receive({ type: "selectRun", runId: "run" });
    expect(cards()).toHaveLength(2);

    const finished = await openRun({ steps: { pr: "done" } });
    finished.says(round);
    expect(finished.cards()).toBeUndefined();
  });
});

describe("Answering a Question Round", () => {
  test("all Answers go to the Agent's session together, and the cards go away", async () => {
    const { says, submit, sent, shown } = await openRun();
    says(round);
    await submit(" In the repo.\nAlways. ", "Yes.");
    expect(sent).toEqual([{ text: "Q1) In the repo.\nAlways.\nQ2) Yes.", session: "s1" }]);
    expect(shown().round).toBeUndefined();
    expect(shown().notice).toBeUndefined();
  });

  test("they are saved in the Run, with the Step and what was asked", async () => {
    const { says, submit, savedAnswers } = await openRun();
    says(round);
    await submit("In the repo.", "Yes.");
    says("Anything else?");
    await submit("No.");
    const answeredAt = expect.stringMatching(/^\d{4}-\d\d-\d\dT/);
    expect(savedAnswers()).toEqual([
      {
        step: "grill",
        answeredAt,
        question: "Q1 - Storage\n\nWhere should Runs live?\n\n- (a) in the repo\n- (b) in the user's folder",
        recommendation: "(a), so that teammates see them.",
        answer: "In the repo.",
      },
      { step: "grill", answeredAt, question: "Q2 - Format\n\nIs YAML fine?", recommendation: "Yes.", answer: "Yes." },
      { step: "grill", answeredAt, question: "Anything else?", answer: "No." },
    ]);
  });

  test("the Answer to an unrecognised round is sent as it is", async () => {
    const { says, submit, sent } = await openRun();
    says("Shall we go on?");
    await submit("Yes, please.");
    expect(sent).toMatchObject([{ text: "Yes, please." }]);
  });

  test("questions left blank are left out, and nothing is sent when all are", async () => {
    const { says, submit, sent, savedAnswers, cards } = await openRun();
    says(round);
    await submit("", "  ");
    expect(sent).toEqual([]);
    expect(cards()).toHaveLength(2);
    await submit("", "Yes.");
    expect(sent).toMatchObject([{ text: "Q2) Yes." }]);
    expect(savedAnswers()).toHaveLength(1);
  });

  test("a notice tells when they are on the clipboard, until the user pastes them", async () => {
    const { says, submit, shown, userWrites } = await openRun({ sentTo: "clipboard" });
    says(round);
    await submit("a", "b");
    expect(shown().notice).toBe("Your Answers are on the clipboard: paste them into Fake Agent");
    userWrites();
    expect(shown().notice).toBeUndefined();
  });

  test("a double click sends them once", async () => {
    const { says, shown, view, sent, savedAnswers } = await openRun();
    says(round);
    const message = { type: "sendAnswers", roundId: shown().round!.id, answers: ["a", "b"] } as const;
    await Promise.all([view.receive({ ...message, answers: ["a", "b"] }), view.receive({ ...message, answers: ["a", "b"] })]);
    expect(sent).toHaveLength(1);
    expect(savedAnswers()).toHaveLength(2);
  });

  test("a round that arrives while they are being sent stays", async () => {
    const { says, submit, agent, cards } = await openRun();
    says(round);
    agent.sendAnswers = async () => {
      says("❓ **Q3** - **Next**: Go on?");
      return "session";
    };
    await submit("a", "b");
    expect(cards()).toMatchObject([{ label: "Q3" }]);
  });

  test("when sending fails the cards stay, with the reason, and can be sent again", async () => {
    const { says, submit, agent, shown, savedAnswers } = await openRun();
    says(round);
    const { sendAnswers } = agent;
    agent.sendAnswers = () => Promise.reject(new Error("no clipboard"));
    await submit("a", "b");
    expect(shown().round).toMatchObject({ error: "The Answers could not be sent: no clipboard" });
    expect(savedAnswers()).toBeUndefined();

    agent.sendAnswers = sendAnswers;
    await submit("a", "b");
    expect(shown().round).toBeUndefined();
    expect(savedAnswers()).toHaveLength(2);
  });

  test("a failure to save them is reported, though they were sent", async () => {
    const { says, submit, repo, sent } = await openRun();
    says(round);
    repo.write = () => Promise.reject(new Error("disk full"));
    await expect(submit("a", "b")).rejects.toThrow("disk full");
    expect(sent).toHaveLength(1);
  });
});
