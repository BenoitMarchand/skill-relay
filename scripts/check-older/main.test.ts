import { expect, test } from "vitest";
import { createCore, type CoreDeps } from "../../src/core";
import { missed, takeTurns, type Version } from "./main";

const RUNS = 60;
const current: Version = { createCore };

/** This version, but what it writes to the Run's file goes through `change`. */
const thatWrites = (change: (text: string) => string): Version => ({
  createCore: (deps: CoreDeps) => {
    const repo = deps.repo!;
    const write = (path: string, text: string) => repo.write(path, path.startsWith(".skill-relay/runs/") ? change(text) : text);
    return createCore({ ...deps, repo: { ...repo, write } });
  },
});
/** Without the extra Steps, which come last in the file. */
const dropExtraSteps = (text: string) => text.replace(/^extraSteps:\n(?:[ -].*\n)*/m, "");

test("an older version that loses extra Steps is told", async () => {
  const { problems } = await takeTurns(thatWrites(dropExtraSteps), current, RUNS);
  expect(problems.join("\n")).toContain("The older version keeps what it doesn't know");
});

test("a file that the older version can't open is told", async () => {
  const { problems } = await takeTurns(current, thatWrites((text) => text.replace(/^steps:/m, "stages:")), RUNS);
  expect(problems.join("\n")).toContain("The Run opens");
});

test("a file where the first Step is no longer reached is told", async () => {
  const { problems } = await takeTurns(thatWrites((text) => text.replace(/^ {2}a: .*\n/m, "")), current, RUNS);
  expect(problems.join("\n")).toMatch(/The first Step has been reached|The Run opens/);
});

test("a Run that nothing happened in is no pass", async () => {
  const { reached } = await takeTurns(current, current, 1);
  expect(missed(reached).length).toBeGreaterThan(0);
  expect(missed({ ...reached, olderOpened: 0 })).toContain("olderOpened: 0");
});
