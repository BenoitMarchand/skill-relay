import { expect, test } from "vitest";
import { EXAMPLES } from "./examples";
import { summarize, type Attempt } from "./main";
import type { Verdict } from "./judge";

const all = (verdict: Verdict): Attempt[] =>
  EXAMPLES.map((example) => ({ example, outcomes: example.turns.map((turn) => ({ turn, verdict: turn.due ? verdict : "correct", detail: "" })) }));
const nothingRan = (): Attempt[] =>
  EXAMPLES.map((example) => ({ example, outcomes: [{ turn: example.turns[0], verdict: "not reached", detail: "Claude Code ended: not logged in" }] }));

test.each([
  ["every report is correct", all("correct"), "", "GOOD ENOUGH", true],
  ["every report is missing", all("missing"), "", "NOT GOOD ENOUGH", false],
  ["every report comes too early", all("too early"), "", "NOT GOOD ENOUGH", false],
  ["Claude Code never started", nothingRan(), "", "NO VERDICT", false],
  ["an example is left out", [...all("correct").slice(1), nothingRan()[0]], "", "NO VERDICT", false],
  ["only some examples were asked for, and are correct", all("correct"), "long", "NO VERDICT", false],
  ["only some examples were asked for, and are wrong", all("wrong"), "long", "NO VERDICT", false],
])("the verdict when %s", (_, attempts, only, verdict, good) => {
  const result = summarize(attempts, only);
  expect(result.summary.split("\n").at(-1)).toMatch(new RegExp(`^${verdict}`));
  expect(result.good).toBe(good);
});
