/**
 * Skill Relay Core: agent-neutral, with no VS Code dependency.
 * Agent events come in through an Agent Adapter, user actions come in from views,
 * and the state to display goes out to views.
 */

import { EventQueue } from "./eventQueue";
import { Notices } from "./notices";
import { OpenRounds, type SentTo, type RoundView } from "./openRounds";
import { toSavedAnswers } from "./questionRound";
import { Recommendations, recommenderInstructions, type RequestView } from "./recommendation";
import { numberedFile, PROGRESS_FILE, ProgressFiles, RUNS_FILE } from "./progressFiles";
import { listProgress, listUnfinished, PROGRESS_SKILL, progressInstructions } from "./progressList";
import { listRuns, type RunSummary } from "./runList";
import { RunStore, type RepoFiles } from "./runStore";
import { showProgress, type RunProgress } from "./runProgress";
import { RunSessions } from "./runSessions";
import { SavedSessions } from "./savedSessions";
import { filesOf, runCheck, type SetupItem, type SetupStatus } from "./setup";
import type { QuestionRoundPattern, SkillPack, Workflow } from "./skillPack";
import { findInstalled, isListedAs, listedName, SkillPacks, type PackFiles, type PackProblem, type UsablePack } from "./skillPacks";
import { moveToSkill, type SkillStarter } from "./stepDetection";
import { readTicket } from "./ticket";
import type { Translate } from "./translate";
import { layOutWorkflow, type StepAction, type WorkflowGraph } from "./workflowGraph";
import { aboutWork, choosePath, finishStep, matchRun, nameRun, positionOf, startRun, type LoadedRun, type MatchedRun, type WorkflowRun } from "./workflowRun";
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
  | { type: "userMessage"; session: string }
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
}

/** How the Core reaches one specific Agent, whether the user runs it (Observer Mode) or the product does (Host Mode). */
export interface AgentAdapter {
  readonly name: string;
  /** The Agent's version, as far as that can be told without starting it. */
  findVersion(): Promise<string | undefined>;
  /** The Skills the Agent can run. The same Skill may be listed more than once. */
  listSkills(): Promise<InstalledSkill[]>;
  /** Calls back for each event of the Agent's sessions in this workspace from now on. Returns a function that stops this. */
  followSession(listener: (event: AgentEvent) => void): () => void;
  /** Hands the text to the session, named as in its events, or else to the clipboard. */
  sendAnswers(text: string, session: string): Promise<SentTo>;
  /**
   * Starts a Skill, as `listSkills` names it, in this session. When there is no such session any more, in the only one the
   * user runs in this workspace. When that isn't clear, the command goes to the clipboard. When this session, or without it
   * every one, runs where it can't be reached, the Agent is launched, as `launch` does.
   */
  startSkill(skill: InstalledSkill, session: string | undefined): Promise<StartResult>;
  /**
   * Launches the Agent where the user can see it, and starts the Skill there. Settles once it runs, or doesn't in time. In
   * the latter case the command is on the clipboard, though the Agent may still run it by itself. When the Agent turns out to
   * run already, this does what `startSkill` does without a session.
   */
  launch(skill: InstalledSkill): Promise<StartResult>;
  /**
   * Starts the Skill in this very session, never in another one: types it where the session is open, or resumes its
   * conversation in a terminal. "unconfirmed" when that is still under way, also from an earlier call, with the command on
   * the clipboard.
   */
  continueSession(session: string, skill: InstalledSkill, work: Work): Promise<ContinueResult>;
  /**
   * Launches the Agent as `launch` does, but always in a new session and terminal, even when others are open. A Skill that is
   * told something about the work is only started once the session has shown up.
   */
  startNew(skill: InstalledSkill, work: Work): Promise<StartResult>;
  /**
   * The id of the Run that `startNew` opened this session's terminal for, as long as it hasn't told which session is there: it
   * is still waiting, or has given up. Undefined for any other session, and when there is no telling.
   */
  openedFor(session: string): Promise<string | undefined>;
  /**
   * Installs or updates the instructions, then hands the Agent the request to follow them for, as `startSkill` does. But
   * when this session can't be reached, the only one that can is used before the Agent is launched. Unless it settles as
   * "session", the request is on the clipboard.
   */
  ask(instructions: AgentInstructions, request: string, session: string | undefined): Promise<LaunchResult>;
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
  | { type: "finishStep"; runId: string; stepId: string; state: "done" | "skipped" }
  /** In the Run's own session, or in a new one if it has none. */
  | { type: "startSkill"; runId: string; stepId: string }
  /** Like `startSkill`, but gives the Run a new session, whatever became of the one it has. */
  | { type: "startInNewSession"; runId: string; stepId: string }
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

const toLaunchResult = <T extends string>(result: T | { session: string }): T | "session" => (typeof result === "object" ? "session" : result);

/** Recognises nothing, so that a round is shown as it is. */
const NO_QUESTIONS: QuestionRoundPattern = { question: /(?!)/mu, recommendation: /(?!)/mu };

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
  const recommendations = new Recommendations(translate, adapter.name, () => refreshAll());
  /** A session moves only the Run it belongs to. */
  const sessions = new RunSessions(
    (runId) => !!store?.runs.has(runId) && !isFinished(runId),
    (runId) => openRounds.drop(runId),
    () => {
      void savedSessions?.save();
      for (const [runId] of sessions.links()) notices.needsNoSession(runId);
      // What the button of the current Step does depends on it.
      refreshAll();
    },
  );
  const savedSessions = repo && new SavedSessions(repo, sessions);
  const events = new EventQueue();
  /** Until the Runs and their sessions were read, there is no telling whom an event concerns. */
  const runsAreRead = store && events.hold();
  /** The Agent's session last heard from. */
  let lastSession: string | undefined;
  /** The Runs whose Skill is being started. */
  const starting = new Set<string>();
  /** Until the Agent is known not to run, it is taken to. */
  let agentRunning = true;
  let launching = false;

  /** As of the last refresh of the setup. */
  let installedSkills: InstalledSkill[] = [];
  const progressFiles = repo && new ProgressFiles(repo, translate);
  /** What the user types to see their progress. */
  const progressCommand = adapter.commandOf({ name: PROGRESS_SKILL });
  let skillInstalled = false;
  /** Make each open view show a Run. */
  const runViewers = new Set<(runId: string) => void>();
  /** The Agent's sessions that are about to reply with the list, which is no part of their work. */
  const listing = new Set<string>();

  const refreshAll = () => {
    for (const refresh of refreshers) refresh();
    publishProgress();
  };
  const match = (run: LoadedRun): MatchedRun => matchRun(run, packs.workflows, translate);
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

  /** Keeps what the Agent shows on request in line with the Runs. */
  const publishProgress = (): void => {
    if (!store) return;
    const active = activeRunId === undefined ? undefined : store.runs.get(activeRunId);
    const unfinished = unfinishedRuns();
    const seeList = `\`${progressCommand} list\``;
    const texts = new Map(unfinished.map(({ id }, i) => [numberedFile(i + 1), progressOf(id, store.runs.get(id)!)]));
    const list = listUnfinished(unfinished, activeRunId, progressCommand, translate);
    if (unfinished.length > 0) texts.set(RUNS_FILE, list);
    if (activeRunId !== undefined && active) {
      const others = unfinished.some(({ id }) => id !== activeRunId);
      const more = others ? `\n\n${translate("More unfinished Workflow Runs: {0}", seeList)}` : "";
      texts.set(PROGRESS_FILE, progressOf(activeRunId, active) + more);
    } else if (unfinished.length > 0) {
      texts.set(PROGRESS_FILE, `${translate("There is no active Workflow Run")}\n\n${list}`);
    }
    progressFiles?.show(texts, (path) => {
      if (path === PROGRESS_FILE) return translate("There is no active Workflow Run. Start or open one in Skill Relay, in VS Code");
      if (path === RUNS_FILE) return translate("There is no unfinished Workflow Run");
      return translate("There is no unfinished Workflow Run with this number. See {0}", seeList);
    });

    // After VS Code was reloaded, the user can switch to a Run before opening any.
    if (unfinished.length > 0 && !skillInstalled) {
      installProgressSkill().catch((error) => console.error("Skill Relay could not install its Skill:", error));
    }
  };

  /**
   * The Run that takes a session that belongs to none, now that the user has started this Skill there: the one that its
   * terminal was opened for, or else the active one.
   */
  const joinedRun = (skill: InstalledSkill, openedFor: string | undefined): string | undefined => {
    const isAwaited = openedFor !== undefined && !!store?.runs.has(openedFor) && !isFinished(openedFor);
    const runId = isAwaited ? openedFor : activeRunId;
    if (runId === undefined || isFinished(runId)) return undefined;
    // While its new session is being started, the Run may still have the one that this replaces.
    if (!sessions.needsOne(runId) && !(isAwaited && starting.has(runId))) return undefined;
    const run = store?.runs.get(runId);
    const matched = run && match(run);
    const pack = matched?.ok ? packs.withWorkflow(matched.workflow.id) : undefined;
    const name = pack && listedName(skill, pack);
    return matched?.ok && matched.workflow.steps.some((step) => step.skill === name) ? runId : undefined;
  };

  const installProgressSkill = (): Promise<void> => {
    skillInstalled = true;
    return adapter.install(progressInstructions(progressCommand));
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
    sessions.link(run.id, session);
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
      const changed = change(run, workflow);
      finishes = positionOf(run, workflow).at !== "end" && positionOf(changed, workflow).at === "end";
      return changed;
    });
    const finished = finishes && summariseRuns().find((run) => run.id === id);
    if (finished) for (const listener of finishListeners) listener(finished);
  };

  const isFinished = (id: string): boolean => {
    const run = store?.runs.get(id);
    const matched = run && match(run);
    return !!matched?.ok && positionOf(matched.run, matched.workflow).at === "end";
  };

  const followSkill = async (runId: string, skill: string, startedBy: SkillStarter): Promise<void> =>
    updateRun(runId, (run, workflow) => {
      const moved = moveToSkill(run, workflow, skill, startedBy);
      if (positionOf(moved, workflow).at === "branch") heldSkills.set(runId, [...(heldSkills.get(runId) ?? []), skill]);
      else heldSkills.delete(runId);
      return moved;
    });

  /** Any start may launch the Agent. While one is under way, another Run or a setup starts nothing, so as not to launch it twice. */
  const oneAtATime =
    <T>(startIn: (skill: InstalledSkill) => Promise<T>) =>
    async (skill: InstalledSkill): Promise<T | undefined> => {
      if (launching) return undefined;
      launching = true;
      try {
        return await startIn(skill);
      } finally {
        launching = false;
        notices.startIsOver();
        refreshAll();
      }
    };
  const launch = oneAtATime(async (skill) => toLaunchResult(await adapter.launch(skill)));
  const startInSession = (session: string | undefined) =>
    oneAtATime(async (skill) => toLaunchResult(await adapter.startSkill(skill, session)));
  /** The session where a Skill was started for this Run is the Run's from then on. */
  const linkTo = <T extends string>(runId: string, result: T | { session: string }): T | "session" => {
    if (typeof result === "object") sessions.link(runId, result.session);
    return toLaunchResult(result);
  };
  /** Starts a Skill for this Run in its own session. When it has none, or always if `anew`, it gets a new one. */
  const startForRun = (work: Work, anew: boolean) =>
    oneAtATime(async (skill) => {
      const { runId } = work;
      const own = anew ? undefined : sessions.of(runId);
      if (own !== undefined) return linkTo(runId, await adapter.continueSession(own, skill, work));
      const earlier = sessions.of(runId);
      const result = await adapter.startNew(skill, work);
      if (result === "unconfirmed") {
        // The Skill was started meanwhile: in the new session after all, or in one of the user's.
        if (sessions.of(runId) !== earlier) return "session";
        // It may still show up. The Run then takes it, as one without a session does.
        sessions.unlink(runId);
      }
      return linkTo(runId, result);
    });

  /** Starts one of a pack's Skills with this call to the Agent. Yields what the user should know, if anything. */
  const startByName = async (
    name: string,
    pack: SkillPack,
    startIn: SkillStart,
    about?: string,
  ): Promise<StartProblem | undefined> => {
    try {
      const skill = findInstalled(name, pack, await adapter.listSkills());
      if (!skill) return { text: translate("The Skill {0} is not installed in {1}", name, adapter.name) };
      const ranBefore = agentRunning;
      const result = await startIn(skill);
      if (result === undefined) {
        const text = translate("{0} is still being started for something else. Start {1} once that is done", adapter.name, name);
        return { text, until: "started" };
      }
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
      if (result === "unconfirmed" && (about || ranBefore || !agentRunning)) {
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
  };

  /** Starts the Skill of the Step in progress, in a new session if `anew`. What goes wrong is told in a notice. */
  const startSkill = async (runId: string, stepId: string, { anew }: { anew: boolean }): Promise<void> => {
    const run = store?.runs.get(runId);
    const matched = run && match(run);
    const pack = packOf(runId);
    if (!matched?.ok || !pack || starting.has(runId)) return;
    const position = positionOf(matched.run, matched.workflow);
    if (position.at !== "step" || position.step.id !== stepId) return;

    starting.add(runId);
    notices.clear(runId);
    const about = aboutWork(matched.run, matched.workflow, position.step);
    const work = { runId, name: nameRun(matched.run, matched.workflow, translate), ...(about && { about }) };
    const problem = await startByName(position.step.skill, pack, startForRun(work, anew), about);
    starting.delete(runId);
    if (!problem) return;
    const { text, until, result } = problem;
    const own = sessions.of(runId);
    notices.set(runId, text, {
      // Another session that gets going doesn't settle it, and neither does writing there.
      until: result === "unconfirmed" && own === undefined ? "session" : until,
      ...((result === "elsewhere" || result === "unconfirmed") && { session: own }),
      // A Run without a session gets a new one by the usual button.
      ...(result && own !== undefined && { newSessionFor: stepId }),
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
      agentRunning = event.running;
      if (agentRunning) notices.agentRuns();
      return refreshAll();
    }
    if (event.type === "openSessions") return sessions.nowOpen(event.sessions);
    const { session } = event;
    if (event.type === "skillStarted") {
      const { skill, startedBy, args } = event;
      const showsProgress = skill.namespace === undefined && skill.name === PROGRESS_SKILL;
      if (showsProgress) listing.add(session);
      else listing.delete(session);
      if (showsProgress) return startedBy === "user" && args ? switchRun(args, session) : undefined;
    }
    if (event.type === "userMessage") listing.delete(session);
    if (event.type === "agentMessage" && listing.has(session)) {
      if (event.endsTurn) listing.delete(session);
      return;
    }
    if (event.type === "skillStarted") return followStart(event);
    const runId = sessions.runOf(session);
    lastSession = session;
    switch (event.type) {
      case "userMessage":
        notices.userWrote(session);
        recommendations.userWrote(session);
        return openRounds.userWrote(session);
      case "agentMessage":
        if (recommendations.agentWrote(event, packs.workflows)) return refreshAll();
        if (runId === undefined) return;
        return openRounds.agentWrote(runId, event, packOf(runId)?.questionRound ?? packs.default?.questionRound ?? NO_QUESTIONS);
    }
  };

  /** Moves the Run that the session belongs to, or that it belongs to from now on. */
  const followStart = async ({ skill: started, startedBy, session }: Extract<AgentEvent, { type: "skillStarted" }>): Promise<void> => {
    let runId = sessions.runOf(session);
    if (runId === undefined && startedBy === "user") {
      // What the Agent does next may concern the Run that takes the session.
      const release = events.hold();
      try {
        const openedFor = await adapter.openedFor(session);
        // It may have become a Run's meanwhile.
        runId = sessions.runOf(session) ?? joinedRun(started, openedFor);
        if (runId !== undefined) sessions.link(runId, session);
      } finally {
        release();
      }
    }
    if (runId === undefined) return;
    const pack = packOf(runId);
    const skill = pack && listedName(started, pack);
    if (skill !== undefined) await followSkill(runId, skill, startedBy);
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
          const graph = layOutWorkflow(workflow, translate);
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
            ...showProgress(graph, viewed.runId!, run, workflow, { name: adapter.name, hasSession: sessions.of(viewed.runId!) !== undefined }, translate),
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
        viewed = { workflowId, runId };
        recommendations.clear();
      };

      const requestWorkflow = async (text: string) => {
        const request = text.trim();
        if (!request || packs.workflows.length === 0) return;
        const instructions = recommenderInstructions(packs.workflows);
        await recommendations.request(request, () => adapter.ask(instructions, request, lastSession));
      };

      const answer = async (runId: string, roundId: string, answers: string[]) => {
        const round = await openRounds.answer(runId, roundId, answers);
        if (!round) return;
        await updateRun(runId, (run, workflow) => {
          const position = positionOf(run, workflow);
          const step = position.at === "end" ? undefined : position.step.id;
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
              finishStep(run, workflow, message.stepId, message.state),
            );
          case "startSkill":
            return startSkill(message.runId, message.stepId, { anew: false });
          case "startInNewSession":
            return startSkill(message.runId, message.stepId, { anew: true });
          case "sendAnswers":
            return viewed.runId === undefined ? undefined : answer(viewed.runId, message.roundId, message.answers);
          case "choosePath":
            return updateRun(message.runId, (run, workflow) => {
              const chosen = choosePath(run, workflow, message.from, message.to);
              if (chosen === run) return run;
              const held = heldSkills.get(message.runId) ?? [];
              heldSkills.delete(message.runId);
              return held.reduce((moved, skill) => moveToSkill(moved, workflow, skill, "agent"), chosen);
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
      await progressFiles?.close(translate("Skill Relay is not running in VS Code, so this may be out of date"));
    },

    /** Reads the Workflow Runs saved in the repo. */
    async loadRuns(): Promise<void> {
      try {
        await savedSessions?.load();
        await store?.load();
      } finally {
        runsAreRead?.();
      }
    },

    /** The Workflow Runs of the repo, newest first. */
    listRuns: summariseRuns,

    /** Rejects when the Run's file can't be deleted. */
    async deleteRun(runId: string): Promise<void> {
      await store?.delete(runId);
      sessions.unlink(runId);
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
      const problem = await startByName(skill, setup.pack, agentRunning ? startInSession(lastSession) : launch);
      settingUp = false;
      return problem?.text;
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
