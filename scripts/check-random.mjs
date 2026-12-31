// Run by `npm run check-random`: goes through many more random events than `npm test` does (src/core/randomEvents.test.ts), in
// several processes at the same time. 5000 Runs unless told otherwise.
//
// npm run check-random -- [5000]
import { spawn } from "node:child_process";
import console from "node:console";
import { availableParallelism } from "node:os";
import process from "node:process";

/** With fewer, a process may not reach each case often enough. */
const FEWEST = 150;
const runs = Number(process.argv[2] ?? 5000);
if (!Number.isInteger(runs) || runs < FEWEST) {
  console.log(`It needs a whole number of Runs, ${FEWEST} or more.`);
  process.exit(1);
}
// Some of the computer is left for other work.
const processes = Math.max(1, Math.min(6, Math.floor(availableParallelism() / 2), Math.floor(runs / FEWEST)));
const each = Math.ceil(runs / processes);

const results = await Promise.all(
  Array.from({ length: processes }, (_, i) => {
    const env = { ...process.env, RANDOM_FIRST: String(i * each + 1), RANDOM_RUNS: String(each) };
    const child = spawn(process.execPath, ["node_modules/vitest/vitest.mjs", "run", "src/core/randomEvents.test.ts"], { env, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (text) => (output += text));
    return new Promise((resolve) => child.on("close", (status) => resolve({ passed: status === 0, output })));
  }),
);
const failed = results.filter(({ passed }) => !passed);
for (const { output } of failed) console.log(output);
console.log(failed.length > 0 ? "FAILED" : `PASSED: ${each * processes} Runs`);
process.exit(failed.length > 0 ? 1 : 0);
