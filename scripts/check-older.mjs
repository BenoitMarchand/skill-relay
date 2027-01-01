// Run by `npm run check-older`: lets this version and an older one take turns with the files of random Workflow Runs, as
// teammates do, and says whether both can go on with them. The last release is the older one, unless you name another version.
//
// npm run check-older -- [origin/develop]
import console from "node:console";
import { rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import process from "node:process";
import * as esbuild from "esbuild";
import { lastRelease, withVersion } from "./otherVersion.mjs";

const RUNS = 1500;
const ref = process.argv[2] ?? lastRelease();

/** Bundles the file and loads what it exports. */
async function load(entryPoint, name) {
  const outfile = join(process.cwd(), ".scratch", `check-older-${name}-${process.pid}.cjs`);
  try {
    await esbuild.build({ entryPoints: [entryPoint], outfile, bundle: true, platform: "node", format: "cjs", logLevel: "warning" });
    return createRequire(import.meta.url)(outfile);
  } finally {
    rmSync(outfile, { force: true });
  }
}

const { problems, reached, olderKnows, olderKnowsReasons, missing } = await withVersion(ref, async (folder) => {
  const [{ takeTurns, missed }, newer, older] = await Promise.all([
    load("scripts/check-older/main.ts", "main"),
    load("src/core/index.ts", "newer"),
    load(join(folder, "src/core/index.ts"), "older"),
  ]);
  const result = await takeTurns(older, newer, RUNS);
  return { ...result, missing: missed(result.reached, result.olderKnows) };
});
console.log(`${RUNS} Runs, taking turns with ${ref}, which ${olderKnows ? "knows extra Steps too" : "doesn't know extra Steps"} and ${olderKnowsReasons ? "knows" : "doesn't know"} reasons for skipping: ${JSON.stringify(reached)}`);
for (const problem of problems.slice(0, 5)) console.log(`\n${problem}`);
if (missing.length > 0) console.log(`\nCame up too rarely to tell anything: ${missing.join(", ")}`);
const passed = problems.length === 0 && missing.length === 0;
console.log(passed ? "PASSED" : `FAILED: ${problems.length} Runs with a problem`);
process.exit(passed ? 0 : 1);
