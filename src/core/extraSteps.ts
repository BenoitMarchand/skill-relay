import type { Step, Workflow } from "./skillPack";
import type { EndState, StepState, WorkflowRun } from "./workflowRun";

/**
 * A Step added to one Workflow Run. The planned Steps are saved as if it weren't there, so that an older version, which doesn't
 * know extra Steps, still finds the Run where it goes on afterwards.
 */
export interface ExtraStep {
  /** Different from those of the Workflow's Steps. */
  id: string;
  skill: string;
  /** The id of the Workflow's Step that it follows. Several after the same one run in the order of the list. */
  after: string;
  state: StepState;
  /** Why the Agent suggested it. */
  reason: string;
}

const extraStep = ({ extraSteps = [] }: WorkflowRun, stepId: string): ExtraStep | undefined => extraSteps.find(({ id }) => id === stepId);

export const isExtra = (run: WorkflowRun, stepId: string): boolean => extraStep(run, stepId) !== undefined;

/** The Workflow's Step whose place this one shares: its own, or for an extra Step, the one that it follows. */
export const plannedStep = (run: WorkflowRun, stepId: string): string => extraStep(run, stepId)?.after ?? stepId;

/**
 * The same Run and Workflow, as if the extra Steps had been planned: each in its place, where the last one after a Step leads on
 * as that Step did. For all that only reads where a Run stands. These can be given again: that changes nothing. What is
 * changed in this Run has to go through `withoutExtraSteps` before it is saved.
 */
export function withExtraSteps(run: WorkflowRun, workflow: Workflow): { run: WorkflowRun; workflow: Workflow } {
  const { extraSteps, ...planned } = run;
  if (!extraSteps) return { run, workflow };
  // An older version may have taken the Run back to before its place, or to the Step that it follows, which then comes first.
  const extras = extraSteps.filter(({ after, state }) => run.steps[after] && !(state === "in progress" && run.steps[after] === "in progress"));

  const steps = workflow.steps.flatMap(({ next, afterwards, ...step }): Step[] => {
    const chain = [step, ...extras.filter(({ after }) => after === step.id).map(({ id, skill }) => ({ id, skill, ...workflow.skillTexts.get(skill) }))];
    return chain.map((one, i) =>
      i === chain.length - 1 ? { ...one, ...(afterwards && { afterwards }), next } : { ...one, next: [{ step: chain[i + 1].id }] },
    );
  });
  const lastAfter = (id: string) => extras.filter(({ after }) => after === id).at(-1)?.id ?? id;
  // The planned Step in progress only comes after the extra one.
  const waits = extras.some(({ state }) => state === "in progress");
  const states = [
    ...Object.entries(run.steps).filter(([, state]) => !waits || state !== "in progress"),
    ...extras.map(({ id, state }) => [id, state] as const),
  ];
  return {
    run: {
      ...planned,
      steps: Object.fromEntries(states),
      ...(run.paths && { paths: Object.fromEntries(Object.entries(run.paths).map(([from, to]) => [lastAfter(from), to])) }),
    },
    workflow: { ...workflow, steps },
  };
}

/** Takes over in the Run what was changed in the one from `withExtraSteps`. An extra Step that is no longer reached is forgotten. */
export function withoutExtraSteps(changed: WorkflowRun, run: WorkflowRun, workflow: Workflow): WorkflowRun {
  if (!run.extraSteps) return changed;
  const extraSteps = run.extraSteps.flatMap((extra) => (changed.steps[extra.id] ? [{ ...extra, state: changed.steps[extra.id] }] : []));
  const paths = changed.paths && Object.fromEntries(Object.entries(changed.paths).map(([from, to]) => [plannedStep(run, from), to]));
  const steps = Object.fromEntries(Object.entries(changed.steps).filter(([id]) => !isExtra(run, id)));

  const current = extraSteps.find(({ state }) => state === "in progress");
  if (current) {
    const { next } = workflow.steps.find(({ id }) => id === current.after)!;
    const goesOnAt = next.length === 1 ? next[0].step : paths?.[current.after];
    if (goesOnAt) steps[goesOnAt] = "in progress";
  }
  return { ...changed, steps, ...(paths && { paths }), ...(extraSteps.length > 0 && { extraSteps }) };
}

/** Puts a new extra Step in progress after this one, which may be an extra one too. The Run goes on afterwards where it stands now. */
export function addExtraStep(run: WorkflowRun, workflow: Workflow, afterId: string, skill: string, reason: string): WorkflowRun {
  const { extraSteps = [] } = run;
  const isTaken = (id: string) => isExtra(run, id) || workflow.steps.some((step) => step.id === id);
  let number = 1;
  while (isTaken(`${skill}-extra-${number}`)) number++;
  const added: ExtraStep = { id: `${skill}-extra-${number}`, skill, after: plannedStep(run, afterId), state: "in progress", reason };
  // One still in progress is out of sight, since an older version took the Run back past it. It must not come back later.
  return { ...run, extraSteps: [...extraSteps.filter(({ state }) => state !== "in progress"), added] };
}

/** Gives a Step this state, whether it is an extra one or not, and changes nothing else. */
export function setState(run: WorkflowRun, stepId: string, state: EndState): WorkflowRun {
  if (!isExtra(run, stepId)) return { ...run, steps: { ...run.steps, [stepId]: state } };
  return { ...run, extraSteps: run.extraSteps?.map((extra) => (extra.id === stepId ? { ...extra, state } : extra)) };
}
