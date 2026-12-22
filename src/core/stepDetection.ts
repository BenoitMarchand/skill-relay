import type { Step, Workflow } from "./skillPack";
import { enterStep, positionOf, withoutPath, type WorkflowRun } from "./workflowRun";

/** The user when they asked for this very Skill, for example by typing its command. */
export type SkillStarter = "user" | "agent";

/**
 * Moves the Run to the Step whose Skill has started: the nearest one ahead, or else one to go back to. Steps jumped over
 * count as skipped, and those after a Step gone back to as not reached.
 * Only the user chooses a path. So a Skill the Agent started moves the Run no further than the first branch on the way,
 * where it waits, and never undoes a choice.
 */
export function moveToSkill(run: WorkflowRun, workflow: Workflow, skill: string, startedBy: SkillStarter): WorkflowRun {
  const position = positionOf(run, workflow);
  if (position.at === "end") return run;
  if (position.at === "step" && position.step.skill === skill) return run;

  const trail = trailTo(position.step, run, workflow);
  for (let i = trail.length - 1; i >= 0; i--) {
    const route = findRoute(trail[i], skill, workflow);
    if (!route) continue;
    if (i === trail.length - 1) return advanceAlong(run, route, startedBy);
    // Going back and then on again takes another path than the one chosen.
    if (route.length > 1 && startedBy === "agent") continue;
    return advanceAlong(forgetAllBut(run, trail.slice(0, i + 1)), route, startedBy);
  }
  return run;
}

/** The Steps the Run went through, from the first one to this one. */
function trailTo(last: Step, run: WorkflowRun, { steps }: Workflow): Step[] {
  const trail: Step[] = [];
  let step: Step | undefined = steps[0];
  while (step && step !== last && !trail.includes(step)) {
    trail.push(step);
    const nextId: string | undefined = step.next.length === 1 ? step.next[0].step : run.paths?.[step.id];
    step = steps.find(({ id }) => id === nextId);
  }
  return [...trail, last];
}

/** The shortest way from a Step to one that runs the Skill, both included. */
function findRoute(from: Step, skill: string, { steps }: Workflow): Step[] | undefined {
  const routes = [[from]];
  const seen = new Set([from.id]);
  for (const route of routes) {
    const last = route[route.length - 1];
    if (last.skill === skill) return route;
    for (const { step: id } of last.next) {
      if (seen.has(id)) continue;
      seen.add(id);
      routes.push([...route, steps.find((step) => step.id === id)!]);
    }
  }
  return undefined;
}

function advanceAlong(run: WorkflowRun, route: Step[], startedBy: SkillStarter): WorkflowRun {
  let moved = run;
  for (const [i, { id, next }] of route.slice(0, -1).entries()) {
    const state = moved.steps[id];
    if (state === undefined) moved = { ...moved, steps: { ...moved.steps, [id]: "skipped" } };
    if (state === "in progress") moved = { ...moved, steps: { ...moved.steps, [id]: "done" } };
    if (next.length < 2) continue;
    if (startedBy === "agent") return withoutPath(moved, id);
    moved = { ...moved, paths: { ...moved.paths, [id]: route[i + 1].id } };
  }
  return enterStep(moved, route[route.length - 1].id);
}

function forgetAllBut(run: WorkflowRun, steps: Step[]): WorkflowRun {
  const keep = <T>(byStep: Record<string, T>) =>
    Object.fromEntries(Object.entries(byStep).filter(([id]) => steps.some((step) => step.id === id)));
  return { ...run, steps: keep(run.steps), ...(run.paths && { paths: keep(run.paths) }) };
}
