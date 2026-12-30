// Run by `npm run check`, also in CI: lint, types and tests at the same time. Shows the output of each once all are done.
import { spawn } from "node:child_process";
import console from "node:console";
import process from "node:process";

const run = (name) =>
  new Promise((resolve) => {
    const child = spawn(`npm run --silent ${name}`, { shell: true, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (text) => (output += text));
    child.on("close", (status) => resolve({ name, passed: status === 0, output: output.trim() }));
  });

const results = await Promise.all(["lint", "typecheck", "test"].map(run));
for (const { name, output } of results) if (output) console.log(`--- ${name}\n${output}\n`);
for (const { name, passed } of results) console.log(`${passed ? "ok    " : "FAILED"}  ${name}`);
process.exit(results.every(({ passed }) => passed) ? 0 : 1);
