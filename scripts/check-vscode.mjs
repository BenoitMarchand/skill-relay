// Run by `npm run check-vscode`: checks in a real VS Code, with real Claude Code, that a Workflow Run starts in a session of
// its own that knows its Ticket and description, and goes on there after its terminal was closed and VS Code was reloaded. A
// session that shows up late has to go to the Run it was opened for, which keeps it after /clear. VS Code opens with a
// profile of its own, and closes by itself. It uses a little of your plan, so it is never run by the tests or CI. What it
// does is in check-vscode/extension.ts.
import { spawn } from "node:child_process";
import console from "node:console";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import * as esbuild from "esbuild";

/** The phases that need nothing from an earlier one. */
const FIRST_PHASES = ["1", "4"];
const firstPhase = process.argv[2] ?? "1";
if (!FIRST_PHASES.includes(firstPhase)) {
  console.log(`It can only start at phase ${FIRST_PHASES.join(" or ")}: the others go on from the one before.`);
  process.exit(1);
}

const TIMEOUT_MS = 240_000;
const SKILLS = ["alpha", "beta", "gamma", "delta"];

// In this repo, so that Claude Code trusts it if it trusts the repo. Git ignores it.
const root = join(process.cwd(), ".scratch", "check-vscode");
rmSync(root, { recursive: true, force: true });
const project = join(root, "project");
const extension = join(root, "extension");
const write = (path, text) => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
};
for (const name of SKILLS) {
  const text = `---\nname: ${name}\ndescription: Only for a check\n---\n\nReply with ${name.toUpperCase()} only. Use no tools.\n`;
  write(join(project, ".claude", "skills", name, "SKILL.md"), text);
}
write(join(project, ".claude", "settings.json"), JSON.stringify({ model: "haiku" }));
const steps = SKILLS.map((name, i) => ({ id: name, skill: name, ...(SKILLS[i + 1] && { next: SKILLS[i + 1] }) }));
// JSON is YAML too.
write(join(project, ".skill-relay", "packs", "check.yaml"), JSON.stringify({ skills: SKILLS, workflows: [{ id: "check", title: "Check", steps }] }));
write(join(project, "state.json"), JSON.stringify({ phase: Number(firstPhase) }));
write(
  join(extension, "package.json"),
  JSON.stringify({ name: "check", publisher: "skill-relay", version: "0.0.1", engines: { vscode: "^1.90.0" }, main: "./main.js", activationEvents: ["onStartupFinished"] }),
);
await esbuild.build({
  entryPoints: ["scripts/check-vscode/extension.ts"],
  outfile: join(extension, "main.js"),
  bundle: true,
  platform: "node",
  format: "cjs",
  external: ["vscode"],
  loader: { ".yaml": "text" },
});

// Started from a terminal of VS Code or from Claude Code, both would take themselves for a part of that one.
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name === "CLAUDE_CONFIG_DIR" || !/^(CLAUDE|VSCODE_|ELECTRON_)/.test(name)));
const options = [
  `--user-data-dir="${join(root, "profile")}"`,
  `--extensions-dir="${join(root, "extensions")}"`,
  `--extensionDevelopmentPath="${extension}"`,
  "--disable-workspace-trust --skip-welcome --skip-release-notes --disable-telemetry",
];
console.log("Opening a VS Code window of its own for about a minute. Leave it alone: it closes by itself.");
const code = spawn(`code ${options.join(" ")} "${project}"`, { env, shell: true, stdio: "ignore" });
let problem;
code.on("exit", (status) => status && (problem = `The \`code\` command failed (${status}).`));

const reportFile = join(project, "report.txt");
const read = () => (existsSync(reportFile) ? readFileSync(reportFile, "utf8") : "");
for (const deadline = Date.now() + TIMEOUT_MS; Date.now() < deadline && !problem && !/^(PASSED|FAILED)/m.test(read()); ) await sleep(500);
const report = read();
console.log(report.trim());
const passed = /^PASSED$/m.test(report);
if (passed && firstPhase !== "1") console.log(`The phases before ${firstPhase} were left out: only a full run counts.`);
if (!passed) console.log(problem ?? (/^FAILED/m.test(report) ? "A Run does NOT go on in its own session as it should." : "It didn't finish in time. Close its window if it is still open."));

// VS Code takes a moment to close and let go of its files.
await sleep(3000);
const transcripts = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "projects", realpathSync.native(project).replace(/[^a-zA-Z0-9]/g, "-"));
for (const folder of [root, transcripts]) {
  try {
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  } catch (error) {
    console.log(`Could not delete ${folder}: ${error.message}`);
  }
}
process.exit(passed ? 0 : 1);
