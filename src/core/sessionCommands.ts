import type { AgentFinishes } from "./agentFinishes";
import type { EventQueue } from "./eventQueue";
import type { AgentEvent } from "./index";
import type { Notices } from "./notices";
import { PROGRESS_SKILL, readStepCommand, tellEnded } from "./progressList";
import type { Step, Workflow } from "./skillPack";
import type { SkillStarts } from "./skillStarts";
import type { Translate } from "./translate";
import { nameInRun, positionOf, type EndState, type WorkflowRun } from "./workflowRun";
import { messageOf } from "./yamlText";

/** What the commands need of the Workflow Runs. */
interface Runs {
  /** Changes a Run, unless it doesn't fit its Workflow. */
  update(runId: string, change: (run: WorkflowRun, workflow: Workflow) => WorkflowRun): Promise<void>;
  /** Where this Run stands, for the Agent to show. Without a Run, how to get to one. */
  tellProgress(runId: string | undefined): string;
  /** Switches to the unfinished Run whose number the user typed, if there is one. */
  switchRun(args: string, session: string): void;
}

interface Deps {
  translate: Translate;
  notices: Notices;
  /** Held up until a command has changed its Run. */
  events: EventQueue;
  starts: SkillStarts;
  finishes: AgentFinishes;
  runs: Runs;
  /** Called whenever `outcomes` may have changed. */
  onOutcomesChange(): void;
}

/** A reply of the Agent with what Skill Relay has to say, which is no part of its work. */
interface Reply {
  /** What became of the command about the current Step. */
  outcome?: string;
  /** The Step to start once the reply is over. */
  toStart?: { runId: string; stepId: string };
}

/** Does what the user types after the command that shows their progress, such as `done`, and has the Agent tell what became of it. */
export class SessionCommands {
  /** By session: the replies that aren't over yet. */
  private readonly replies = new Map<string, Reply>();

  constructor(private readonly deps: Deps) {}

  /** By session: what the Agent is to reply there. */
  outcomes(): Map<string, string> {
    return new Map([...this.replies].flatMap(([session, { outcome }]) => (outcome === undefined ? [] : [[session, outcome]])));
  }

  /** Forgets every reply that isn't over yet. */
  clear(): void {
    this.replies.clear();
    this.deps.onOutcomesChange();
  }

  /** Takes in what happened in a session. Undefined when it is part of the Agent's work, and so still to be dealt with. */
  handle(event: Extract<AgentEvent, { session: string }>): Promise<void> | undefined {
    const { session } = event;
    switch (event.type) {
      case "skillStarted": {
        this.replyIsOver(session);
        const { skill } = event;
        return skill.namespace === undefined && skill.name === PROGRESS_SKILL ? this.follow(event) : undefined;
      }
      case "userMessage":
        this.replyIsOver(session);
        return undefined;
      case "replyStopped":
        this.replyIsOver(session);
        return Promise.resolve();
      case "agentMessage": {
        const reply = this.replies.get(session);
        if (!reply) return undefined;
        if (!event.endsTurn) return Promise.resolve();
        this.replyIsOver(session);
        const { toStart } = reply;
        return toStart ? this.deps.starts.startSkill(toStart.runId, toStart.stepId, { anew: false }) : Promise.resolve();
      }
    }
  }

  private async follow({ startedBy, args, session }: Extract<AgentEvent, { type: "skillStarted" }>): Promise<void> {
    const reply: Reply = {};
    this.replies.set(session, reply);
    if (startedBy !== "user" || !args) return;
    const command = readStepCommand(args);
    if (!command) return this.deps.runs.switchRun(args, session);
    await this.carryOut(reply, session, (runId) => (command === "start" ? this.planStart(reply, runId, session) : this.endStep(runId, command)));
  }

  /** Does what the user typed for the session's Run, or else for the active one, and has the Agent tell what `act` says of it. */
  private async carryOut(reply: Reply, session: string, act: (runId: string) => Promise<string | undefined>): Promise<void> {
    const { translate, events, starts, runs, onOutcomesChange } = this.deps;
    // What happens next, such as the next Step's start, comes after it.
    const release = events.hold();
    let runId: string | undefined;
    const tell = (text: string) => {
      reply.outcome = `${text}\n\n${runs.tellProgress(runId)}`;
      onOutcomesChange();
    };
    try {
      runId = await starts.runForCommand(session);
      tell((runId !== undefined && (await act(runId))) || translate("Nothing has changed"));
    } catch (error) {
      tell(translate("Nothing has changed: {0}", messageOf(error)));
      throw error;
    } finally {
      release();
    }
  }

  /** Ends the current Step, as its buttons do. While the one before could still go back in progress, "done" is about that one. */
  private async endStep(runId: string, state: EndState): Promise<string | undefined> {
    const { translate, notices, finishes, runs } = this.deps;
    let outcome: string | undefined;
    notices.needsNoSession(runId);
    await runs.update(runId, (run, workflow) => {
      const confirmed = state === "done" && finishes.confirm(runId, run, workflow);
      if (confirmed) {
        outcome = tellEnded(nameInRun(confirmed, run, workflow, translate), state, translate);
        return run;
      }
      const position = positionOf(run, workflow);
      if (position.at !== "step") return run;
      outcome = tellEnded(nameInRun(position.step, run, workflow, translate), state, translate);
      return finishes.endByUser(runId, run, workflow, position.step.id, state);
    });
    return outcome;
  }

  /** As the Run's file says now. */
  private async stepInProgress(runId: string): Promise<{ step: Step; name: string } | undefined> {
    let found = undefined as { step: Step; name: string } | undefined;
    await this.deps.runs.update(runId, (run, workflow) => {
      const position = positionOf(run, workflow);
      if (position.at === "step") found = { step: position.step, name: nameInRun(position.step, run, workflow, this.deps.translate) };
      return run;
    });
    return found;
  }

  /** Has the current Step started once the Agent has replied: what is typed there before could get in the way of the reply. */
  private async planStart(reply: Reply, runId: string, session: string): Promise<string | undefined> {
    const { translate, starts } = this.deps;
    const found = await this.stepInProgress(runId);
    if (!found) return undefined;
    starts.offerSession(runId, session);
    reply.toStart = { runId, stepId: found.step.id };
    const text =
      starts.sessionOf(runId) === session
        ? "Skill Relay starts {0} once this reply is over. If nothing happens, look at Skill Relay in VS Code"
        : "Skill Relay starts {0} in the Workflow Run's own session once this reply is over. If nothing happens, look at Skill Relay in VS Code";
    return translate(text, found.name);
  }

  /** What waited for the reply goes with it: the next command must not get its outcome. */
  private replyIsOver(session: string): void {
    const reply = this.replies.get(session);
    this.replies.delete(session);
    if (reply?.outcome !== undefined) this.deps.onOutcomesChange();
  }
}
