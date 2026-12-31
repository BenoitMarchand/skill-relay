// Run by `npm run check-random`: goes through many more random events than `npm test` does (src/core/randomEvents.test.ts), in
// several processes at the same time. 5000 Runs unless told otherwise.
//
// npm run check-random -- [5000]
import { spawn } from "node:child_process";
import console from "node:console";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { deleteFolders } from "./realClaude.mjs";

/** As many as `npm test` goes through. */
const FEWEST = 150;
const runs = Number(process.argv[2] ?? 5000);
if (!Number.isInteger(runs) || runs < FEWEST) {
  console.log(`It needs a whole number of Runs, ${FEWEST} or more.`);
  process.exit(1);
}
// Some of the computer is left for other work.
const processes = Math.max(1, Math.min(6, Math.floor(availableParallelism() / 2), Math.floor(runs / FEWEST)));
const each = Math.ceil(runs / processes);
const folder = mkdtempSync(join(tmpdir(), "skill-relay-random-"));

const results = await Promise.all(
  Array.from({ length: processes }, (_, i) => {
    const env = { ...process.env, RANDOM_FIRST: String(i * each + 1), RANDOM_RUNS: String(each), RANDOM_REACHED: join(folder, `${i}.json`) };
    const child = spawn(process.execPath, ["node_modules/vitest/vitest.mjs", "run", "src/core/randomEvents.test.ts"], { env, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (text) => (output += text));
    return new Promise((resolve) => child.on("close", (status) => resolve({ passed: status === 0, output })));
  }),
);
const failed = results.filter(({ passed }) => !passed);
for (const { output } of failed) console.log(output);
/** How often each case came up, over all processes. */
const reached = {};
for (const file of failed.length > 0 ? [] : readdirSync(folder)) {
  for (const [name, times] of Object.entries(JSON.parse(readFileSync(join(folder, file), "utf8")))) reached[name] = (reached[name] ?? 0) + times;
}
for (const problem of deleteFolders([folder])) console.log(problem);
const rare = Object.entries(reached).filter(([, times]) => times < 5);
if (rare.length > 0) console.log(`Came up too rarely to tell anything: ${rare.map(([name, times]) => `${name} ${times}`).join(", ")}`);
// Without any count, the test didn't get to its end.
const passed = failed.length === 0 && rare.length === 0 && Object.keys(reached).length > 0;
console.log(passed ? `PASSED: ${each * processes} Runs` : "FAILED");
process.exit(passed ? 0 : 1);
