import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { nextStepInstructions, readNextStep } from "./nextStep";
import { loadSkillPack } from "./skillPack";

const loaded = loadSkillPack(readFileSync("skill-packs/default.yaml", "utf8"), (message) => message, false);
if (!loaded.ok) throw new Error(loaded.errors.join("\n"));
const { pack } = loaded;
const bugFix = pack.workflows.find(({ id }) => id === "bug-fix")!;

describe("The instruction to report the end of a Step", () => {
  const text = nextStepInstructions(bugFix, pack);

  test("names the Workflow, its Steps with their Skills, and the paths at a branch", () => {
    expect(text).toContain("Bug fix");
    for (const id of ["diagnose", "improve-architecture", "tdd", "code-review", "pr", "retro"]) expect(text).toContain(`\`${id}\``);
    expect(text).toContain("`diagnosing-bugs`");
    expect(text).toContain("Code is too hard to test");
    expect(text).not.toContain("to-tickets`: ");
  });

  test("names the pack's Skills that may be suggested, but not the one for the Project Setup", () => {
    expect(text).toContain("`prototype`");
    expect(text).not.toContain("setup-matt-pocock-skills");
  });

  test("is neutral to any Agent", () => {
    // The Skill Pack's own descriptions may name one.
    const neutral = nextStepInstructions({ id: "w", title: "W", steps: [{ id: "a", skill: "a", next: [] }] }, { skills: ["a"] });
    expect(neutral).not.toMatch(/claude|terminal|slash/i);
  });
});

describe("Reading the report of a finished Step", () => {
  const read = (content: unknown) =>
    readNextStep(`All done.\n\n\`\`\`skill-relay-step\n${typeof content === "string" ? content : JSON.stringify(content, null, 2)}\n\`\`\`\n`, bugFix, pack);
  const reason = "The bug is fixed.";

  test.each([
    ["a Step of the Workflow", { next: "code-review" }, { step: "code-review" }],
    ["an extra Step", { extra: "code-review" }, { extra: "code-review" }],
    ["an extra Step, by the Skill's full name", { extra: "/mattpocock-skills:code-review" }, { extra: "code-review" }],
    ["the end of the Run", { end: true }, "end"],
  ])("suggests %s", (_, fields, goOn) => {
    expect(read({ finished: "diagnose", ...fields, reason })).toEqual({ finished: "diagnose", advice: { goOn, reason } });
  });

  test.each([
    ["an unknown Step", { next: "deploy", reason }],
    ["a Skill outside the Skill Pack", { extra: "deploy", reason }],
    ["the Skill for the Project Setup", { extra: "setup-matt-pocock-skills", reason }],
    ["no reason", { next: "code-review" }],
    ["nothing to go on with", { reason }],
    ["two things at once", { next: "code-review", end: true, reason }],
    ["the end next to an unknown Step", { next: "deploy", end: true, reason }],
  ])("a report with %s still finishes the Step", (_, fields) => {
    expect(read({ finished: "diagnose", ...fields })).toEqual({ finished: "diagnose" });
  });

  test.each([
    ["isn't valid JSON", "{ finished"],
    ["doesn't name the finished Step", { next: "code-review", reason }],
  ])("a report that %s can't be used", (_, content) => {
    expect(read(content)).toBeNull();
  });

  test.each([
    ["quotes that aren't escaped", '{ "finished": "diagnose", "next": "code-review", "reason": "The "login" bug is fixed." }'],
    ["a line break in the reason", '{ "finished": "diagnose", "next": "code-review", "reason": "It is\nfixed." }'],
    ["a comma too many", '{ "finished": "diagnose", "next": "code-review", "reason": "Fixed.", }'],
  ])("a report with %s still finishes the Step", (_, content) => {
    expect(read(content)).toEqual({ finished: "diagnose" });
  });

  test("the last of several reports counts, since the reply ends with it", () => {
    const report = (finished: string) => `\`\`\`skill-relay-step\n${JSON.stringify({ finished, next: "pr", reason })}\n\`\`\``;
    expect(readNextStep(`Before:\n\n${report("diagnose")}\n\nNow:\n\n${report("code-review")}`, bugFix, pack)?.finished).toBe("code-review");
  });

  test("the block's name within a line starts no report", () => {
    const named = "It now ends with ```skill-relay-step as asked.";
    expect(read({ finished: "diagnose", next: "code-review", reason: named })).toEqual({ finished: "diagnose", advice: { goOn: { step: "code-review" }, reason: named } });
  });

  test("a report that never ends can't be used, and a reply without one is no report", () => {
    expect(readNextStep('```skill-relay-step\n{ "finished": "diagnose" }', bugFix, pack)).toBeNull();
    expect(readNextStep("Done. Review the code next.", bugFix, pack)).toBeUndefined();
  });
});
