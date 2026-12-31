// Run by `npm run test-on-develop`: runs tests of this branch on the code of `develop`, to show that they fail without the change.
// Name the test files, and the new files that they need, such as a helper: these are copied there first.
//
// npm run test-on-develop -- [--ref v0.4.0] src/core/some.test.ts src/core/itsHelper.ts
import { spawnSync } from "node:child_process";
import console from "node:console";
import { cpSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";
import { withVersion } from "./otherVersion.mjs";

const { values, positionals: files } = parseArgs({ allowPositionals: true, options: { ref: { type: "string", default: "origin/develop" } } });
const tests = files.filter((file) => /\.test\.tsx?$/.test(file));
if (tests.length === 0) {
  console.log("Name at least one test file.");
  process.exit(1);
}
const status = await withVersion(values.ref, async (folder) => {
  for (const file of files) cpSync(file, join(folder, file));
  return spawnSync(process.execPath, [resolve("node_modules/vitest/vitest.mjs"), "run", ...tests], { cwd: folder, stdio: "inherit" }).status;
});
process.exit(status ?? 1);
