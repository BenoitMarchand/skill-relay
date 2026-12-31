// Run by `npm run check-reports`: goes through a few short examples with real Claude Code in temporary folders, and counts how
// often it reports the end of a Step when it should, never does, or does too early (see docs/adr/0003-agent-reports-end-of-step.md).
// It uses some of your plan, so it is never run by the tests or CI. The examples are in check-reports/examples.ts.
//
// npm run check-reports -- [--model sonnet] [--times 3] [--only "long"]
import console from "node:console";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";
import * as esbuild from "esbuild";

const { values } = parseArgs({ options: { model: { type: "string" }, times: { type: "string", default: "1" }, only: { type: "string", default: "" } } });
const times = Number(values.times);
if (!Number.isInteger(times) || times < 1 || !/^[\w.[\]-]*$/.test(values.model ?? "")) {
  console.log("--times needs a whole number, and --model the name of a model.");
  process.exit(1);
}

// Git ignores this folder.
const folder = join(process.cwd(), ".scratch");
mkdirSync(folder, { recursive: true });
const bundle = join(folder, `check-reports-${process.pid}.cjs`);
await esbuild.build({ entryPoints: ["scripts/check-reports/main.ts"], outfile: bundle, bundle: true, platform: "node", format: "cjs", logLevel: "warning" });
const { checkReports } = createRequire(import.meta.url)(bundle);
rmSync(bundle);

const { good, summary, log } = await checkReports({ ...values, times });
console.log(`\n${summary}`);
if (log) {
  // One for each run, so that none replaces what another has found.
  const logFile = join(folder, `check-reports-${values.model ?? "default"}-${new Date().toISOString().slice(0, 19).replaceAll(":", "-")}.md`);
  writeFileSync(logFile, log);
  console.log(`\nEvery reply is in ${logFile}`);
}
process.exit(good ? 0 : 1);
