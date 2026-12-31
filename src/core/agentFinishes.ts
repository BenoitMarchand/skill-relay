import type { NextStepSuggestion } from "./nextStep";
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

/** The Step that the Agent would go on with, now that the one before is finished. */
export interface SuggestedStep {
  step: Step;
  reason: string;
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
    // The Step after one that can still be reopened hasn't started.
    if (position.at !== "step" || !isReported(position.step) || this.reopenableByMessage(runId, run, workflow)) {
      const last = this.lastFinished(runId, run, workflow);
      if (last && isReported(last)) this.finishes.get(runId)!.advice = advice;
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
    const step = workflow.steps.find(({ id }) => id === this.finishes.get(runId)?.stepId);
    if (!step || run.steps[step.id] !== "done") return undefined;
    const position = positionOf(run, workflow);
    const isNext = position.at === "step" && step.next.some((next) => next.step === position.step.id);
    return isNext || position.step.id === step.id ? step : undefined;
  }

  /**
   * The Step that a message from the user puts back in progress. None once the Run has another session, such as after `/clear`:
   * what is written there is about something else.
   */
  reopenableByMessage(runId: string, run: WorkflowRun, workflow: Workflow): Step | undefined {
    const session = this.finishes.get(runId)?.undo?.session;
    return session !== undefined && session === this.sessionOf(runId) ? this.reopenable(runId, run, workflow) : undefined;
  }

  /** The Step that the Agent suggests, as long as it can be started now and none has been since. */
  suggested(runId: string, run: WorkflowRun, workflow: Workflow): SuggestedStep | undefined {
    const advice = this.finishes.get(runId)?.advice;
    if (!advice || advice.goOn === "end" || !("step" in advice.goOn) || !this.lastFinished(runId, run, workflow)) return undefined;
    const { step: id } = advice.goOn;
    const position = positionOf(run, workflow);
    const canStart = position.at === "branch" ? position.step.next.some(({ step }) => step === id) : position.at === "step" && position.step.id === id;
    const step = canStart && workflow.steps.find((one) => one.id === id);
    return step ? { step, reason: advice.reason } : undefined;
  }

  /** Puts the Step back in progress, if it is this one when one is given. */
  reopen(runId: string, run: WorkflowRun, workflow: Workflow, stepId?: string): WorkflowRun {
    const step = this.reopenable(runId, run, workflow);
    if (!step || (stepId ?? step.id) !== step.id) return run;
    const { steps, paths } = this.finishes.get(runId)!.undo!.before;
    this.finishes.delete(runId);
    const reopened = { ...run, steps, paths };
    if (!paths) delete reopened.paths;
    return reopened;
  }

  /** The Step stays finished, whatever is written afterwards. */
  settle(runId: string): void {
    this.finishes.delete(runId);
  }

  /**
   * Moves the Run to the Step of a Skill that was started. One that the user typed is a message too: unless it starts the
   * next Step, or the one that the Agent suggests at a branch, the Run goes on from the Step that it reopens.
   */
  followSkill(runId: string, run: WorkflowRun, workflow: Workflow, skill: string | undefined, startedBy: SkillStarter): WorkflowRun {
    const position = positionOf(run, workflow);
    if (position.at === "step" && position.step.skill === skill) {
      this.settle(runId);
      return run;
    }
    if (position.at === "branch" && startedBy === "agent") {
      // It counts once the user has chosen a path, but the Agent has gone on by itself.
      const ahead = reachableFrom(position.step, workflow.steps);
      const finish = this.finishes.get(runId);
      if (workflow.steps.some((step) => step !== position.step && step.skill === skill && ahead.has(step.id))) delete finish?.advice;
    }
    const suggested = startedBy === "user" ? this.suggested(runId, run, workflow)?.step : undefined;
    if (position.at === "branch" && suggested && suggested.skill === skill) {
      this.settle(runId);
      return choosePath(run, workflow, position.step.id, suggested.id);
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
    const isJumpedOver = notStarted !== undefined && moved.steps[notStarted] === "done";
    return isJumpedOver ? { ...moved, steps: { ...moved.steps, [notStarted]: "skipped" } } : moved;
  }
}
