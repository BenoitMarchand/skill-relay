import type { AgentAdapter, AgentEvent, ContinueResult, InstalledSkill, IsFree, RunTerminal, Work } from "./index";
import type { EventQueue } from "./eventQueue";
import { withExtraSteps } from "./extraSteps";
import { nextStepInstructions } from "./nextStep";
import type { Notices } from "./notices";
import { RunSessions } from "./runSessions";
import type { RepoFiles } from "./runStore";
import { SavedSessions } from "./savedSessions";
import type { SkillPack, Step } from "./skillPack";
import { findInstalled, listedName, type SkillPacks } from "./skillPacks";
import type { SkillStarter } from "./stepDetection";
import type { Translate } from "./translate";
import { aboutWork, nameRun, positionOf, type MatchedRun } from "./workflowRun";
import { messageOf } from "./yamlText";

/** What the starts need of the Workflow Runs. */
interface Runs {
  /** The id of the Run that takes the next session where the user starts one of its Skills, if it needs one. */
  active(): string | undefined;
  /** Whether there is still work to do in this Run. Not in a finished or deleted one. */
  isUnderWay(runId: string): boolean;
  /** Undefined when there is no such Run. */
  matched(runId: string): MatchedRun | undefined;
  /** Whether a message from the user in the Run's session puts a Step back in progress, even when the Run is finished. */
  canReopen(runId: string): boolean;
  /** Moves the Run along with a Skill that was started in its session. */
  followSkill(runId: string, skill: InstalledSkill, startedBy: SkillStarter): Promise<void>;
}

interface Deps {
  adapter: AgentAdapter;
  translate: Translate;
  packs: SkillPacks;
  /** Where the sessions of the Runs are kept. Undefined when no folder is open. */
  repo: RepoFiles | undefined;
  notices: Notices;
  /** Held up while it isn't clear yet which Run a session belongs to. */
  events: EventQueue;
  runs: Runs;
  /** Called for each Run that loses its session, whether it gets another one or not. */
  onSessionLost(runId: string): void;
  /** Called whenever what the views show may have changed. */
  onChange(): void;
}

/** A call to the Agent. Undefined when another start is under way. */
type SkillStart = (skill: InstalledSkill) => Promise<Unstarted | "session" | undefined>;

/** What became of a start when no session is known to have the Skill. */
type Unstarted = Exclude<ContinueResult, object>;

/** What the user should know about a start. */
interface StartProblem {
  text: string;
  /** What settles it, besides writing to the Agent. */
  until?: "running" | "started";
  /** What the Agent made of it, if it got that far. */
  result?: Unstarted;
}

const toLaunchResult = <T extends string>(result: T | { session: string }): T | "session" => (typeof result === "object" ? "session" : result);

/** Decides which session of the Agent a Skill is started in, and which Workflow Run a session belongs to. */
export class SkillStarts {
  /** A session moves only the Run it belongs to. */
  private readonly sessions: RunSessions;
  private readonly savedSessions: SavedSessions | undefined;
  /** The Runs whose Skill is being started. */
  private readonly starting = new Set<string>();
  /** Until the Agent is known not to run, it is taken to. */
  private agentRunning = true;
  private launching = false;
  /** The session that the Run being started anew had before, if any. Only means something while `startNew` is under way. */
  private earlier: string | undefined;

  constructor(private readonly deps: Deps) {
    const { repo, notices, runs, onSessionLost, onChange } = deps;
    this.sessions = new RunSessions(runs.isUnderWay, onSessionLost, () => {
      void this.savedSessions?.save();
      for (const [runId] of this.sessions.links()) notices.needsNoSession(runId);
      // What the button of the current Step does depends on it.
      onChange();
    });
    this.savedSessions = repo && new SavedSessions(repo, this.sessions);
  }

  /** Reads which session belongs to which Run, as of the last time VS Code ran. */
  async loadSessions(): Promise<void> {
    await this.savedSessions?.load();
  }

  /** Whether the user runs the Agent in this workspace. */
  nowRunning(running: boolean): void {
    this.agentRunning = running;
  }

  /** These are all the sessions that are open now. */
  nowOpen(sessions: string[]): void {
    this.sessions.nowOpen(sessions);
  }

  /** Tells the user which other Runs, at work in their open sessions, share the files with this new one, which has none yet. */
  warnOfSharedFiles(runId: string): void {
    const { runs, translate, notices } = this.deps;
    const names = this.sessions.withOpenSession().flatMap((other) => {
      const matched = runs.matched(other);
      return matched?.ok ? [nameRun(matched.run, matched.workflow, translate)] : [];
    });
    if (names.length === 0) return;
    const text = translate(
      "This Workflow Run shares its files and Git branch with others whose session is open: {0}. If they write code at the same time, they can overwrite each other's work",
      names.join(", "),
    );
    // What the user writes in the other sessions doesn't settle it.
    notices.set(runId, text, { until: "session" });
  }

  /** The Run that this session belongs to. */
  runOf(session: string): string | undefined {
    return this.sessions.runOf(session);
  }

  /** Like `runOf`, but also finds a Run that is finished, as long as no other one has taken the session. */
  lastRunOf(session: string): string | undefined {
    return this.sessions.lastRunOf(session);
  }

  /** Tells whether a session may be used for something that is no Run's. */
  readonly isFree: IsFree = (session, openedFor) => {
    const awaited = this.awaitedRun(openedFor);
    const last = this.sessions.lastRunOf(session);
    if (last !== undefined && this.deps.runs.canReopen(last)) return false;
    return this.sessions.runOf(session) === undefined && !(awaited !== undefined && this.takesNewSession(awaited));
  };

  /** The Run that a command typed in this session is about: its own, the one its terminal was opened for, or else the active one. */
  async runForCommand(session: string): Promise<string | undefined> {
    const { adapter, runs } = this.deps;
    // With its Run finished, the session belongs to none. Changing the active Run instead would take the user by surprise.
    const last = this.sessions.lastRunOf(session);
    if (last !== undefined && runs.matched(last)) return last;
    return this.awaitedRun(await adapter.openedFor(session)) ?? runs.active();
  }

  /** The Run that a session's terminal was opened for, as long as there is work to do in it. */
  private awaitedRun(openedFor: string | undefined): string | undefined {
    return openedFor !== undefined && this.deps.runs.isUnderWay(openedFor) ? openedFor : undefined;
  }

  /** The Run's own session, even one that has ended. */
  sessionOf(runId: string): string | undefined {
    return this.sessions.of(runId);
  }

  /** The Run's terminal, if Skill Relay opened it and it is still open. */
  findTerminal(runId: string): Promise<RunTerminal | undefined> {
    return this.deps.adapter.findTerminal(runId, this.sessions.of(runId), (session) => {
      // Also a finished one's: its conversation is not this Run's to end.
      const owner = this.sessions.lastRunOf(session);
      return owner !== undefined && owner !== runId;
    });
  }

  /** Gives the session to this Run. Both lose what they were linked to before. */
  link(runId: string, session: string): void {
    this.sessions.link(runId, session);
  }

  /** The Run of one session goes on in the other, if it has one. */
  sessionReplaced(from: string, session: string): void {
    // Also a finished one: a command typed there once too often must not change another Run.
    const runId = this.sessions.lastRunOf(from);
    if (this.earlier === from) this.earlier = session;
    if (runId !== undefined) this.sessions.link(runId, session);
  }

  unlink(runId: string): void {
    this.sessions.unlink(runId);
  }

  /** The user wants to go on with the Run in this session: it is the Run's if it has none, or one that has ended. */
  offerSession(runId: string, session: string): void {
    if (this.sessions.needsOne(runId)) this.sessions.link(runId, session);
  }

  /** Whether a start is under way, for this Run or anything else, so that this Step can't be started now. The user is told so. */
  isBusy(runId: string, { skill }: Step): boolean {
    if (!this.launching && this.starting.size === 0) return false;
    this.deps.notices.set(runId, this.tellBusy(skill), { until: "started" });
    return true;
  }

  private tellBusy(skill: string): string {
    const { adapter, translate } = this.deps;
    return translate("{0} is still being started for something else. Start {1} once that is done", adapter.name, skill);
  }

  /** Starts the Skill of the Step in progress, in a new session if `anew`. What goes wrong is told in a notice. */
  async startSkill(runId: string, stepId: string, { anew }: { anew: boolean }): Promise<void> {
    const { translate, notices } = this.deps;
    const found = this.findRun(runId);
    if (!found || this.starting.has(runId)) return;
    const { run, workflow, pack } = found;
    const position = positionOf(run, workflow);
    if (position.at !== "step" || position.step.id !== stepId) return;

    this.starting.add(runId);
    notices.clear(runId);
    const about = aboutWork(run, workflow, position.step);
    const work = { runId, name: nameRun(run, workflow, translate), instructions: nextStepInstructions(workflow, pack), ...(about && { about }) };
    const problem = await this.startByName(position.step.skill, pack, this.startForRun(work, anew), about);
    this.starting.delete(runId);
    if (!problem) return;
    const { text, until, result } = problem;
    const own = this.sessions.of(runId);
    notices.set(runId, text, {
      // Another session that gets going doesn't settle it, and neither does writing there.
      until: result === "unconfirmed" && own === undefined ? "session" : until,
      ...((result === "elsewhere" || result === "unconfirmed") && { session: own }),
      // A Run without a session gets a new one by the usual button.
      ...(result && own !== undefined && { newSessionFor: stepId }),
    });
  }

  /** Starts a pack's setup Skill, for no Run. Yields what the user should know, if anything. */
  async startSetup(name: string, pack: SkillPack): Promise<string | undefined> {
    const { adapter } = this.deps;
    const startIn = this.oneAtATime(async (skill) => toLaunchResult(await adapter.startSkill(skill, this.isFree)));
    return (await this.startByName(name, pack, startIn))?.text;
  }

  /** Moves the Run that the session belongs to, or that it belongs to from now on. */
  async followStart({ skill, startedBy, session }: Extract<AgentEvent, { type: "skillStarted" }>): Promise<void> {
    const { adapter, events, runs } = this.deps;
    let runId = this.sessions.runOf(session);
    if (runId === undefined && startedBy === "user") {
      // What the Agent does next may concern the Run that takes the session.
      const release = events.hold();
      try {
        const openedFor = await adapter.openedFor(session);
        // It may have become a Run's meanwhile.
        runId = this.sessions.runOf(session) ?? this.joinedRun(skill, openedFor);
        if (runId !== undefined) this.sessions.link(runId, session);
        else {
          // The Run that has ended here may go on: what comes next has to find it reopened.
          const ended = this.sessions.lastRunOf(session);
          if (ended !== undefined) await runs.followSkill(ended, skill, startedBy);
        }
      } finally {
        release();
      }
    }
    if (runId !== undefined) await runs.followSkill(runId, skill, startedBy);
  }

  /**
   * The Run that takes a session that belongs to none, now that the user has started this Skill there: the one that its
   * terminal was opened for, or else the active one.
   */
  private joinedRun(skill: InstalledSkill, openedFor: string | undefined): string | undefined {
    const { runs } = this.deps;
    const awaited = this.awaitedRun(openedFor);
    const runId = awaited ?? runs.active();
    if (runId === undefined || !runs.isUnderWay(runId)) return undefined;
    if (!(awaited === undefined ? this.sessions.needsOne(runId) : this.takesNewSession(runId))) return undefined;
    const found = this.findRun(runId);
    if (!found) return undefined;
    const name = listedName(skill, found.pack);
    // It may have been started for no Run.
    if (awaited === undefined && name === found.pack.setupSkill) return undefined;
    return withExtraSteps(found.run, found.workflow).workflow.steps.some((step) => step.skill === name) ? runId : undefined;
  }

  /** Whether the session in a terminal opened for this Run would be the Run's. */
  private takesNewSession(runId: string): boolean {
    // While its new session is being started, the Run may still have the one that this replaces.
    return this.sessions.needsOne(runId) || this.starting.has(runId);
  }

  /** The Run with its Workflow and Skill Pack. Undefined when it doesn't fit a Workflow that can be used. */
  private findRun(runId: string) {
    const matched = this.deps.runs.matched(runId);
    const pack = matched?.ok ? this.deps.packs.withWorkflow(matched.workflow.id) : undefined;
    return matched?.ok && pack ? { run: matched.run, workflow: matched.workflow, pack } : undefined;
  }

  /** Any start may launch the Agent. While one is under way, another Run or a setup starts nothing, so as not to launch it twice. */
  private oneAtATime<T>(startIn: (skill: InstalledSkill) => Promise<T>) {
    return async (skill: InstalledSkill): Promise<T | undefined> => {
      if (this.launching) return undefined;
      this.launching = true;
      try {
        return await startIn(skill);
      } finally {
        this.launching = false;
        this.deps.notices.startIsOver();
        this.deps.onChange();
      }
    };
  }

  /** The session where a Skill was started for this Run is the Run's from then on. */
  private linkTo<T extends string>(runId: string, result: T | { session: string }): T | "session" {
    if (typeof result === "object") this.sessions.link(runId, result.session);
    return toLaunchResult(result);
  }

  /** Starts a Skill for this Run in its own session. When it has none, or always if `anew`, it gets a new one. */
  private startForRun(work: Work, anew: boolean) {
    const { adapter } = this.deps;
    return this.oneAtATime(async (skill) => {
      const { runId } = work;
      const own = anew ? undefined : this.sessions.of(runId);
      if (own !== undefined) {
        const result = await adapter.continueSession(own, skill, work);
        // It is the Run's already, unless another one has taken its place meanwhile.
        return typeof result === "object" && result.session === own ? "session" : this.linkTo(runId, result);
      }
      this.earlier = this.sessions.of(runId);
      const result = await adapter.startNew(skill, work);
      if (result === "unconfirmed") {
        // The Skill was started meanwhile: in the new session after all, or in one of the user's.
        if (this.sessions.of(runId) !== this.earlier) return "session";
        // It may still show up. The Run then takes it, as one without a session does.
        this.sessions.unlink(runId);
      }
      return this.linkTo(runId, result);
    });
  }

  /** Starts one of a pack's Skills with this call to the Agent. Yields what the user should know, if anything. */
  private async startByName(name: string, pack: SkillPack, startIn: SkillStart, about?: string): Promise<StartProblem | undefined> {
    const { adapter, translate } = this.deps;
    try {
      const skill = findInstalled(name, pack, await adapter.listSkills());
      if (!skill) return { text: translate("The Skill {0} is not installed in {1}", name, adapter.name) };
      const ranBefore = this.agentRunning;
      const result = await startIn(skill);
      if (result === undefined) return { text: this.tellBusy(name), until: "started" };
      if (result === "clipboard") {
        return { text: translate("The command that starts {0} is on the clipboard: paste it into {1}", name, adapter.name), result };
      }
      if (result === "elsewhere") {
        const text = translate(
          "This Workflow Run's session is open where Skill Relay can't type. The command that starts {0} is on the clipboard: paste it there. Or start in a new session, which doesn't know what was said in this one",
          name,
        );
        return { text, result };
      }
      if (result === "lost") {
        const text = translate(
          "The conversation of this Workflow Run can't be resumed. You can start {0} in a new session, which doesn't know what was said before",
          name,
        );
        return { text, result };
      }
      // An Agent that ran before, out of reach, says nothing about the launched one. One that got going just too late has its
      // command, unless that was still to be typed.
      if (result === "unconfirmed" && (about || ranBefore || !this.agentRunning)) {
        const text = about
          ? translate(
              "{0} has not started yet. Look at its new terminal: it may be waiting for your reply, or may not be installed. The command that starts {1} is on the clipboard: paste it once {0} runs",
              adapter.name,
              name,
            )
          : translate(
              "{0} has not started yet. Look at its new terminal: it may be waiting for your reply, or may not be installed. If it then starts without {1}, paste the command: it is on the clipboard",
              adapter.name,
              name,
            );
        // With what the work is about, the command is still to be pasted once the Agent runs.
        return { text, ...(!about && { until: "running" }), result };
      }
      return undefined;
    } catch (error) {
      return { text: translate("{0} could not be started: {1}", name, messageOf(error)) };
    }
  }
}
