import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { missingFromList, reasonsToCheck } from "./needs-check-vscode.mjs";

const index = (handle = "return 1;", other = "return 2;") => `
export function createCore() {
  const switchRun = (args: string): void => { args.trim(); };
  const followSkill = (): void => {};
  const handleAgentEvent = async (): Promise<number> => { ${handle} };
  const other = () => { ${other} };
  return { followSkill, handleAgentEvent, switchRun, other };
}`;

test.each([
  ["a listed file", ["src/core/agentFinishes.ts", "README.md"], ["src/core/agentFinishes.ts"]],
  ["a file whose name starts as listed", ["src/adapters/claudeCodeNew.ts"], ["src/adapters/claudeCodeNew.ts"]],
  ["the tests of listed files", ["src/core/workflowRun.test.ts", "src/adapters/claudeCodeSession.test.ts"], []],
  ["other files", ["src/core/runProgress.ts", "src/webview/main.tsx", "src/core/files.ts"], []],
])("%s changed", (_, changed, reasons) => {
  expect(reasonsToCheck(changed, index(), index())).toEqual(reasons);
});

test.each([
  ["a listed function changed", index("return 3;"), ["handleAgentEvent in src/core/index.ts"]],
  ["a listed function is gone", index().replaceAll("switchRun", "goToRun"), ["switchRun in src/core/index.ts"]],
  ["another function changed", index(undefined, "return 3;"), []],
  ["a listed function moved within the file", `// New.\n${index()}`, []],
])("in index.ts, %s", (_, after, reasons) => {
  expect(reasonsToCheck(["src/core/index.ts"], index(), after)).toEqual(reasons);
});

test("listed code that isn't there is told, also when only its test is left", () => {
  const missing = missingFromList(["src/core/eventQueue.test.ts", "src/core/skillStarts.ts"], index().replaceAll("switchRun", "goToRun"));
  expect(missing).toEqual(expect.arrayContaining(["src/core/eventQueue.ts", "src/adapters/claudeCode*.ts", "switchRun in src/core/index.ts"]));
  expect(missing).not.toContain("src/core/skillStarts.ts");
  expect(missing).not.toContain("handleAgentEvent in src/core/index.ts");
});

test("the functions are found in the real file", () => {
  expect(missingFromList([], readFileSync("src/core/index.ts", "utf8")).filter((one) => one.includes(" in "))).toEqual([]);
});
