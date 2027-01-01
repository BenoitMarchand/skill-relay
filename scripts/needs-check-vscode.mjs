// Run by `npm run needs-check-vscode`: says whether the changes since `develop`, also those not committed yet, call for
// `npm run check-vscode`, the check with real Claude Code. The code that calls for it is listed here, and only here.
import { execFileSync } from "node:child_process";
import console from "node:console";
import { existsSync, readFileSync } from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";
import ts from "typescript";

/** What decides which session, terminal or Step something belongs to. */
const FILES = [
  "src/core/agentFinishes.ts",
  "src/core/eventQueue.ts",
  "src/core/extraSteps.ts",
  "src/core/runSessions.ts",
  "src/core/savedSessions.ts",
  "src/core/sessionCommands.ts",
  "src/core/skillStarts.ts",
  "src/core/skipSteps.ts",
  "src/core/stepDetection.ts",
  "src/core/workflowRun.ts",
  "src/adapters/claudeCode*.ts",
  "src/adapters/files.ts",
  "src/adapters/openedTerminals.ts",
  "src/adapters/processes.ts",
];
/** Of this file, only these functions. */
const INDEX = "src/core/index.ts";
const FUNCTIONS = ["followSkill", "handleAgentEvent", "switchRun"];

const isTest = (path) => /\.test\.tsx?$/.test(path);
const matches = (path, listed) => {
  const [start, end] = listed.split("*");
  return end === undefined ? path === listed : path.startsWith(start) && path.endsWith(end) && !path.slice(start.length).includes("/");
};

/** The text of the function with this name, or undefined when there is none. */
function functionIn(source, name) {
  let found;
  const visit = (node) => {
    if ((ts.isVariableDeclaration(node) || ts.isFunctionDeclaration(node)) && node.name?.getText() === name) found ??= node.getText();
    else ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile("index.ts", source, ts.ScriptTarget.Latest, true));
  return found;
}

/**
 * Which listed code has changed. `changed` holds the paths, and `before` and `after` the text of `index.ts`.
 * @param {string[]} changed
 * @param {string} before
 * @param {string} after
 * @returns {string[]}
 */
export function reasonsToCheck(changed, before, after) {
  return [
    ...changed.filter((path) => !isTest(path) && FILES.some((listed) => matches(path, listed))),
    ...FUNCTIONS.filter((name) => functionIn(before, name) !== functionIn(after, name)).map((name) => `${name} in ${INDEX}`),
  ];
}

/**
 * The listed code that isn't there, such as after it was renamed. A list with a gap would say too easily that all is well.
 * @param {string[]} paths
 * @param {string} index
 * @returns {string[]}
 */
export function missingFromList(paths, index) {
  return [
    ...FILES.filter((listed) => !paths.some((path) => !isTest(path) && matches(path, listed))),
    ...FUNCTIONS.filter((name) => functionIn(index, name) === undefined).map((name) => `${name} in ${INDEX}`),
  ];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const git = (...args) => execFileSync("git", ["-c", "core.quotePath=false", ...args], { encoding: "utf8", maxBuffer: 1e8 });
  const lines = (text) => text.split("\n").filter(Boolean);
  const untracked = lines(git("ls-files", "--others", "--exclude-standard"));
  const paths = [...lines(git("ls-files")), ...untracked].filter((path) => existsSync(path));
  const index = readFileSync(INDEX, "utf8").replaceAll("\r\n", "\n");

  const missing = missingFromList(paths, index);
  if (missing.length > 0) {
    console.log(`Not found, so update the list in scripts/needs-check-vscode.mjs:\n${missing.map((one) => `  ${one}`).join("\n")}`);
    process.exit(1);
  }
  const base = git("merge-base", "origin/develop", "HEAD").trim();
  // Without renames, a file that moved counts under its old and its new name.
  const changed = [...lines(git("diff", "--name-only", "--no-renames", base)), ...untracked];
  const reasons = reasonsToCheck(changed, git("show", `${base}:${INDEX}`), index);
  console.log(
    reasons.length > 0
      ? `Needed: run \`npm run check-vscode\`. Changed since develop (${base.slice(0, 7)}):\n${reasons.map((one) => `  ${one}`).join("\n")}`
      : `Not needed: nothing that calls for \`npm run check-vscode\` changed since develop (${base.slice(0, 7)}).`,
  );
}
