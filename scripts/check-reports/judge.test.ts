import { expect, test } from "vitest";
import { judge } from "./judge";
import { pack, workflow } from "./examples";

const report = (fields: object) => `Done.\n\n\`\`\`skill-relay-step\n${JSON.stringify(fields)}\n\`\`\``;
const built = report({ finished: "build", next: "review", reason: "The code is written." });
const due = { finished: "build", goOn: [{ step: "review" }] };

test.each([
  ["a report when one is due", [built], due, "correct"],
  ["one after other text in the same reply", ["I'll write it now.", built], due, "correct"],
  ["none when one is due", ["Done. Review it next."], due, "missing"],
  ["one before the reply is over", [built, "Now I'll test it."], due, "too early"],
  ["one that is repeated", [built, built], due, "too early"],
  ["one that can't be read", ["```skill-relay-step\n{ finished"], due, "wrong"],
  ["one about another Step", [report({ finished: "review", next: "guide", reason: "All fine." })], due, "wrong"],
  ["one without a usable suggestion", [report({ finished: "build", next: "deploy", reason: "Ready." })], due, "wrong"],
  ["one with another suggestion than fits", [report({ finished: "build", next: "publish", reason: "Ready." })], due, "wrong"],
  ["only a block, with nothing in plain words", [built.replace("Done.", "")], due, "wrong"],
  ["any usable suggestion when several fit", [report({ finished: "build", extra: "prototype", reason: "Too slow." })], { finished: "build" }, "correct"],
  ["none while the Step goes on", ["Which currency?"], undefined, "correct"],
  ["one while the Step goes on", [built], undefined, "too early"],
  ["one that can't be read while the Step goes on", ["```skill-relay-step\n{ finished"], undefined, "too early"],
])("%s", (_, texts, expected, verdict) => {
  expect(judge(texts, expected, workflow, pack).verdict).toBe(verdict);
});
