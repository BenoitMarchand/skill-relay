import { addExtraStep, isExtra, plannedStep, setState, withExtraSteps } from "./extraSteps";
import type { NextStepSuggestion } from "./nextStep";
import { findWay, skipTo, stepBefore } from "./skipSteps";
import type { Step, Workflow } from "./skillPack";
import { moveToSkill, type SkillStarter } from "./stepDetection";
import { reachableFrom } from "./walkSteps";
import { choosePath, finishStep, positionOf, type EndState, type WorkflowRun } from "./workflowRun";

interface Finish {
  stepId: string;
  /** The session where the Agent said so, and the Run before. Missing once the user says so too: nothing undoes that. */
  undo?: { session: string; before: WorkflowRun };
  advice?: NextStepSuggestion["advice"];
}

/** How the Agent would go on, now that a Step is finished. */
export interface Suggestion {
  /** The Step to go on with. Missing when the Run would end. */
  step?: Step;
  /** The Steps before it that would be skipped, in their order. */
  skipped: Step[];
  reason: string;
  /** The Run once the user follows it: with the path chosen, the extra Step added or Steps skipped, and `step` in progress. */
  accepted: WorkflowRun;
}

/**
 * The Step finished last in each Run, until the next one starts, with what the Agent suggests to go on with. One that is
 * finished only because the Agent said so can go back in progress. Kept in memory only: what the user writes while VS Code is
 * closed isn't seen, so one kept for later could reopen the wrong Step.
 */
export class AgentFinishes {
  /** By Run id. */
  private readonly finishes = new Map<string, Finish>();

  constructor(
    /** The Run's own session, even one that has ended. */
    private readonly sessionOf: (runId: string) => string | undefined,
  ) {}

  /** Finishes the Step in progress if the Agent's report is about it. One about the Step before only brings newer advice. */
  finish(
    runId: string,
    run: WorkflowRun,
    workflow: Workflow,
    session: string,
    isReported: (step: Step) => boolean,
    advice?: NextStepSuggestion["advice"],
  ): WorkflowRun {
    const position = positionOf(run, workflow);
    const last = this.lastFinished(runId, run, workflow);
    const isAboutLast = last !== undefined && isReported(last);
    // The Step after one that can still be reopened hasn't started. An extra Step may run the same Skill as the one before.
    if (position.at !== "step" || !isReported(position.step) || isAboutLast || this.reopenableByMessage(runId, run, workflow)) {
      if (isAboutLast) this.finishes.get(runId)!.advice = advice;
      return run;
    }
    this.finishes.set(runId, { stepId: position.step.id, undo: { session, before: run }, advice });
    return finishStep(run, workflow, position.step.id, "done");
  }

  /** Ends the Step in progress because the user says so, which nothing they write undoes. The Agent may still suggest how to go on. */
  endByUser(runId: string, run: WorkflowRun, workflow: Workflow, stepId: string, state: EndState): WorkflowRun {
    const ended = finishStep(run, workflow, stepId, state);
    if (ended !== run) this.finishes.set(runId, { stepId });
    return ended;
  }

  /** The user agrees that the Step is finished. Yields it, unless a message couldn't reopen it anyway. */
  confirm(runId: string, run: WorkflowRun, workflow: Workflow): Step | undefined {
    const step = this.reopenableByMessage(runId, run, workflow);
    if (step) delete this.finishes.get(runId)!.undo;
    return step;
  }

  /** The Step that can go back in progress, at least by its button. Undefined when there is none, also because the Run has gone on in another way. */
  reopenable(runId: string, run: WorkflowRun, workflow: Workflow): Step | undefined {
    if (!this.finishes.get(runId)?.undo) return undefined;
    // Another Run may have taken the session.
    if (positionOf(run, workflow).at === "end" && this.sessionOf(runId) === undefined) return undefined;
    return this.lastFinished(runId, run, workflow);
  }

  /** The Step finished last, unless the Run has gone on since. */
  private lastFinished(runId: string, run: WorkflowRun, workflow: Workflow): Step | undefined {
    const all = withExtraSteps(run, workflow);
    const step = all.workflow.steps.find(({ id }) => id === this.finishes.get(runId)?.stepId);
    if (!step || all.run.steps[step.id] !== "done") return undefined;
    const position = positionOf(run, workflow);
    const place = plannedStep(run, step.id);
    // After a loop, extra Steps from the round before may stand between the two.
    if (position.at !== "step" || isExtra(run, position.step.id)) return plannedStep(run, position.step.id) === place ? step : undefined;
    // The user may have skipped some since, as the Agent suggested.
    return stepBefore(run, workflow, workflow.steps.find(({ id }) => id === place)!, position.step.id) && step;
  }

  /**
   * The Step that a message from the user puts back in progress. None once the Run has another session, such as after `/clear`:
   * what is written there is about something else.
   */
  reopenableByMessage(runId: string, run: WorkflowRun, workflow: Workflow): Step | undefined {
    const session = this.finishes.get(runId)?.undo?.session;
    return session !== undefined && session === this.sessionOf(runId) ? this.reopenable(runId, run, workflow) : undefined;
  }

  /** What the Agent suggests, as long as it can be followed now and no Step has started since. */
  suggested(runId: string, run: WorkflowRun, workflow: Workflow): Suggestion | undefined {
    const advice = this.finishes.get(runId)?.advice;
    const last = this.lastFinished(runId, run, workflow);
    if (!advice || !last) return undefined;
    const { goOn, reason } = advice;
    if (goOn === "end") return suggestPlanned(run, workflow, last, undefined, reason);
    return "step" in goOn ? suggestPlanned(run, workflow, last, goOn.step, reason) : suggestExtra(run, workflow, last, goOn.extra, reason);
  }

  /** The Run once the user follows the suggestion to go on with this Step, or to end the Run without one. Undefined if that isn't suggested. */
  follow(runId: string, run: WorkflowRun, workflow: Workflow, stepId: string | undefined): WorkflowRun | undefined {
    const suggested = this.suggested(runId, run, workflow);
    return suggested && suggested.step?.id === stepId ? suggested.accepted : undefined;
  }

  /** Puts the Step back in progress, if it is this one when one is given. */
  reopen(runId: string, run: WorkflowRun, workflow: Workflow, stepId?: string): WorkflowRun {
    const step = this.reopenable(runId, run, workflow);
    if (!step || (stepId ?? step.id) !== step.id) return run;
    const { steps, paths, extraSteps, skipReasons } = this.finishes.get(runId)!.undo!.before;
    this.finishes.delete(runId);
    const reopened = { ...run, steps, paths, extraSteps, skipReasons };
    if (!paths) delete reopened.paths;
    if (!extraSteps) delete reopened.extraSteps;
    if (!skipReasons) delete reopened.skipReasons;
    return reopened;
  }

  /** The Step stays finished, whatever is written afterwards. */
  settle(runId: string): void {
    this.finishes.delete(runId);
  }

  /**
   * Moves the Run to the Step of a Skill that was started. One that the user typed is a message too: unless it starts the
   * next Step, or the one that the Agent suggests, the Run goes on from the Step that it reopens.
   */
  followSkill(runId: string, run: WorkflowRun, workflow: Workflow, skill: string | undefined, startedBy: SkillStarter): WorkflowRun {
    const suggested = startedBy === "user" ? this.suggested(runId, run, workflow) : undefined;
    const position = positionOf(run, workflow);
    if (suggested?.step && suggested.step.skill === skill) {
      this.settle(runId);
      // A Step that can come next may run the same Skill. Its own button may have started it, and nothing is skipped unasked.
      const ahead = position.at === "branch" ? position.step.next.map(({ step }) => step) : [position.step.id];
      const next = ahead.find((id) => workflow.steps.some((step) => step.id === id && step.skill === skill));
      if (suggested.skipped.length === 0 || next === undefined) return suggested.accepted;
      return position.at === "branch" ? choosePath(run, workflow, position.step.id, next) : run;
    }
    if (position.at === "step" && position.step.skill === skill) {
      this.settle(runId);
      return run;
    }
    if (position.at === "branch" && startedBy === "agent") {
      // It counts once the user has chosen a path, but the Agent has gone on by itself.
      const { steps } = withExtraSteps(run, workflow).workflow;
      const ahead = reachableFrom(position.step, steps);
      const finish = this.finishes.get(runId);
      if (steps.some((step) => step.id !== position.step.id && step.skill === skill && ahead.has(step.id))) delete finish?.advice;
    }
    const notStarted = position.at === "step" && this.reopenable(runId, run, workflow) ? position.step.id : undefined;
    const isMessage = startedBy === "user" && this.reopenableByMessage(runId, run, workflow);
    const from = isMessage ? this.reopen(runId, run, workflow) : run;
    const moved = skill === undefined ? from : moveToSkill(from, workflow, skill, startedBy);
    if (moved === from) return from;
    this.settle(runId);
    // After the end of the Run, another Step's Skill is for other work.
    if (position.at === "end") return run;
    // It only counted as in progress because the one before was finished.
    const isJumpedOver = notStarted !== undefined && withExtraSteps(moved, workflow).run.steps[notStarted] === "done";
    return isJumpedOver ? setState(moved, notStarted, "skipped") : moved;
  }
}

/** To add a Step that runs this Skill. */
function suggestExtra(run: WorkflowRun, workflow: Workflow, last: Step, skill: string, reason: string): Suggestion | undefined {
  const position = positionOf(run, workflow);
  // Once it is added, its start may have failed.
  const isAdded = position.at === "step" && isExtra(run, position.step.id);
  const accepted = isAdded ? run : addExtraStep(run, workflow, last.id, skill, reason);
  const { at, step } = positionOf(accepted, workflow);
  return at === "step" && isExtra(accepted, step.id) && step.skill === skill ? { step, skipped: [], reason, accepted } : undefined;
}

/** To go on with this Step of the Workflow, or to end the Run without one. Undefined when it isn't clear which Steps would be skipped. */
function suggestPlanned(run: WorkflowRun, workflow: Workflow, last: Step, to: string | undefined, reason: string): Suggestion | undefined {
  const position = positionOf(run, workflow);
  if (position.at === "end") return undefined;
  if (position.at === "step" && position.step.id === to) return { step: position.step, skipped: [], reason, accepted: run };
  const finished = workflow.steps.find(({ id }) => id === plannedStep(run, last.id))!;
  // The user may have accepted to skip some already.
  const from = position.at === "step" ? (stepBefore(run, workflow, finished, position.step.id) ?? finished) : finished;
  const way = findWay(from, to, workflow);
  // The user may have chosen another path, or has yet to start an extra Step.
  if (!way || (position.at === "step" && position.step.id !== way[0].id)) return undefined;
  const step = to === undefined ? undefined : way.at(-1);
  const skipped = step ? way.slice(0, -1) : way;
  const accepted = skipTo(run, from, skipped, step, reason);
  const after = positionOf(accepted, workflow);
  // An extra Step that an older version went back past would come first.
  const isThere = step ? after.at === "step" && after.step.id === step.id : after.at === "end";
  return isThere ? { ...(step && { step }), skipped, reason, accepted } : undefined;
}
