import { expect, test } from "vitest";
import { parse, stringify } from "yaml";
import { createCore, type CoreDeps } from "../../src/core";
import { knowsExtraSteps, knowsSkipReasons, missed, takeTurns, type Version } from "./main";

const RUNS = 60;
const current: Version = { createCore };

type Content = Record<string, unknown> & { steps: Record<string, string>; extraSteps?: unknown };
const isRun = (path: string) => path.startsWith(".skill-relay/runs/");

/** This version, but the Run's file goes through these when it reads and writes. `before` is what the file held. */
const versionThat = ({ reads = (run) => run, writes = (run) => run }: { reads?(run: Content): object; writes?(run: Content, before: Content): object }): Version => ({
  createCore: (deps: CoreDeps) => {
    const repo = deps.repo!;
    return createCore({
      ...deps,
      repo: {
        ...repo,
        read: async (path) => {
          const text = await repo.read(path);
          return text !== undefined && isRun(path) ? stringify(reads(parse(text))) : text;
        },
        write: async (path, text) => repo.write(path, isRun(path) ? stringify(writes(parse(text), parse((await repo.read(path))!))) : text),
      },
    });
  },
});

const withoutExtras = ({ extraSteps: _, ...run }: Content) => run;
const withoutReasons = ({ skipReasons: _, ...run }: Content) => run;
const keepReasons = (run: object, { skipReasons }: Content) => ({ ...run, ...(skipReasons !== undefined && { skipReasons }) });
/** Like the versions before reasons for skipping: it doesn't see them, and keeps them in the file. */
const before80 = versionThat({ reads: withoutReasons, writes: keepReasons });
/** Like the versions before extra Steps too. */
const before79 = versionThat({
  reads: (run) => withoutReasons(withoutExtras(run) as Content),
  writes: (run, before) => keepReasons({ ...run, ...(before.extraSteps !== undefined && { extraSteps: before.extraSteps }) }, before),
});
const withSteps = (change: (steps: Record<string, string>) => object) => ({ writes: (run: Content) => ({ ...run, steps: change(run.steps) }) });
const without = (id: string) => withSteps((steps) => Object.fromEntries(Object.entries(steps).filter(([one, state]) => one !== id || state === "in progress")));

test.each([
  ["doesn't know extra Steps", before79, false, false],
  ["knows them, but no reasons for skipping", before80, true, false],
  ["knows both itself", current, true, true],
])("an older version that %s and keeps to the rules passes", async (_, older, knowsExtras, knowsReasons) => {
  expect([await knowsExtraSteps(older), await knowsSkipReasons(older)]).toEqual([knowsExtras, knowsReasons]);
  const { problems, reached } = await takeTurns(older, current, RUNS);
  expect(problems).toEqual([]);
  expect(reached.olderChangedWithExtra).toBeGreaterThan(4);
  expect(reached.olderChangedWithReasons).toBeGreaterThan(4);
});

test.each([
  ["loses the extra Steps", versionThat({ reads: withoutExtras }), current, "The older version keeps the extra Steps"],
  ["loses the reasons for skipping", versionThat({ reads: withoutReasons }), current, "The older version keeps the reasons for skipping"],
  ["loses what a later one added", versionThat({ writes: ({ fromLater: _, ...run }) => run }), current, "What a later version added is kept"],
  ["forgets the first Step", versionThat(without("a")), current, "The first Step has been reached"],
  ["forgets a Step on the way", versionThat(without("b")), current, "is over"],
  ["leaves Steps in progress", versionThat(withSteps((steps) => Object.fromEntries(Object.keys(steps).map((id) => [id, "in progress"])))), current, "At most one Step is in progress"],
  ["can't save", versionThat({ writes: () => { throw new Error("disk full"); } }), current, "No error: Error: disk full"],
  ["gets a file that it can't open", before79, versionThat({ writes: ({ steps, ...run }) => ({ ...run, stages: steps }) }), "The Run opens"],
  ["shows other states than the file holds", versionThat({ reads: (run) => ({ ...withoutExtras(run), steps: { a: "in progress" } }) }), current, "shows the states that the file holds"],
])("an older version that %s is told", async (_, older, newer, told) => {
  const { problems } = await takeTurns(older, newer, RUNS);
  expect(problems.join("\n")).toContain(told);
});

test("a check in which little happened is no pass", async () => {
  const { reached } = await takeTurns(before79, current, 1);
  expect(missed(reached, false).length).toBeGreaterThan(0);
  const all = Object.fromEntries(Object.keys(reached).map((name) => [name, 5])) as typeof reached;
  expect(missed(all, false)).toEqual([]);
  expect(missed({ ...all, olderOpened: 4 }, true)).toEqual(["olderOpened: 4"]);
  // A version that knows extra Steps takes them away when it goes back.
  expect(missed({ ...all, olderWentBackToItsPlace: 0 }, true)).toEqual([]);
});
