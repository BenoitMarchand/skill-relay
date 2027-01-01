import type { Step, Workflow } from "./skillPack";
import { enterStep, type WorkflowRun } from "./workflowRun";

/**
 * The Steps after this one up to `to`, or up to the end of the Workflow without it. Undefined when there is no way there, or more
 * than one: then there is no telling which Steps would be skipped. A path that leads straight there is the way in any case.
 */
export function findWay(from: Step, to: string | undefined, { steps }: Workflow): Step[] | undefined {
  const byId = new Map(steps.map((step) => [step.id, step]));
  const nextOf = ({ next }: Step) => next.map(({ step }) => byId.get(step)!);
  const isThere = ({ id, next }: Step) => (to === undefined ? next.length === 0 : id === to);
  /** Without going through those in `seen`. */
  const leadsThere = (step: Step, seen: Set<string>): boolean => {
    if (isThere(step)) return true;
    if (seen.has(step.id)) return false;
    seen.add(step.id);
    return nextOf(step).some((next) => leadsThere(next, seen));
  };

  const straight = nextOf(from).find(({ id }) => id === to);
  if (straight) return [straight];
  const way: Step[] = [];
  const passed = new Set([from.id]);
  for (let step = from; way.length === 0 || !isThere(step); passed.add(step.id)) {
    const ahead = nextOf(step).filter((next) => leadsThere(next, new Set(passed)));
    if (ahead.length !== 1) return undefined;
    [step] = ahead;
    way.push(step);
  }
  return way;
}

/**
 * The Step that leads straight to `to`, when the Run has come there from `from`: that one, or the last of those after it that
 * were skipped on a suggestion. Undefined when it came there in another way.
 */
export function stepBefore(run: WorkflowRun, { steps }: Workflow, from: Step, to: string): Step | undefined {
  const seen = new Set<Step>();
  for (let step = from; !seen.has(step); ) {
    if (step.next.some((next) => next.step === to)) return step;
    seen.add(step);
    const nextId = step.next.length === 1 ? step.next[0].step : run.paths?.[step.id];
    if (nextId === undefined || run.steps[nextId] !== "skipped" || !run.skipReasons?.[nextId]) return undefined;
    step = steps.find(({ id }) => id === nextId)!;
  }
  return undefined;
}

/** Without the reasons of Steps that aren't skipped, or no longer, so that none counts when such a Step is skipped later. */
export function forgetOldReasons(run: WorkflowRun): WorkflowRun {
  const { skipReasons, ...others } = run;
  if (!skipReasons) return run;
  const kept = Object.entries(skipReasons).filter(([id]) => run.steps[id] === "skipped");
  if (kept.length === Object.keys(skipReasons).length) return run;
  return kept.length > 0 ? { ...run, skipReasons: Object.fromEntries(kept) } : others;
}

/** Skips these Steps, which follow `from` in this order, and goes on at the Step `to`, or ends the Run without it. */
export function skipTo(run: WorkflowRun, from: Step, skipped: Step[], to: Step | undefined, reason: string): WorkflowRun {
  const way = [from, ...skipped, ...(to ? [to] : [])];
  const chosen = way.slice(0, -1).flatMap(({ id, next }, i) => (next.length > 1 ? [[id, way[i + 1].id]] : []));
  const reasons = skipped.map(({ id }) => [id, reason]);
  const moved: WorkflowRun = {
    ...run,
    steps: { ...run.steps, ...Object.fromEntries(skipped.map(({ id }) => [id, "skipped"])) },
    ...(chosen.length > 0 && { paths: { ...run.paths, ...Object.fromEntries(chosen) } }),
    ...(reasons.length > 0 && { skipReasons: { ...run.skipReasons, ...Object.fromEntries(reasons) } }),
  };
  return to ? enterStep(moved, to.id) : moved;
}
