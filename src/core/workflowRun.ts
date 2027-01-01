import { isExtra, plannedStep, setState, withExtraSteps, type ExtraStep } from "./extraSteps";
import { stepName, type Step, type Workflow } from "./skillPack";
import { ticketName } from "./ticket";
import type { Translate } from "./translate";
import { reachableFrom } from "./walkSteps";
import { isMapping, messageOf, parseYaml } from "./yamlText";

const STEP_STATES = ["in progress", "done", "skipped"] as const;
export type StepState = (typeof STEP_STATES)[number];
/** What a Step that is over can be. */
export type EndState = Exclude<StepState, "in progress">;

/** One execution of a Workflow, exactly as its file in the repo describes it. */
export interface WorkflowRun {
  /** The Workflow's id, which starts with the Skill Pack's name and a `/` when a user added the pack. */
  workflow: string;
  /** A number such as `#4`, or a web address. */
  ticket?: string;
  /** What the work is about, in the user's words. */
  description?: string;
  startedAt: string;
  /** By Step id, only the Workflow's own. A Step that isn't listed has not been reached. */
  steps: Record<string, StepState>;
  /** The path chosen at each branch: from Step id to Step id. */
  paths?: Record<string, string>;
  /** The Steps added to this Run only. */
  extraSteps?: ExtraStep[];
  /** By Step id: why the Agent suggested skipping it. Means nothing for a Step that isn't skipped, or no longer. */
  skipReasons?: Record<string, string>;
  /** What the user answered to the Agent's Question Rounds, oldest first. */
  answers?: SavedAnswer[];
}

/** Kept with its question, so that the decision can be understood later. */
export interface SavedAnswer {
  /** The Step's id. Missing when the Run had ended. */
  step?: string;
  answeredAt: string;
  question: string;
  recommendation?: string;
  answer: string;
}

/** Where a Workflow Run stands, extra Steps included: at a Step, at a branch waiting for the user's choice, or finished after its last Step. */
export type RunPosition = { at: "step" | "branch"; step: Step } | { at: "end"; step: Step };

export type LoadedRun = { ok: true; run: WorkflowRun } | { ok: false; errors: string[] };

/** A Run together with the Workflow it follows. */
export type MatchedRun = { ok: true; run: WorkflowRun; workflow: Workflow } | { ok: false; errors: string[] };

export function startRun(workflow: Workflow, ticket: string | undefined, description: string, now: Date): WorkflowRun {
  return {
    workflow: workflow.id,
    ...(ticket && { ticket }),
    ...(description && { description }),
    startedAt: now.toISOString(),
    steps: { [workflow.steps[0].id]: "in progress" },
  };
}

/**
 * What to tell the Agent about the work when it starts this Step's Skill, if anything. Only the first one needs it: the others
 * go on from there, and may take it for something else, such as what to compare with in a review.
 */
export function aboutWork({ ticket, description }: WorkflowRun, { steps }: Workflow, step: Step): string | undefined {
  if (step.id !== steps[0].id) return undefined;
  return [ticket, description].filter(Boolean).join("\n\n") || undefined;
}

const NAME_LENGTH = 40;

/** What the terminal of this Run is called, and the Run itself in messages: its Workflow, with what tells it apart from other Runs. */
export function nameRun({ ticket, description, startedAt }: WorkflowRun, { title }: Workflow, translate: Translate): string {
  if (ticket) return `${translate(title)} ${toTitleText(ticketName(ticket))}`;
  const started = new Date(startedAt).toLocaleString(undefined, { dateStyle: "short", timeStyle: "medium" });
  const [firstLine] = description?.trim().split(/[\r\n]/) ?? [];
  if (!firstLine) return `${translate(title)}: ${started}`;
  const detail = toTitleText(firstLine);
  // Other Runs may start alike.
  return `${translate(title)}: ${detail}${detail.endsWith("…") ? ` (${started})` : ""}`;
}

/** Fit for a title: short, in one line and without control characters, since anyone may have written the Run's file. */
function toTitleText(text: string): string {
  const characters = [...text.replace(/[\p{Cc}\s]+/gu, " ").trim()];
  return characters.length > NAME_LENGTH ? `${characters.slice(0, NAME_LENGTH - 1).join("")}…` : characters.join("");
}

export function positionOf(given: WorkflowRun, givenWorkflow: Workflow): RunPosition {
  const { run, workflow } = withExtraSteps(given, givenWorkflow);
  const { steps } = workflow;
  const inProgress = steps.find(({ id }) => run.steps[id] === "in progress");
  if (inProgress) return { at: "step", step: inProgress };
  const undecided = steps.find(({ id, next }) => run.steps[id] && next.length > 1 && !run.paths?.[id]);
  return undecided ? { at: "branch", step: undecided } : { at: "end", step: stepsOnTheWay(run, workflow).at(-1)! };
}

/**
 * From the first Step along the paths chosen, up to the first branch without one or back to a Step already passed.
 * An older Run may have gone on from a Step that now ends the Workflow: its way goes on at the next Step it reached.
 * One that leads back to the way isn't such a Step, but left from an earlier round of a loop.
 */
export function stepsOnTheWay(given: WorkflowRun, givenWorkflow: Workflow): Step[] {
  const { run, workflow } = withExtraSteps(given, givenWorkflow);
  const { steps } = workflow;
  const way: Step[] = [];
  const leadsBack = (step: Step) => {
    const reached = reachableFrom(step, steps);
    return way.some(({ id }) => reached.has(id));
  };
  const reachedPastEnd = () => steps.find((step) => run.steps[step.id] && !leadsBack(step));
  const stepAfter = (step: Step): Step | undefined => {
    if (step.next.length === 0) return reachedPastEnd();
    const nextId = step.next.length === 1 ? step.next[0].step : run.paths?.[step.id];
    return steps.find(({ id }) => id === nextId);
  };
  let step: Step | undefined = steps[0];
  while (step && !way.includes(step)) {
    way.push(step);
    step = stepAfter(step);
  }
  return way;
}

/** The Steps that the Run has reached or that are still to come on its way, in that order. */
export function stepsInOrder(given: WorkflowRun, givenWorkflow: Workflow): Step[] {
  const { run, workflow } = withExtraSteps(given, givenWorkflow);
  const way = stepsOnTheWay(run, workflow);
  // A loop may have led back to before Steps that are done.
  return [...workflow.steps.filter((step) => run.steps[step.id] && !way.includes(step)), ...way];
}

/**
 * What to call a Step of this Run: with how many times its Skill has run by then, from the second time on. That counts the Steps
 * which the Run shows: one that it went back to counts once, since what came before isn't kept.
 */
export function nameInRun({ id }: Step, given: WorkflowRun, givenWorkflow: Workflow, translate: Translate): string {
  const { run, workflow } = withExtraSteps(given, givenWorkflow);
  const step = workflow.steps.find((one) => one.id === id)!;
  const name = stepName(step, translate);
  const ran = stepsInOrder(run, workflow).filter(({ id, skill }) => skill === step.skill && (run.steps[id] === "done" || run.steps[id] === "in progress"));
  const times = ran.findIndex((one) => one.id === id) + 1;
  if (times < 2) return name;
  // The whole text, since a language may put the number elsewhere.
  const texts: Partial<Record<Intl.LDMLPluralRule, string>> = { one: "{0} ({1}st time)", two: "{0} ({1}nd time)", few: "{0} ({1}rd time)" };
  return translate(texts[new Intl.PluralRules("en", { type: "ordinal" }).select(times)] ?? "{0} ({1}th time)", name, String(times));
}

/** Ends a Step and starts the next one, unless the user has to choose it. Changes nothing if it isn't in progress. */
export function finishStep(run: WorkflowRun, workflow: Workflow, stepId: string, state: EndState): WorkflowRun {
  const position = positionOf(run, workflow);
  if (position.at !== "step" || position.step.id !== stepId) return run;
  const finished = setState(run, stepId, state);
  // The planned Steps already stand where the Run goes on.
  if (isExtra(run, stepId)) return finished;
  const { next } = workflow.steps.find(({ id }) => id === stepId)!;
  return next.length === 1 ? enterStep(finished, next[0].step) : finished;
}

/** Takes a path at a branch. Changes nothing if the Run isn't waiting there. */
export function choosePath(run: WorkflowRun, workflow: Workflow, from: string, to: string): WorkflowRun {
  const position = positionOf(run, workflow);
  if (position.at !== "branch" || position.step.id !== from) return run;
  if (!position.step.next.some(({ step }) => step === to)) return run;
  return enterStep({ ...run, paths: { ...run.paths, [plannedStep(run, from)]: to } }, to);
}

/** A loop may enter a Step again: the path once chosen there no longer counts. */
export function enterStep(run: WorkflowRun, stepId: string): WorkflowRun {
  return withoutPath({ ...run, steps: { ...run.steps, [stepId]: "in progress" } }, stepId);
}

/** Forgets the path chosen at a branch. */
export function withoutPath(run: WorkflowRun, stepId: string): WorkflowRun {
  if (!run.paths?.[stepId]) return run;
  return { ...run, paths: Object.fromEntries(Object.entries(run.paths).filter(([from]) => from !== stepId)) };
}

/**
 * Reads a Workflow Run's file. An invalid one yields every error found, ready to show to the user.
 * Keys it doesn't know are kept, so that saving the Run again doesn't lose what a newer version wrote.
 */
export function readRun(text: string, translate: Translate): LoadedRun {
  let root: unknown;
  try {
    root = parseYaml(text);
  } catch (error) {
    return { ok: false, errors: [translate("Invalid YAML: {0}", messageOf(error))] };
  }
  if (!isMapping(root)) return { ok: false, errors: [translate("The Run file must be a mapping")] };

  const errors: string[] = [];
  const { workflow, ticket, description, startedAt, steps, paths = {}, extraSteps = [], skipReasons = {}, answers = [] } = root;
  const isText = (value: unknown) => typeof value === "string" && value.trim() !== "";
  const checkState = (path: string, state: unknown) => {
    if (STEP_STATES.some((known) => known === state)) return;
    errors.push(translate('"{0}" must be one of: {1}', path, STEP_STATES.join(", ")));
  };

  if (!isText(workflow)) errors.push(translate('"{0}" must be non-empty text', "workflow"));
  if (ticket !== undefined && !isText(ticket)) errors.push(translate('"{0}" must be non-empty text', "ticket"));
  if (description !== undefined && !isText(description)) errors.push(translate('"{0}" must be non-empty text', "description"));
  if (typeof startedAt !== "string" || Number.isNaN(Date.parse(startedAt))) {
    errors.push(translate('"{0}" must be a date', "startedAt"));
  }
  if (!isMapping(steps) || Object.keys(steps).length === 0) {
    errors.push(translate('"{0}" must be a non-empty mapping', "steps"));
  } else {
    for (const [id, state] of Object.entries(steps)) checkState(`steps.${id}`, state);
  }
  if (!isMapping(paths)) {
    errors.push(translate('"{0}" must be a mapping', "paths"));
  } else {
    for (const [id, to] of Object.entries(paths)) {
      if (!isText(to)) errors.push(translate('"{0}" must be non-empty text', `paths.${id}`));
    }
  }
  if (!Array.isArray(extraSteps)) {
    errors.push(translate('"{0}" must be a list', "extraSteps"));
  } else {
    for (const [i, extra] of extraSteps.entries()) {
      const path = `extraSteps[${i}]`;
      if (!isMapping(extra)) {
        errors.push(translate('"{0}" must be a mapping', path));
        continue;
      }
      for (const key of ["id", "skill", "after", "reason"]) {
        if (!isText(extra[key])) errors.push(translate('"{0}" must be non-empty text', `${path}.${key}`));
      }
      checkState(`${path}.state`, extra.state);
    }
  }
  if (!isMapping(skipReasons)) {
    errors.push(translate('"{0}" must be a mapping', "skipReasons"));
  } else {
    for (const [id, reason] of Object.entries(skipReasons)) {
      if (!isText(reason)) errors.push(translate('"{0}" must be non-empty text', `skipReasons.${id}`));
    }
  }
  // Only ever added to, so what each one holds doesn't matter here.
  if (!Array.isArray(answers)) errors.push(translate('"{0}" must be a list', "answers"));
  return errors.length > 0 ? { ok: false, errors } : { ok: true, run: root as unknown as WorkflowRun };
}

/** Finds the Run's Workflow, which may have changed or gone since. Errors are ready to show to the user. */
export function matchRun(loaded: LoadedRun, workflows: Workflow[], translate: Translate): MatchedRun {
  if (!loaded.ok) return loaded;
  const { run } = loaded;
  const workflow = workflows.find(({ id }) => id === run.workflow);
  if (!workflow) {
    return { ok: false, errors: [translate('There is no Workflow "{0}" in any Skill Pack', run.workflow)] };
  }
  const errors = findMismatches(run, workflow, translate);
  if (errors.length === 0) return { ok: true, run, workflow };
  const summary = translate("This Workflow Run doesn't fit its Workflow, which may have changed since it was started");
  return { ok: false, errors: [summary, ...errors] };
}

function findMismatches(run: WorkflowRun, { steps }: Workflow, translate: Translate): string[] {
  const noSuchStep = (path: string, id: string) => translate('"{0}": there is no Step "{1}" in this Workflow', path, id);
  const byId = new Map(steps.map((step) => [step.id, step]));
  const ids = new Set(byId.keys());
  return [
    ...Object.keys(run.steps).flatMap((id) => (byId.has(id) ? [] : [noSuchStep(`steps.${id}`, id)])),
    ...Object.entries(run.paths ?? {}).flatMap(([from, to]) => {
      const path = `paths.${from}`;
      const step = byId.get(from);
      if (!step) return [noSuchStep(path, from)];
      if (step.next.some((next) => next.step === to)) return [];
      return [translate('"{0}": no path leads to the Step "{1}"', path, to)];
    }),
    ...(run.extraSteps ?? []).flatMap(({ id, after }, i) => {
      const isTaken = ids.has(id);
      ids.add(id);
      return [
        ...(isTaken ? [translate('"{0}": "{1}" is already used', `extraSteps[${i}].id`, id)] : []),
        ...(byId.has(after) ? [] : [noSuchStep(`extraSteps[${i}].after`, after)]),
      ];
    }),
  ];
}
