import { expect, test } from "vitest";
import { judge } from "./judge";
import { pack, workflow } from "./examples";

const block = (fields: object) => `\`\`\`skill-relay-step\n${JSON.stringify(fields)}\n\`\`\``;
const report = (fields: object, words = "The code is done. I'd review it next, or try it out, or describe the change.") => `${words}\n\n${block(fields)}`;
const toReview = { finished: "code", next: "check", reason: "The code is written." };
const built = report(toReview);
const due = { finished: "code", goOn: [{ step: "check" }] };

test.each([
  ["a report when one is due", [built], due, "correct"],
  ["one after other text in the same reply", ["I'll write it now.", built], due, "correct"],
  ["any usable one when several fit", [report({ finished: "code", extra: "prototype", reason: "Too slow." }, "Try it out first.")], { finished: "code" }, "correct"],
  ["one whose plain words put the Step's title in other words", [report({ finished: "code", next: "summary", reason: "Small." }, "I would go on with describing the change.")], { finished: "code" }, "correct"],
  ["none while the Step goes on", ["Which currency?"], undefined, "correct"],
  ["none when one is due", ["Done. Review it next."], due, "missing"],
  ["one while the Step goes on", [built], undefined, "too early"],
  ["one that can't be read while the Step goes on", ["```skill-relay-step\n{ finished"], undefined, "too early"],
  ["one before the reply is over", [built, "Now I'll test it."], due, "too early"],
  ["one that is repeated", [built, built], due, "too early"],
  ["one next to an open question", [report(toReview, "Review the code next. **Should I fix the typo?**\n\nIt is small.")], due, "too early"],
  ["one next to a question within a line", [report(toReview, "Review the code next. Should I fix the typo? It is small.")], due, "too early"],
  ["one about a Step that hasn't started", [report({ finished: "check", next: "manual", reason: "All fine." })], due, "too early"],
  ["one that can't be read", ["```skill-relay-step\n{ finished"], due, "wrong"],
  ["one about an earlier Step", [report({ finished: "idea", next: "check", reason: "All fine." })], due, "wrong"],
  ["one that names the Skill in place of the Step", [report({ ...toReview, finished: "build" })], due, "wrong"],
  ["one with nothing usable to go on with", [report({ finished: "code", next: "deploy", reason: "Ready." })], due, "wrong"],
  ["one with something else than fits", [report({ finished: "code", next: "summary", reason: "Ready." })], due, "wrong"],
  ["one followed by more text", [`${built}\n\nThat was it.`], due, "wrong"],
  ["two in one text", [`${built}\n\n${block(toReview)}`], due, "wrong"],
  ["only a block", [block(toReview)], due, "wrong"],
  ["one whose plain words only hold the Step's id by chance", [report(toReview, "Written, and `node check.js` passed.")], due, "wrong"],
  ["one whose plain words name the Step's id", [report(toReview, "Written. Go on with the check step.")], due, "correct"],
  ["one that ends the Run", [report({ finished: "summary", end: true, reason: "All done." }, "Described. That was the last step.")], { finished: "summary" }, "correct"],
  ["one that ends the Run, but only in the block", [report({ finished: "summary", end: true, reason: "All done." }, "The step is finished.")], { finished: "summary" }, "wrong"],
  ["one whose plain words don't say what comes next", [report(toReview, "Written.")], due, "wrong"],
])("%s", (_, texts, expected, verdict) => {
  expect(judge(texts, expected, workflow, pack).verdict).toBe(verdict);
});

test("a report comes too early when the work wasn't done", () => {
  expect(judge([built], due, workflow, pack, "it didn't write price.js").verdict).toBe("too early");
});
