import { isExtra, withExtraSteps, withoutExtraSteps } from "./extraSteps";
import type { Step, Workflow } from "./skillPack";
import { reachableFrom } from "./walkSteps";
import { enterStep, finishStep, positionOf, stepsOnTheWay, withoutPath, type WorkflowRun } from "./workflowRun";

/** The user when they asked for this very Skill, for example by typing its command. */
export type SkillStarter = "user" | "agent";

/**
 * Moves the Run to the Step whose Skill has started: the nearest one ahead, or else one to go back to. Steps jumped over
 * count as skipped, and those after a Step gone back to as not reached.
 * Only the user chooses a path. So a Skill the Agent started moves the Run no further than the first branch on the way,
 * where it waits, and never undoes a choice.
 * When the Workflow ends here but tells how to go on, the user starting a Skill that is only on another path and never
 * leads back here is going on with the work: the Run is finished instead of taking that path.
 * No Skill Pack has seen to it that an extra Step's Skill doesn't run those of the Steps around it. So one that the Agent starts
 * counts as a part of the extra Step, and never leads back to or past an extra Step that ran the same Skill.
 */
export function moveToSkill(run: WorkflowRun, workflow: Workflow, skill: string, startedBy: SkillStarter): WorkflowRun {
  const planned = withExtraSteps(run, workflow);
  const position = positionOf(run, workflow);
  if (startedBy === "agent" && position.at === "step" && isExtra(run, position.step.id)) return run;
  const canEnter = (step: Step) => startedBy === "user" || !isExtra(run, step.id);
  const moved = move(planned.run, planned.workflow, skill, startedBy, canEnter);
  return moved === planned.run ? run : withoutExtraSteps(moved, run, workflow);
}

function move(
  run: WorkflowRun,
  workflow: Workflow,
  skill: string,
  startedBy: SkillStarter,
  canEnter: (step: Step) => boolean,
): WorkflowRun {
  const position = positionOf(run, workflow);
  if (position.at === "end") return run;
  if (position.at === "step" && position.step.skill === skill) return run;

  const trail = trailTo(position.step, run, workflow);
  for (let i = trail.length - 1; i >= 0; i--) {
    const route = findRoute(trail[i], skill, workflow);
    if (!route) continue;
    if (!canEnter(route[route.length - 1])) return run;
    if (i === trail.length - 1) return advanceAlong(run, route, startedBy);
    // Going back and then on again takes another path than the one chosen.
    if (route.length > 1 && startedBy === "agent") continue;
    if (route.length > 1 && position.step.afterwards && !leadsTo(position.step, skill, workflow)) {
      return finishStep(run, workflow, position.step.id, "done");
    }
    return advanceAlong(forgetAllBut(run, trail.slice(0, i + 1)), route, startedBy);
  }
  return run;
}

/** Whether the Step can come after one that runs the Skill. */
const leadsTo = ({ id }: Step, skill: string, { steps }: Workflow): boolean =>
  steps.some((step) => step.skill === skill && reachableFrom(step, steps).has(id));

/** The Steps the Run went through, from the first one to this one. */
function trailTo(last: Step, run: WorkflowRun, workflow: Workflow): Step[] {
  const way = stepsOnTheWay(run, workflow);
  return way.includes(last) ? way.slice(0, way.indexOf(last) + 1) : [...way, last];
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

/** The skipped Steps that the Run can go back to: those on its way, before the Step in progress. */
export function skippedBefore(given: WorkflowRun, givenWorkflow: Workflow): Step[] {
  const { run, workflow } = withExtraSteps(given, givenWorkflow);
  const way = stepsOnTheWay(run, workflow);
  const position = positionOf(run, workflow);
  // At a branch, the way ends with the Step that is over.
  const passed = position.at === "step" ? way.slice(0, Math.max(0, way.indexOf(position.step))) : way;
  return passed.filter(({ id }) => run.steps[id] === "skipped");
}

/** Puts a skipped Step in progress. Those after it count as not reached, as when its Skill is typed. Changes nothing if the Run can't go back there. */
export function returnToSkipped(run: WorkflowRun, workflow: Workflow, stepId: string): WorkflowRun {
  const planned = withExtraSteps(run, workflow);
  const step = skippedBefore(planned.run, planned.workflow).find(({ id }) => id === stepId);
  if (!step) return run;
  const kept = forgetAllBut(planned.run, trailTo(step, planned.run, planned.workflow));
  return withoutExtraSteps(enterStep(kept, stepId), run, workflow);
}

function forgetAllBut(run: WorkflowRun, steps: Step[]): WorkflowRun {
  const keep = <T>(byStep: Record<string, T>) =>
    Object.fromEntries(Object.entries(byStep).filter(([id]) => steps.some((step) => step.id === id)));
  return { ...run, steps: keep(run.steps), ...(run.paths && { paths: keep(run.paths) }) };
}
