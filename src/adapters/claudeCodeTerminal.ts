import type { ContinueResult, IsFree, LaunchResult, RunTerminal, SentTo, StartResult, Work } from "../core";
import { inProjects, liveSessions, openSessions, runningIn, type RunningSession } from "./claudeCodeRunning";
import { clearedSessions, projectOf } from "./claudeCodeSession";
import { instructionOptions } from "./launchInstructions";
import { openedAmong, rememberTerminal, type OpenedTerminalStore } from "./openedTerminals";
import { listProcesses } from "./processes";

/** A conversation to go on with, and the project it belongs to. */
interface Resumed {
  session: string;
  project: string;
}

/** The terminal to open for Claude Code. */
interface NewTerminal {
  /** What it is opened for. Its texts may be the user's, which a shell could run parts of: they must not get there. */
  work?: Work;
  resumed?: Resumed;
}

/** A request to follow a Skill for, in the two ways to put it to Claude Code. */
export interface SkillRequest {
  /** Such as `/tdd`, for a session that knows the Skill. */
  command: string;
  /** What the Skill says, for one that may not: a session only notices a new or changed Skill after a while, or not at all. */
  instructions: string;
  /** When the Skill was last written, in milliseconds. */
  changedAt: number;
  request: string;
}

/** The part of VS Code's terminals that matters here. */
export interface Terminal {
  /** The process the terminal started, normally a shell. */
  readonly processId: PromiseLike<number | undefined>;
  /** Types the text, followed by Enter unless `execute` is false. */
  sendText(text: string, execute?: boolean): void;
  show(preserveFocus?: boolean): void;
  /** Closes it, and ends what runs there. */
  dispose(): void;
}

export interface Clipboard {
  writeText(text: string): PromiseLike<void>;
}

interface TerminalSenderOptions {
  configDir: string;
  projectDirs: string[];
  terminals: () => readonly Terminal[];
  openTerminal: (options: { name: string; cwd: string }) => Terminal;
  openedTerminals: OpenedTerminalStore;
  /** Milliseconds a launched Claude Code gets to start a session. */
  launchTimeout: number;
  /** Whether to launch Claude Code with Remote Control, asked at each launch. */
  remoteControl: () => boolean;
  clipboard: Clipboard;
}

/** Tells Claude Code that the text is pasted, so that its line breaks don't submit it. */
const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";
/** An Enter that comes along with a paste may be taken as part of it. */
const ENTER_DELAY_MS = 200;
const PASTE_DELAY_MS = 200;
/** Typed, since Claude Code tells Claude which part of a message was pasted. */
const FOLLOW_THESE = "Follow these instructions:";
/** For a session that belongs to no particular work. */
const DEFAULT_NAME = "Claude Code";
const LAUNCH_CHECK_MS = 250;
/** Commands that mean the same in every shell, between double quotes. */
const SHELL_SAFE = /^\/[\w:.-]+$/;
/** Session ids are safe there too, but they are read from files that anyone may have changed. */
const SESSION_ID = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i;
/** All but tabs and line breaks. */
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;

/**
 * Types into the integrated terminal that runs Claude Code. Any other terminal could run the text as shell commands, so
 * without certainty it goes to the clipboard or, when any session will do, to one in a new terminal.
 */
export function createTerminalSender({
  configDir,
  projectDirs,
  terminals,
  openTerminal,
  openedTerminals,
  launchTimeout,
  remoteControl,
  clipboard,
}: TerminalSenderOptions) {
  /** Undefined when the search fails, which is no reason to keep the text from the user. */
  const search = async <T>(find: (located: LocatedSession[]) => T | Promise<T>, among = terminals()): Promise<T | undefined> => {
    try {
      return await find(await locateSessions(configDir, among));
    } catch (error) {
      console.error("Skill Relay could not look for Claude Code's terminal:", error);
      return undefined;
    }
  };
  const copy = async (text: string): Promise<"clipboard"> => {
    await clipboard.writeText(text);
    return "clipboard";
  };
  const send = async (text: string, terminal: Terminal | undefined): Promise<SentTo> => {
    if (!terminal) return copy(text);
    await paste(text, terminal);
    return "session";
  };
  const inTerminal = (located: LocatedSession[]) => located.filter((session): session is TerminalSession => !!session.terminal);

  /** This very session, if it runs in one of VS Code's terminals. */
  const reach = (located: LocatedSession[], session: string) => inTerminal(located).find(({ sessionId }) => sessionId === session);
  /** By session: the terminal opened last to resume it. */
  const resuming = new Map<string, Terminal>();
  /** The Run that each terminal was opened for, until it has been told which new session is there. */
  const awaiting = new Map<Terminal, string>();

  /**
   * The only free session in this workspace's terminals. Undefined when there is none or several, or no telling: a new
   * terminal is always safe to type into.
   */
  const findFree = async (isFree: IsFree): Promise<TerminalSession | undefined> => {
    const found = await search(async (located) => {
      // The user may have typed /clear since the slow lookup began. A session is then another one, in the same process.
      const noted = (await liveSessions(configDir)) ?? [];
      const current = inTerminal(located).flatMap(({ pid, terminal }) => noted.filter((now) => now.pid === pid).map((now) => ({ ...now, terminal })));
      const candidates = await inProjects(current, projectDirs);
      // A Run follows its session through /clear, but only learns of that a moment later.
      const earlier = await Promise.all(candidates.map(({ sessionId }) => clearedSessions(sessionId, configDir, projectDirs)));
      const free = candidates.filter(({ sessionId, terminal }, i) =>
        [sessionId, ...earlier[i]].every((session) => isFree(session, awaiting.get(terminal))),
      );
      return free.length === 1 ? free[0] : undefined;
    });
    // The Skill's work is there to watch, and may be out of sight.
    found?.terminal.show(true);
    return found;
  };

  /**
   * Opens a terminal in the project and starts Claude Code there, with this first prompt and earlier conversation if any. Tells
   * which session shows up in this very terminal, or "unconfirmed" when none does in time, or when the conversation to resume
   * was refused. The user may start others elsewhere meanwhile.
   */
  const launchWith = async (prompt: string | undefined, { work, resumed }: NewTerminal): Promise<{ terminal: Terminal; result: "unconfirmed" | { session: string } }> => {
    const before = ((await runningIn(configDir, projectDirs)) ?? []).map(({ pid }) => pid);
    const instructed = work ? await instructionOptions(configDir, work.instructions) : [];
    const terminal = openTerminal({ name: work?.name ?? DEFAULT_NAME, cwd: resumed?.project ?? projectDirs[0] });
    terminal.show(true);
    // The start doesn't depend on it: at worst, nobody is asked whether to close this terminal.
    rememberTerminal(openedTerminals, terminal, work?.runId).catch((error) => console.error("Skill Relay could not remember a terminal that it opened:", error));
    if (resumed) resuming.set(resumed.session, terminal);
    else if (work) awaiting.set(terminal, work.runId);
    // Through the user's shell, which knows where `claude` is.
    // Remote Control goes last: it takes a prompt that follows it for the session's name.
    const options = [...(resumed ? ["--resume", resumed.session] : []), ...instructed];
    terminal.sendText(["claude", ...options, ...(prompt ? [`"${prompt}"`] : []), ...(remoteControl() ? ["--remote-control"] : [])].join(" "));
    const nextCheck = () => new Promise((resolve) => setTimeout(resolve, Math.min(LAUNCH_CHECK_MS, launchTimeout)));
    let refusalCheckAt = resumed ? Date.now() + launchTimeout / 2 : Infinity;
    for (const deadline = Date.now() + launchTimeout; Date.now() < deadline; ) {
      await nextCheck();
      const fresh = ((await runningIn(configDir, projectDirs)) ?? []).filter(({ pid }) => !before.includes(pid));
      if (fresh.length === 0) {
        if (Date.now() < refusalCheckAt) continue;
        refusalCheckAt = Infinity;
        if (await isIdle(terminal)) break;
        continue;
      }
      const here = await search((located) => inTerminal(located).find(({ pid }) => fresh.some((session) => session.pid === pid)), [terminal]);
      if (!here) continue;
      // Claude Code also notes down a session for a moment that it then refuses to resume. The shell would get what is typed next.
      await nextCheck();
      if ((await runningIn(configDir, projectDirs))?.some(({ pid }) => pid === here.pid)) {
        return { terminal, result: { session: here.sessionId } };
      }
    }
    return { terminal, result: "unconfirmed" };
  };

  /** Starts Claude Code in a new terminal and types this there once it runs, since a shell could run parts of it. */
  const launchAndType = async (start: string, text: string, where: NewTerminal) => {
    const { terminal, result } = await launchWith(undefined, where);
    if (result === "unconfirmed") return result;
    await typeRequest(start, text, terminal);
    awaiting.delete(terminal);
    return result;
  };
  /** Starts Claude Code in a new terminal, with the command as its first prompt unless it says what the work is about. */
  const tryLaunch = async (command: string, where: NewTerminal): Promise<StartResult> => {
    const about = where.work?.about;
    if (!SHELL_SAFE.test(command)) return copy(withAbout(command, where.work));
    if (about) return launchAndType(command, about, where);
    // Git Bash would take a first `/` for a path and change it.
    const { terminal, result } = await launchWith(` ${command}`, where);
    if (result !== "unconfirmed") awaiting.delete(terminal);
    return result;
  };
  /** Like `tryLaunch`, with the command on the clipboard when no session shows up in time. */
  const launchCommand = async (command: string, work?: Work): Promise<StartResult> => {
    const result = await tryLaunch(command, { work });
    if (result === "unconfirmed") await copy(withAbout(command, work));
    return result;
  };
  const typeCommand = async (command: string, work: Work | undefined, { terminal, sessionId }: TerminalSession): Promise<StartResult> => {
    if (work?.about) await typeRequest(command, work.about, terminal);
    else await paste(command, terminal);
    return { session: sessionId };
  };

  const resume = async (session: string, command: string, work: Work): Promise<ContinueResult> => {
    const earlier = resuming.get(session);
    if (earlier && terminals().includes(earlier) && !(await isIdle(earlier))) {
      // It may be waiting for the user's reply. Another terminal would open the same conversation twice.
      earlier.show(true);
      await copy(withAbout(command, work));
      return "unconfirmed";
    }
    const project = SESSION_ID.test(session) ? await projectOf(session, configDir, projectDirs) : undefined;
    if (project === undefined) return "lost";
    const result = await tryLaunch(command, { work, resumed: { session, project } });
    if (result !== "unconfirmed") {
      resuming.delete(session);
      return result;
    }
    const terminal = resuming.get(session);
    if (terminal && (await isIdle(terminal))) return "lost";
    await copy(withAbout(command, work));
    return result;
  };

  return {
    /** Types the command into the only free session, or launches Claude Code with it. */
    async sendCommand(command: string, isFree: IsFree): Promise<StartResult> {
      const free = await findFree(isFree);
      return free ? typeCommand(command, undefined, free) : launchCommand(command);
    },
    launchNew: launchCommand,

    /** Types the command into this session's terminal, or resumes the session in a new one when it has ended. */
    async continueSession(session: string, command: string, work: Work): Promise<ContinueResult> {
      if (!(await openSessions(configDir))?.includes(session)) return resume(session, command, work);
      const reachable = await search((located) => ({ session: reach(located, session) }));
      if (reachable?.session) {
        reachable.session.terminal.show(true);
        return typeCommand(command, work, reachable.session);
      }
      await copy(withAbout(command, work));
      // Resuming it would open the same conversation twice.
      return reachable ? "elsewhere" : "clipboard";
    },

    async openedFor(session: string): Promise<string | undefined> {
      const among = terminals().filter((terminal) => awaiting.has(terminal));
      const terminal = await search((located) => reach(located, session)?.terminal, among);
      return terminal && awaiting.get(terminal);
    },

    /**
     * The terminal with the Run's session, if Skill Relay opened it. When that session runs in none of those, the last one
     * opened for the Run, unless another conversation has taken its place there. One that came from the Run's own by /clear
     * hasn't, as long as the Run's own runs nowhere else.
     */
    async findTerminal(runId: string, session: string | undefined, isAnotherRuns: (session: string) => boolean): Promise<RunTerminal | undefined> {
      const terminal = await search(async (located) => {
        const opened = await openedAmong(openedTerminals, terminals());
        const inOpened = inTerminal(located).filter((found) => opened.some(({ terminal }) => terminal === found.terminal));
        const own = inOpened.find(({ sessionId }) => sessionId === session);
        if (own) return own.terminal;
        const runsElsewhere = located.some(({ sessionId }) => sessionId === session);
        const isTheRuns = async (found: string) => {
          if (runsElsewhere) return false;
          // The user may have typed /clear a moment ago, or while VS Code was being reloaded.
          const chain = [found, ...(await clearedSessions(found, configDir, projectDirs))];
          // One that is nobody's may be the late session of a Run without any.
          if (session === undefined) return !chain.some(isAnotherRuns);
          return chain.includes(session) && !chain.slice(0, chain.indexOf(session)).some(isAnotherRuns);
        };
        const taken = await Promise.all(inOpened.map(async (found) => ((await isTheRuns(found.sessionId)) ? undefined : found.terminal)));
        return opened.filter((one) => one.runId === runId && !taken.includes(one.terminal)).at(-1)?.terminal;
      });
      return terminal && { close: () => terminal.dispose() };
    },

    async sendToSession(text: string, session: string): Promise<SentTo> {
      return send(text, (await search((located) => reach(located, session)))?.terminal);
    },

    /**
     * Types the request into the only free session, or launches Claude Code first. It is never part of the launch, since a
     * shell could run parts of it.
     */
    async sendRequest({ command, instructions, changedAt, request }: SkillRequest, isFree: IsFree): Promise<LaunchResult> {
      // Claude Code would ask for permission to read the Skill's file.
      const withInstructions = `${instructions}\n\n## The request\n\n${request}`;
      const free = await findFree(isFree);
      if (!free) {
        const result = await launchAndType(command, request, {});
        if (result !== "unconfirmed") return "session";
        await clipboard.writeText(withInstructions);
        return result;
      }
      if (free.startedAt > changedAt) await typeRequest(command, request, free.terminal);
      else await typeRequest(FOLLOW_THESE, withInstructions, free.terminal);
      return "session";
    },
  };
}

const withAbout = (command: string, work: Work | undefined) => (work?.about ? `${command} ${work.about}` : command);

/** Pastes the text as one message and submits it. */
async function paste(text: string, terminal: Terminal): Promise<void> {
  terminal.sendText(`${PASTE_START}${text.replace(CONTROL_CHARACTERS, "")}${PASTE_END}`, false);
  await new Promise((resolve) => setTimeout(resolve, ENTER_DELAY_MS));
  terminal.sendText("", true);
}

/**
 * Only the request is pasted, since a command inside a long paste isn't run. The space between them goes with the paste:
 * typed while Claude Code is still starting, it can get lost.
 */
async function typeRequest(start: string, request: string, terminal: Terminal): Promise<void> {
  terminal.sendText(start, false);
  await new Promise((resolve) => setTimeout(resolve, PASTE_DELAY_MS));
  await paste(` ${request}`, terminal);
}

/** Whether nothing runs in this terminal but its shell. False when there is no telling. */
async function isIdle(terminal: Terminal): Promise<boolean> {
  try {
    const [processes, shell] = await Promise.all([listProcesses(), terminal.processId]);
    return shell !== undefined && ![...processes.values()].some(({ parent }) => parent === shell);
  } catch {
    return false;
  }
}

/** A running session, with the integrated terminal it runs in, normally through a shell. */
interface LocatedSession extends RunningSession {
  terminal?: Terminal;
}
type TerminalSession = LocatedSession & { terminal: Terminal };

async function locateSessions(configDir: string, terminals: readonly Terminal[]): Promise<LocatedSession[]> {
  if (terminals.length === 0) return [];
  const sessions = await liveSessions(configDir);
  if (!sessions?.length) return [];

  const [processes, pids] = await Promise.all([listProcesses(), Promise.all(terminals.map(({ processId }) => processId))]);
  const terminalOf = (pid: number): Terminal | undefined => {
    const seen = new Set<number>();
    for (let current: number | undefined = pid; current && processes.has(current) && !seen.has(current); current = processes.get(current)?.parent) {
      const found = pids.indexOf(current);
      if (found >= 0) return terminals[found];
      seen.add(current);
    }
    return undefined;
  };
  // One in the background may descend from a terminal, but doesn't read what is typed there.
  return sessions
    .filter(({ pid }) => processes.has(pid))
    .map((session) => ({ ...session, terminal: session.inBackground ? undefined : terminalOf(session.pid) }));
}
