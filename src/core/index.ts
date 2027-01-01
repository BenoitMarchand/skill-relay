/**
 * Skill Relay Core: agent-neutral, with no VS Code dependency.
 * Agent events come in through an Agent Adapter, user actions come in from views,
 * and the state to display goes out to views.
 */

import { AgentFinishes } from "./agentFinishes";
import { EventQueue } from "./eventQueue";
import { isAbout, readNextStep } from "./nextStep";
import { Notices } from "./notices";
import { OpenRounds, type SentTo, type RoundView } from "./openRounds";
import { toSavedAnswers } from "./questionRound";
import { Recommendations, recommenderInstructions, type RecommendedOption, type RequestView } from "./recommendation";
import { ANSWER_FILE, numberedFile, PROGRESS_FILE, ProgressFiles, RUNS_FILE } from "./progressFiles";
import { listOutcomes, listProgress, listUnfinished, PROGRESS_SKILL, progressInstructions } from "./progressList";
import { listRuns, type RunSummary } from "./runList";
import { RunStore, type RepoFiles } from "./runStore";
import { showProgress, type RunProgress } from "./runProgress";
import { SessionCommands } from "./sessionCommands";
import { filesOf, runCheck, type SetupItem, type SetupStatus } from "./setup";
import type { QuestionRoundPattern, SkillPack, Workflow } from "./skillPack";
import { findInstalled, isListedAs, listedName, SkillPacks, type PackFiles, type PackProblem, type UsablePack } from "./skillPacks";
import { SkillStarts } from "./skillStarts";
import { forgetOldReasons } from "./skipSteps";
import { returnToSkipped, skippedBefore, type SkillStarter } from "./stepDetection";
import { readTicket } from "./ticket";
import type { Translate } from "./translate";
import { layOutWorkflow, type StepAction, type WorkflowGraph } from "./workflowGraph";
import { choosePath, matchRun, positionOf, startRun, type EndState, type LoadedRun, type MatchedRun, type WorkflowRun } from "./workflowRun";
import { messageOf } from "./yamlText";

export { RUNS_FOLDER, type RepoFiles } from "./runStore";
export type { SentTo, QuestionCard, RoundView } from "./openRounds";
export type { RecommendationView, RecommendedOption, RequestView } from "./recommendation";
export type { RunProgress } from "./runProgress";
export type { RunSummary } from "./runList";
export type { SetupItem, SetupStatus } from "./setup";
export { SKILL_PACKS_FOLDER, type PackFiles, type PackProblem } from "./skillPacks";
export type { SkillStarter } from "./stepDetection";
export type { GraphEdge, GraphNode, GridPosition, StepAction, WorkflowGraph } from "./workflowGraph";

export interface InstalledSkill {
  name: string;
  /** Tells apart Skills of the same name, for example the plugin a Skill comes from. */
  namespace?: string;
}

/** Something that happened in the Agent's session. */
export type AgentEvent =
  | { type: "skillStarted"; skill: InstalledSkill; startedBy: SkillStarter; session: string; /** What the user typed after the Skill's command. */ args?: string }
  /** Text the Agent wrote to the user. When it ends the Agent's turn, the Agent now waits for the user. */
  | { type: "agentMessage"; text: string; endsTurn: boolean; session: string }
  /** The user wrote to the Agent, whether by hand or through `sendAnswers`. */
  | { type: "userMessage"; session: string; /** The message is a Skill's command: the next event tells which. */ startsSkill?: true }
  /** The reply under way won't go on: the user interrupted it, or the Agent now replies to something the user didn't write. */
  | { type: "replyStopped"; session: string }
  /** The user emptied the conversation `from`: the Agent goes on in its place, under this new id. */
  | { type: "sessionReplaced"; from: string; session: string }
  /** Whether the user runs the Agent in this workspace, told at first and at each change. Not told when there is no telling. */
  | { type: "running"; running: boolean }
  /** All the sessions that are open now, wherever that is, told at first and at each change. Not told when there is no telling. */
  | { type: "openSessions"; sessions: string[] };

/** Unconfirmed when the Agent was launched but no session has shown up in time. */
export type LaunchResult = SentTo | "unconfirmed";

/** Like `LaunchResult`, but names the session where the Skill was started. */
export type StartResult = Exclude<LaunchResult, "session"> | { session: string };

/**
 * "elsewhere" when the session is open where nothing can be typed, so that the command is on the clipboard. "lost" when its
 * conversation can't be resumed, so that nothing was started.
 */
export type ContinueResult = StartResult | "elsewhere" | "lost";

/**
 * Whether a session may be used for something that is no Run's. It may not when it is a Run's, or when `startNew` opened its
 * terminal for the Run `openedFor` and that one has yet to get it.
 */
export type IsFree = (session: string, openedFor?: string) => boolean;

/** A terminal that Skill Relay opened itself. */
export interface RunTerminal {
  /** Closes it, and ends the session there if it still runs. */
  close(): void;
}

/** Skill Relay's own instructions for the Agent, in Markdown. Each Adapter installs them the way its Agent expects. */
export interface AgentInstructions {
  /** In lower case, with hyphens. */
  name: string;
  description: string;
  text: string;
}

/** What a Skill is started for. */
export interface Work {
  /** The Workflow Run's id. */
  runId: string;
  /** What to call a terminal that is opened for it. */
  name: string;
  /** What to tell the Skill about it, if anything. */
  about?: string;
  /** What to tell the Agent when a session is launched or resumed for it: how to report the end of a Step. In Markdown. */
  instructions: string;
}

/** How the Core reaches one specific Agent, whether the user runs it (Observer Mode) or the product does (Host Mode). */
export interface AgentAdapter {
  readonly name: string;
  /** What the Agent replaces with the id of its session, as in its events, when it follows installed instructions. */
  readonly ownSession: string;
  /** The Agent's version, as far as that can be told without starting it. */
  findVersion(): Promise<string | undefined>;
  /** The Skills the Agent can run. The same Skill may be listed more than once. */
  listSkills(): Promise<InstalledSkill[]>;
  /** Calls back for each event of the Agent's sessions in this workspace from now on. Returns a function that stops this. */
  followSession(listener: (event: AgentEvent) => void): () => void;
  /** Hands the text to the session, named as in its events, or else to the clipboard. */
  sendAnswers(text: string, session: string): Promise<SentTo>;
  /**
   * Starts a Skill, as `listSkills` names it, for no Run: in the only free session that can be reached in this workspace.
   * When there is none, or several, or no telling, it launches the Agent where the user can see it, and starts the Skill
   * there. Settles once it runs, or doesn't in time. In the latter case the command is on the clipboard, though the Agent may
   * still run it by itself.
   */
  startSkill(skill: InstalledSkill, isFree: IsFree): Promise<StartResult>;
  /**
   * Starts the Skill in this very session, never in another one: types it where the session is open, or resumes its
   * conversation in a terminal. "unconfirmed" when that is still under way, also from an earlier call, with the command on
   * the clipboard.
   */
  continueSession(session: string, skill: InstalledSkill, work: Work): Promise<ContinueResult>;
  /**
   * Launches the Agent as `startSkill` does, but always in a new session and terminal, even when others are open. A Skill that is
   * told something about the work is only started once the session has shown up.
   */
  startNew(skill: InstalledSkill, work: Work): Promise<StartResult>;
  /**
   * The id of the Run that `startNew` opened this session's terminal for, as long as it hasn't told which session is there: it
   * is still waiting, or has given up. Undefined for any other session, and when there is no telling.
   */
  openedFor(session: string): Promise<string | undefined>;
  /**
   * The Run's terminal, given its session if it has one. Only one that is still open and that Skill Relay opened itself, never
   * the user's own or one where the session of another Run is. Undefined when there is none, and when there is no telling.
   */
  findTerminal(runId: string, session: string | undefined, isAnotherRuns: (session: string) => boolean): Promise<RunTerminal | undefined>;
  /**
   * Installs or updates the instructions, then hands the Agent the request to follow them for, where `startSkill` would
   * start a Skill. Unless it settles as "session", the request is on the clipboard.
   */
  ask(instructions: AgentInstructions, request: string, isFree: IsFree): Promise<LaunchResult>;
  /** Installs or updates the instructions as something the user can start by name, and the Agent never starts by itself. */
  install(instructions: AgentInstructions): Promise<void>;
  /** What the user types to start a Skill, as `listSkills` names it. */
  commandOf(skill: InstalledSkill): string;
}

export interface WorkflowSummary {
  id: string;
  title: string;
}

/** The Workflows of one Skill Pack. */
export interface PackSummary {
  title: string;
  workflows: WorkflowSummary[];
}

export type ViewState = {
  /** The Skill Packs that can be used. */
  packs: PackSummary[];
  /** The Skill Packs that can't. */
  problems?: PackProblem[];
} & (
  | {
      kind: "workflows";
      /** The Workflow being viewed. */
      graph: WorkflowGraph;
      /** The Workflow Run being viewed, whose progress the graph shows. */
      run?: RunProgress;
      /** Present when a Run of this Workflow can be started. */
      start?: StartForm;
      /** Present when a Workflow can be recommended and its Run started. */
      request?: RequestView;
      /** What the user should know or do now. */
      hint?: string;
      /** How the Agent would go on. The usual actions stay available next to it. */
      suggestion?: RecommendedOption;
      /** The Question Round to answer in this Run. */
      round?: RoundView;
      /** What became of something meant for the Agent, when the user has to do something about it. */
      notice?: string;
      /** What the user can do about the notice, if anything. */
      noticeAction?: StepAction;
    }
  | {
      kind: "error";
      title: string;
      details: string[];
    }
);

/** The texts of the form that starts a Workflow Run. */
export interface StartForm {
  ticketLabel: string;
  descriptionLabel: string;
  submitLabel: string;
  /** What is wrong with the Ticket that was submitted. */
  error?: string;
}

/** Messages a view sends to the Core. */
export type FromView =
  | { type: "ready" }
  | { type: "selectWorkflow"; workflowId: string }
  | { type: "selectRun"; runId: string }
  | { type: "startRun"; workflowId: string; ticket: string; description?: string }
  /** What the user wants to do, to have a Workflow recommended for it. */
  | { type: "requestWorkflow"; text: string }
  | { type: "finishStep"; runId: string; stepId: string; state: EndState }
  /** Puts a Step that the Agent has reported as finished back in progress. */
  | { type: "reopenStep"; runId: string; stepId: string }
  /** In the Run's own session, or in a new one if it has none. */
  | { type: "startSkill"; runId: string; stepId: string }
  /** Like `startSkill`, but gives the Run a new session, whatever became of the one it has. */
  | { type: "startInNewSession"; runId: string; stepId: string }
  /** Starts the Step that the Agent suggests, if it still does, and skips those before it. Without a Step, it ends the Run. */
  | { type: "followSuggestion"; runId: string; stepId?: string }
  /** Goes back to a skipped Step, also after the end of the Run, and starts it. */
  | { type: "startSkipped"; runId: string; stepId: string }
  | { type: "choosePath"; runId: string; from: string; to: string }
  /** One Answer per card, in the same order. Blank ones are left out. */
  | { type: "sendAnswers"; roundId: string; answers: string[] };

/** Messages the Core sends to a view. */
export type ToView = { type: "state"; state: ViewState };

export interface ViewPort {
  post(message: ToView): void;
}

export interface CoreDeps {
  adapter: AgentAdapter;
  translate: Translate;
  /** The Default Skill Pack's YAML manifest. */
  defaultSkillPack: string;
  /** Whether the Steps of a Workflow may lead back to earlier ones. */
  allowLoops: boolean;
  /** Where Workflow Runs are kept. Undefined when no folder is open. */
  repo?: RepoFiles;
  /** The user's home folder, where they keep Skill Packs for all their repos. */
  home?: PackFiles;
  /** Whether git should ignore the Workflow Runs. */
  keepRunsOutOfGit: boolean;
}

/** Ready to show to the user. */
export interface MissingSkillsNotice {
  message: string;
  /** The web page that explains how to install them. */
  installUrl?: string;
}

/** Recognises nothing, so that a round is shown as it is. */
const NO_QUESTIONS: QuestionRoundPattern = { question: /(?!)/mu, recommendation: /(?!)/mu };

export function createCore({ adapter, translate, defaultSkillPack, allowLoops, repo, home, keepRunsOutOfGit }: CoreDeps) {
  const packs = new SkillPacks(defaultSkillPack, translate, allowLoops, repo, home);
  const refreshers = new Set<() => void>();
  const store = repo && new RunStore(repo, translate, () => refreshAll(), keepRunsOutOfGit);

  /** The Run the user last started, opened or switched to. It takes the next session where they start one of its Skills, if it has none. */
  let activeRunId: string | undefined;
  /** By Run id: the Skills the Agent has started while the Run waits at a branch. They count once the path is chosen. */
  const heldSkills = new Map<string, string[]>();

  const notices = new Notices();
  const openRounds = new OpenRounds(
    translate,
    adapter.name,
    (text, session) => adapter.sendAnswers(text, session),
    notices,
    () => refreshAll(),
  );
  const recommendations = new Recommendations(translate, adapter.name, (session) => starts.runOf(session) !== undefined, () => refreshAll());
  const events = new EventQueue();
  const finishes: AgentFinishes = new AgentFinishes((runId) => starts.sessionOf(runId));
  const starts = new SkillStarts({
    adapter,
    translate,
    packs,
    repo,
    notices,
    events,
    runs: {
      active: () => activeRunId,
      isUnderWay: (runId) => !!store?.runs.has(runId) && !isFinished(runId),
      matched: (runId) => matchedRun(runId),
      canReopen: (runId) => canReopen(runId),
      followSkill: (runId, skill, startedBy) => followSkill(runId, skill, startedBy),
    },
    onSessionLost: (runId) => openRounds.drop(runId),
    onChange: () => {
      recommendations.runGotSession();
      refreshAll();
    },
  });
  const commands = new SessionCommands({
    translate,
    notices,
    events,
    starts,
    finishes,
    runs: {
      update: (runId, change) => updateRun(runId, change),
      tellProgress: (runId) => {
        const run = runId === undefined ? undefined : store?.runs.get(runId);
        return runId !== undefined && run ? progressOf(runId, run) : withoutActiveRun();
      },
      switchRun: (args, session) => switchRun(args, session),
    },
    onOutcomesChange: () => publishProgress(),
  });
  /** Until the Runs and their sessions were read, there is no telling whom an event concerns. */
  const runsAreRead = store && events.hold();

  /** As of the last refresh of the setup. */
  let installedSkills: InstalledSkill[] = [];
  const progressFiles = repo && new ProgressFiles(repo, translate);
  /** What the user types to see their progress. */
  const progressCommand = adapter.commandOf({ name: PROGRESS_SKILL });
  let skillInstalled = false;
  /** Make each open view show a Run. */
  const runViewers = new Set<(runId: string) => void>();

  const refreshAll = () => {
    for (const refresh of refreshers) refresh();
    publishProgress();
  };
  const match = (run: LoadedRun): MatchedRun => matchRun(run, packs.workflows, translate);
  /** Undefined when there is no such Run. */
  const matchedRun = (runId: string): MatchedRun | undefined => {
    const run = store?.runs.get(runId);
    return run && match(run);
  };
  /** The Skill Pack of the Workflow this Run follows. */
  const packOf = (runId: string): UsablePack | undefined => {
    const run = store?.runs.get(runId);
    return run?.ok ? packs.withWorkflow(run.run.workflow) : undefined;
  };

  const summariseRuns = (): RunSummary[] => listRuns(store?.runs ?? new Map(), match, translate);
  /** In the order of their numbers: oldest first, so that a new Run doesn't change those of the others. */
  const unfinishedRuns = (): RunSummary[] => summariseRuns().filter(({ state }) => state === "unfinished").reverse();

  const progressOf = (runId: string, run: LoadedRun): string => {
    const matched = match(run);
    const pack = packOf(runId);
    if (!matched.ok || !pack) return translate("The Workflow Run {0} can't be opened", runId);
    const commandOf = (name: string) => {
      const skill = findInstalled(name, pack, installedSkills);
      return skill && adapter.commandOf(skill);
    };
    return listProgress(matched.run, matched.workflow, commandOf, translate);
  };

  /** What the Agent shows when no Run is active. */
  const withoutActiveRun = (unfinished = unfinishedRuns()): string => {
    if (unfinished.length === 0) return translate("There is no active Workflow Run. Start or open one in Skill Relay, in VS Code");
    return `${translate("There is no active Workflow Run")}\n\n${listUnfinished(unfinished, activeRunId, progressCommand, translate)}`;
  };

  /** Keeps what the Agent shows on request in line with the Runs. */
  const publishProgress = (): void => {
    if (!store) return;
    const active = activeRunId === undefined ? undefined : store.runs.get(activeRunId);
    const unfinished = unfinishedRuns();
    const seeList = `\`${progressCommand} list\``;
    const texts = new Map(unfinished.map(({ id }, i) => [numberedFile(i + 1), progressOf(id, store.runs.get(id)!)]));
    if (unfinished.length > 0) texts.set(RUNS_FILE, listUnfinished(unfinished, activeRunId, progressCommand, translate));
    if (activeRunId !== undefined && active) {
      const others = unfinished.some(({ id }) => id !== activeRunId);
      const more = others ? `\n\n${translate("More unfinished Workflow Runs: {0}", seeList)}` : "";
      texts.set(PROGRESS_FILE, progressOf(activeRunId, active) + more);
    } else if (unfinished.length > 0) {
      texts.set(PROGRESS_FILE, withoutActiveRun(unfinished));
    }
    const outcomes = commands.outcomes();
    if (outcomes.size > 0) texts.set(ANSWER_FILE, listOutcomes(outcomes));
    progressFiles?.show(texts, (path) => {
      if (path === PROGRESS_FILE) return withoutActiveRun([]);
      if (path === ANSWER_FILE) {
        const text = "Skill Relay has not answered this command. It only can while VS Code is open on this folder. {0} shows where you are";
        return `⏳ ${translate(text, `\`${progressCommand}\``)}`;
      }
      if (path === RUNS_FILE) return translate("There is no unfinished Workflow Run");
      return translate("There is no unfinished Workflow Run with this number. See {0}", seeList);
    });

    // After VS Code was reloaded, the user can switch to a Run before opening any.
    if (unfinished.length > 0 && !skillInstalled) {
      installProgressSkill().catch((error) => console.error("Skill Relay could not install its Skill:", error));
    }
  };

  const installProgressSkill = (): Promise<void> => {
    skillInstalled = true;
    return adapter.install(progressInstructions(progressCommand, adapter.ownSession));
  };

  const activate = (runId: string): void => {
    activeRunId = runId;
    publishProgress();
    installProgressSkill().catch((error) => {
      notices.set(runId, translate("The Skill {0} could not be installed in {1}: {2}", progressCommand, adapter.name, messageOf(error)));
      refreshAll();
    });
  };

  /** Follows what the user typed after the command that shows their progress: a number switches to that Run. */
  const switchRun = (args: string, session: string): void => {
    const run = /^\d+$/.test(args.trim()) ? unfinishedRuns()[Number(args) - 1] : undefined;
    if (!run) return;
    starts.link(run.id, session);
    activate(run.id);
    for (const show of runViewers) show(run.id);
    refreshAll();
  };

  const finishListeners = new Set<(run: RunSummary) => void>();

  /** Changes a Run, unless it doesn't fit its Workflow. */
  const updateRun = async (
    id: string,
    change: (run: WorkflowRun, workflow: Workflow) => WorkflowRun,
  ): Promise<void> => {
    let finishes = false;
    await store?.update(id, (run) => {
      const matched = match({ ok: true, run });
      if (!matched.ok) return run;
      const { workflow } = matched;
      const given = forgetOldReasons(run);
      const made = change(given, workflow);
      const changed = made === given ? run : forgetOldReasons(made);
      finishes = positionOf(run, workflow).at !== "end" && positionOf(changed, workflow).at === "end";
      return changed;
    });
    const finished = finishes && summariseRuns().find((run) => run.id === id);
    if (finished) for (const listener of finishListeners) listener(finished);
  };

  const isFinished = (id: string): boolean => {
    const matched = matchedRun(id);
    return !!matched?.ok && positionOf(matched.run, matched.workflow).at === "end";
  };

  /** Lets what happens next in the Agent wait until the Run is changed. */
  const beforeNextEvent = async (change: () => Promise<void>): Promise<void> => {
    const release = events.hold();
    try {
      await change();
    } finally {
      release();
    }
  };

  /** Finishes the Step in progress if the Agent says so in this message. */
  const followReport = async (runId: string, { text, endsTurn, session }: Extract<AgentEvent, { type: "agentMessage" }>): Promise<void> => {
    const matched = matchedRun(runId);
    const pack = packOf(runId);
    const report = endsTurn && matched?.ok && pack && readNextStep(text, matched.workflow, pack);
    if (!report) return;
    await beforeNextEvent(() =>
      updateRun(runId, (run, workflow) => finishes.finish(runId, run, workflow, session, (step) => isAbout(report, step, workflow, pack), report.advice)),
    );
  };

  /** Whether a message from the user in the Run's session puts a Step back in progress. */
  const canReopen = (runId: string): boolean => {
    const matched = matchedRun(runId);
    return !!matched?.ok && finishes.reopenableByMessage(runId, matched.run, matched.workflow) !== undefined;
  };

  /** Puts the Step that the Agent has reported as finished back in progress. */
  const reopen = (runId: string, stepId?: string): Promise<void> =>
    beforeNextEvent(() =>
      updateRun(runId, (run, workflow) => {
        const reopened = finishes.reopen(runId, run, workflow, stepId);
        if (reopened !== run) heldSkills.delete(runId);
        return reopened;
      }),
    );

  /** Goes on as the Agent suggests: does nothing if it no longer suggests this Step, or without one to end the Run. */
  const followSuggestion = async (runId: string, stepId: string | undefined): Promise<void> => {
    let isFollowed = false;
    await beforeNextEvent(() =>
      updateRun(runId, (run, workflow) => {
        const accepted = finishes.follow(runId, run, workflow, stepId);
        if (!accepted) return run;
        isFollowed = true;
        // What the Agent started before it suggested this was part of the finished Step.
        heldSkills.delete(runId);
        return accepted;
      }),
    );
    if (isFollowed && stepId !== undefined) await starts.startSkill(runId, stepId, { anew: false });
  };

  /** Goes back to a skipped Step and starts it: does nothing if it is no longer skipped, or can't be started now. */
  const startSkipped = async (runId: string, stepId: string): Promise<void> => {
    const matched = matchedRun(runId);
    const step = matched?.ok && skippedBefore(matched.run, matched.workflow).find(({ id }) => id === stepId);
    if (!step || starts.isBusy(runId, step)) return;
    let isBack = false;
    await beforeNextEvent(() =>
      updateRun(runId, (run, workflow) => {
        const returned = returnToSkipped(run, workflow, stepId);
        isBack = returned !== run;
        if (isBack) {
          heldSkills.delete(runId);
          finishes.settle(runId);
        }
        return returned;
      }),
    );
    if (!isBack) return;
    // Looking at a finished Run hasn't made it the active one.
    activate(runId);
    await starts.startSkill(runId, stepId, { anew: false });
  };

  /** The user has written in this session, and not to start a Skill. */
  const reopenIn = async (session: string): Promise<void> => {
    const runId = starts.lastRunOf(session);
    if (runId !== undefined && canReopen(runId)) await reopen(runId);
  };

  /** Moves a Run to the Step of a Skill that was started in its session. */
  const followSkill = async (runId: string, started: InstalledSkill, startedBy: SkillStarter): Promise<void> => {
    const pack = packOf(runId);
    const skill = pack && listedName(started, pack);
    if (skill === undefined && startedBy === "agent") return;
    await updateRun(runId, (run, workflow) => {
      const moved = finishes.followSkill(runId, run, workflow, skill, startedBy);
      if (positionOf(moved, workflow).at !== "branch") heldSkills.delete(runId);
      else if (skill !== undefined) heldSkills.set(runId, [...(heldSkills.get(runId) ?? []), skill]);
      return moved;
    });
  };

  /** What the Setup Checks and the look at the installed Skills last found. */
  let setups: { pack: UsablePack; items: SetupItem[] }[] = [];
  let lastRefresh = 0;
  let settingUp = false;
  const setupListeners = new Set<() => void>();

  const checkSkills = async (pack: SkillPack, installed: Promise<InstalledSkill[]>): Promise<SetupItem> => {
    const item = { id: "skills", label: translate("Skills installed in {0}", adapter.name) };
    try {
      const missing = missingSkills(pack, await installed);
      const { installUrl } = pack;
      if (missing.length === 0) return { ...item, passed: true };
      return { ...item, passed: false, detail: translate("Missing: {0}", missing.join(", ")), ...(installUrl && { installUrl }) };
    } catch (error) {
      return { ...item, passed: false, detail: translate("Can't be read: {0}", messageOf(error)) };
    }
  };

  /** The setup Skill, when a Setup Check of the repo fails. */
  const neededSetupSkill = ({ pack, items }: (typeof setups)[number]): string | undefined =>
    items.some(({ id, passed }) => id !== "skills" && !passed) ? pack.setupSkill : undefined;

  const missingSkills = (pack: SkillPack, installed: InstalledSkill[]): string[] =>
    pack.skills.filter((listed) => !installed.some((skill) => isListedAs(listed, skill, pack)));

  const handleAgentEvent = async (event: AgentEvent): Promise<void> => {
    if (event.type === "running") {
      starts.nowRunning(event.running);
      if (event.running) notices.agentRuns();
      return refreshAll();
    }
    if (event.type === "openSessions") return starts.nowOpen(event.sessions);
    const { session } = event;
    const followed = commands.handle(event);
    if (followed) return followed;
    if (event.type === "skillStarted") return starts.followStart(event);
    const runId = starts.runOf(session);
    switch (event.type) {
      case "sessionReplaced":
        notices.sessionReplaced(event.from, session);
        return starts.sessionReplaced(event.from, session);
      case "userMessage":
        notices.userWrote(session);
        recommendations.userWrote(session);
        openRounds.userWrote(session);
        return event.startsSkill ? undefined : reopenIn(session);
      case "agentMessage": {
        if (recommendations.agentWrote(event, packs.workflows)) return refreshAll();
        if (runId !== undefined) {
          openRounds.agentWrote(runId, event, packOf(runId)?.questionRound ?? packs.default?.questionRound ?? NO_QUESTIONS);
          return followReport(runId, event);
        }
        // The user may have ended the Run just before the Agent suggests an extra Step for it.
        const ended = starts.lastRunOf(session);
        return ended === undefined ? undefined : followReport(ended, event);
      }
    }
  };

  return {
    /** Moves each Run along with its session of the Agent. Returns a function that stops this. */
    followAgent(onError: (error: unknown) => void): () => void {
      const handle = (event: AgentEvent) => void handleAgentEvent(event).catch(onError);
      return adapter.followSession((event) => events.add(() => handle(event)));
    },

    attachView(view: ViewPort) {
      let viewed: { workflowId?: string; runId?: string } = {};
      let ticketError: string | undefined;
      const showRun = (runId: string) => {
        const run = store?.runs.get(runId);
        // The Workflow is what remains to show once the Run is deleted.
        viewed = { runId, ...(run?.ok && { workflowId: run.run.workflow }) };
      };
      runViewers.add(showRun);

      const state = (): ViewState => {
        const { workflows } = packs;
        // Without any Workflow, the first problem is the whole story: the Default Skill Pack can't be loaded.
        const [first, ...others] = packs.problems;
        if (workflows.length === 0) return { kind: "error", packs: [], ...first, ...(others.length > 0 && { problems: others }) };
        const summaries = {
          packs: packs.usable.map((pack) => ({
            title: pack.title,
            workflows: pack.workflows.map(({ id, title }) => ({ id, title: translate(title) })),
          })),
          ...(first && { problems: packs.problems }),
        };

        const viewedRun = viewed.runId === undefined ? undefined : store?.runs.get(viewed.runId);
        if (viewedRun) {
          const matched = match(viewedRun);
          if (!matched.ok) {
            return {
              kind: "error",
              title: translate("The Workflow Run {0} can't be opened", viewed.runId!),
              details: matched.errors,
              ...summaries,
            };
          }
          const { run, workflow } = matched;
          const round = openRounds.show(viewed.runId!);
          const notice = notices.get(viewed.runId!);
          const position = positionOf(run, workflow);
          // The Run may have moved on since.
          const noticeAction: StepAction | undefined =
            notice?.newSessionFor !== undefined && position.at === "step" && position.step.id === notice.newSessionFor
              ? {
                  label: translate("Start in a new session"),
                  message: { type: "startInNewSession", runId: viewed.runId!, stepId: position.step.id },
                }
              : undefined;
          return {
            kind: "workflows",
            ...summaries,
            ...showProgress(
              viewed.runId!,
              run,
              workflow,
              {
                name: adapter.name,
                hasSession: starts.sessionOf(viewed.runId!) !== undefined,
                finished: finishes.reopenable(viewed.runId!, run, workflow)?.id,
                suggested: finishes.suggested(viewed.runId!, run, workflow),
              },
              translate,
            ),
            ...(round && { round }),
            ...(notice && { notice: notice.text }),
            ...(noticeAction && { noticeAction }),
          };
        }

        const workflow = workflows.find(({ id }) => id === viewed.workflowId) ?? workflows[0];
        return {
          kind: "workflows",
          ...summaries,
          graph: layOutWorkflow(workflow, translate),
          ...(store
            ? {
                start: {
                  ticketLabel: translate("Ticket number or web address (optional)"),
                  descriptionLabel: translate("What is it about? (optional)"),
                  submitLabel: translate("Start Workflow Run"),
                  ...(ticketError && { error: ticketError }),
                },
                request: recommendations.show(packs.usable),
              }
            : { hint: translate("Open a folder to start a Workflow Run") }),
        };
      };
      const refresh = () => view.post({ type: "state", state: state() });
      refreshers.add(refresh);

      const start = async (workflowId: string, ticketText: string, description = "") => {
        const workflow = packs.workflows.find(({ id }) => id === workflowId);
        if (!workflow || !store) return;
        const ticket = readTicket(ticketText.trim());
        if (ticketText.trim() && !ticket) {
          ticketError = translate("The Ticket must be a number or a web address");
          return;
        }
        const runId = await store.add(startRun(workflow, ticket, description.trim(), new Date()));
        activate(runId);
        starts.warnOfSharedFiles(runId);
        viewed = { workflowId, runId };
        recommendations.clear();
      };

      const requestWorkflow = async (text: string) => {
        const request = text.trim();
        if (!request || packs.workflows.length === 0) return;
        const instructions = recommenderInstructions(packs.workflows);
        await recommendations.request(request, () => adapter.ask(instructions, request, starts.isFree));
      };

      const sendAnswers = async (runId: string, roundId: string, answers: string[]) => {
        const round = await openRounds.answer(runId, roundId, answers);
        if (!round) return;
        await updateRun(runId, (run, workflow) => {
          const position = positionOf(run, workflow);
          // The Answers are a message that reopens a finished Step.
          const reopened = finishes.reopenableByMessage(runId, run, workflow);
          const step = reopened?.id ?? (position.at === "end" ? undefined : position.step.id);
          return { ...run, answers: [...(run.answers ?? []), ...toSavedAnswers(round, answers, step, new Date())] };
        });
      };

      /** Undefined when the message only concerns what this view shows. */
      const handleRunMessage = (message: FromView): Promise<void> | undefined => {
        switch (message.type) {
          case "startRun":
            return start(message.workflowId, message.ticket, message.description);
          case "requestWorkflow":
            return requestWorkflow(message.text);
          case "finishStep":
            notices.needsNoSession(message.runId);
            return updateRun(message.runId, (run, workflow) =>
              finishes.endByUser(message.runId, run, workflow, message.stepId, message.state),
            );
          case "reopenStep":
            return reopen(message.runId, message.stepId);
          case "startSkill":
            return starts.startSkill(message.runId, message.stepId, { anew: false });
          case "startInNewSession":
            return starts.startSkill(message.runId, message.stepId, { anew: true });
          case "followSuggestion":
            return followSuggestion(message.runId, message.stepId);
          case "startSkipped":
            return startSkipped(message.runId, message.stepId);
          case "sendAnswers":
            return viewed.runId === undefined ? undefined : sendAnswers(viewed.runId, message.roundId, message.answers);
          case "choosePath":
            return updateRun(message.runId, (run, workflow) => {
              const chosen = choosePath(run, workflow, message.from, message.to);
              if (chosen === run) return run;
              const held = heldSkills.get(message.runId) ?? [];
              heldSkills.delete(message.runId);
              return held.reduce((moved, skill) => finishes.followSkill(message.runId, moved, workflow, skill, "agent"), chosen);
            });
        }
      };

      return {
        /** Settles once the message is dealt with. Rejects when a change can't be saved. */
        async receive(message: FromView): Promise<void> {
          if (message.type !== "ready") ticketError = undefined;
          if (message.type === "selectWorkflow") {
            const exists = packs.workflows.some(({ id }) => id === message.workflowId);
            if (exists) viewed = { workflowId: message.workflowId };
          }
          if (message.type === "selectRun" && store?.runs.has(message.runId)) {
            showRun(message.runId);
            // Looking back at a finished Run doesn't stop the work on another one.
            if (!isFinished(message.runId)) activate(message.runId);
          }
          try {
            const changing = handleRunMessage(message);
            if (changing) await changing;
          } finally {
            refresh();
          }
        },
        /** Call once the view is closed. */
        detach(): void {
          refreshers.delete(refresh);
          runViewers.delete(showRun);
        },
      };
    },

    /** Looks for the user's Skill Packs, in the repo and in their home folder. Refresh the setup afterwards. */
    async loadSkillPacks(): Promise<void> {
      if (await packs.load()) refreshAll();
    },

    /** Call every minute or so: the time in the lists tells the user how fresh it is. */
    async renewProgress(): Promise<void> {
      await progressFiles?.renew();
    },

    /** Call when VS Code closes: nothing follows the Agent from then on. */
    async close(): Promise<void> {
      // Nobody would take an outcome away once the Agent has shown it.
      commands.clear();
      await progressFiles?.close(translate("Skill Relay is not running in VS Code, so this may be out of date"));
    },

    /** Reads the Workflow Runs saved in the repo. */
    async loadRuns(): Promise<void> {
      try {
        await starts.loadSessions();
        await store?.load();
      } finally {
        runsAreRead?.();
      }
    },

    /** The Workflow Runs of the repo, newest first. */
    listRuns: summariseRuns,

    /** Whether Skill Relay opened a terminal for this Run that is still open, so that the user can be asked whether to close it. */
    async hasTerminal(runId: string): Promise<boolean> {
      return (await starts.findTerminal(runId)) !== undefined;
    },

    /**
     * Only call it when the user asks, and before the Run is deleted. Yields false when there is nothing to close any more: the
     * user may have closed the terminal or used it for another Run since they were asked.
     */
    async closeTerminal(runId: string): Promise<boolean> {
      const terminal = await starts.findTerminal(runId);
      terminal?.close();
      return terminal !== undefined;
    },

    /** Rejects when the Run's file can't be deleted. */
    async deleteRun(runId: string): Promise<void> {
      await store?.delete(runId);
      starts.unlink(runId);
      finishes.settle(runId);
      if (activeRunId === runId) activeRunId = undefined;
    },

    /** Calls back when a Run gets past its last Step here, not in a teammate's change. Returns a function that stops this. */
    onRunFinished(listener: (run: RunSummary) => void): () => void {
      finishListeners.add(listener);
      return () => void finishListeners.delete(listener);
    },

    /** Calls back whenever the list of Runs may have changed. Returns a function that stops this. */
    onRunsChange(listener: () => void): () => void {
      refreshers.add(listener);
      return () => void refreshers.delete(listener);
    },

    /** Checks the Skill Packs again and updates every view. Refresh the setup afterwards. */
    setAllowLoops(allow: boolean): void {
      packs.setAllowLoops(allow);
      refreshAll();
    },

    /** Adds the Workflow Runs to the repo's .gitignore, or removes them from it. */
    async setKeepRunsOutOfGit(keep: boolean): Promise<void> {
      await store?.setKeepOutOfGit(keep);
    },

    /** Whether the repo and the Agent are ready for each Skill Pack, as of the last refresh. */
    setupStatus(): SetupStatus[] {
      return [
        ...setups.map((setup) => {
          const { pack, items } = setup;
          const run = neededSetupSkill(setup) && { label: translate("Run Project Setup in {0}", adapter.name) };
          return { packId: pack.id, title: pack.title, items, ...(run && { run }) };
        }),
        ...packs.problems.map(({ title, details }) => ({
          packId: title,
          title,
          items: details.map((label, i) => ({ id: `problem:${i}`, label, passed: false })),
        })),
      ];
    },

    /** The files of the repo that the Setup Checks look at. Refresh when one changes. */
    setupFiles: (): string[] => [...new Set(packs.usable.flatMap(({ setupChecks }) => setupChecks.flatMap(filesOf)))],

    async refreshSetup(): Promise<void> {
      const refresh = ++lastRefresh;
      const installed = adapter.listSkills();
      // Each pack tells about a failure. Without any pack, nobody is there to.
      installed.catch(() => {});
      const found = await Promise.all(
        packs.usable.map(async (pack) => {
          const checks = repo ? pack.setupChecks.map((check) => runCheck(check, repo, translate)) : [];
          return { pack, items: await Promise.all([...checks, checkSkills(pack, installed)]) };
        }),
      );
      // A later refresh has seen newer files.
      if (refresh !== lastRefresh) return;
      setups = found;
      installedSkills = await installed.catch(() => installedSkills);
      publishProgress();
      for (const listener of setupListeners) listener();
    },

    /** Calls back after each refresh of the setup status. Returns a function that stops this. */
    onSetupChange(listener: () => void): () => void {
      setupListeners.add(listener);
      return () => void setupListeners.delete(listener);
    },

    /** Starts this Skill Pack's setup in the Agent. Yields what the user should know, if anything. */
    async runSetup(packId: string): Promise<string | undefined> {
      const setup = setups.find(({ pack }) => pack.id === packId);
      const skill = setup && neededSetupSkill(setup);
      if (!skill || settingUp) return undefined;
      settingUp = true;
      const problem = await starts.startSetup(skill, setup.pack);
      settingUp = false;
      return problem;
    },

    /** Compares the Default Skill Pack with what is installed in the Agent. Undefined when nothing is missing. */
    async findMissingSkills(): Promise<MissingSkillsNotice | undefined> {
      const pack = packs.default;
      if (!pack) return undefined;
      const { installUrl } = pack;
      const missing = missingSkills(pack, await adapter.listSkills());
      if (missing.length === 0) return undefined;
      return {
        message: translate(
          "The Default Skill Pack needs Skills that are not installed in {0}: {1}",
          adapter.name,
          missing.join(", "),
        ),
        installUrl,
      };
    },
  };
}
