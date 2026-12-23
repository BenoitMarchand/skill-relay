import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { LaunchResult, SentTo } from "../core";
import { inProjects, isRunning, notedSessions, type RunningSession } from "./claudeCodeRunning";

/** The part of VS Code's terminals that matters here. */
export interface Terminal {
  /** The process the terminal started, normally a shell. */
  readonly processId: PromiseLike<number | undefined>;
  /** Types the text, followed by Enter unless `execute` is false. */
  sendText(text: string, execute?: boolean): void;
  show(preserveFocus?: boolean): void;
}

export interface Clipboard {
  writeText(text: string): PromiseLike<void>;
}

interface TerminalSenderOptions {
  configDir: string;
  projectDirs: string[];
  terminals: () => readonly Terminal[];
  openTerminal: (options: { name: string; cwd: string }) => Terminal;
  /** Milliseconds a launched Claude Code gets to start a session. */
  launchTimeout: number;
  clipboard: Clipboard;
}

/** Tells Claude Code that the text is pasted, so that its line breaks don't submit it. */
const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";
/** An Enter that comes along with a paste may be taken as part of it. */
const ENTER_DELAY_MS = 200;
const LAUNCH_CHECK_MS = 250;
/** Commands that mean the same in every shell, between double quotes. */
const SHELL_SAFE = /^\/[\w:.-]+$/;
/** All but tabs and line breaks. */
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;

/**
 * Types into the integrated terminal that runs Claude Code. Any other terminal could run the text as shell commands, so
 * without certainty it goes to the clipboard instead.
 */
export function createTerminalSender({
  configDir,
  projectDirs,
  terminals,
  openTerminal,
  launchTimeout,
  clipboard,
}: TerminalSenderOptions) {
  /** Undefined when the search fails, which is no reason to keep the text from the user. */
  const search = async (find: (located: LocatedSession[]) => Terminal | undefined | Promise<Terminal | undefined>) => {
    try {
      return await find(await locateSessions(configDir, terminals()));
    } catch (error) {
      console.error("Skill Relay could not look for Claude Code's terminal:", error);
      return undefined;
    }
  };
  const send = async (text: string, terminal: Terminal | undefined): Promise<SentTo> => {
    if (!terminal) {
      await clipboard.writeText(text);
      return "clipboard";
    }
    terminal.sendText(`${PASTE_START}${text.replace(CONTROL_CHARACTERS, "")}${PASTE_END}`, false);
    await new Promise((resolve) => setTimeout(resolve, ENTER_DELAY_MS));
    terminal.sendText("", true);
    return "session";
  };
  const terminalOf = (session: string, located: LocatedSession[]) =>
    located.find(({ sessionId, terminal }) => sessionId === session && terminal)?.terminal;

  /** Without the session, or once it has ended, takes the only one running in this workspace's terminals. */
  const sendCommand = async (command: string, session: string | undefined): Promise<SentTo> => {
    const terminal = await search(async (located) => {
      if (session !== undefined && located.some(({ sessionId }) => sessionId === session)) return terminalOf(session, located);
      const candidates = (await inProjects(located, projectDirs)).filter(({ terminal }) => terminal);
      return candidates.length === 1 ? candidates[0].terminal : undefined;
    });
    // The Skill's work is there to watch, and may be out of sight.
    terminal?.show(true);
    return send(command, terminal);
  };

  return {
    sendCommand,

    async sendToSession(text: string, session: string): Promise<SentTo> {
      return send(text, await search((located) => terminalOf(session, located)));
    },

    /** Starts Claude Code in a new terminal, with the command as its first prompt, unless it runs here already. */
    async launch(command: string): Promise<LaunchResult> {
      if (await isRunning(configDir, projectDirs)) return sendCommand(command, undefined);
      if (!SHELL_SAFE.test(command)) return send(command, undefined);

      const terminal = openTerminal({ name: "Claude Code", cwd: projectDirs[0] });
      terminal.show(true);
      // Through the user's shell, which knows where `claude` is. Git Bash would take a first `/` for a path and change it.
      terminal.sendText(`claude " ${command}"`);
      for (const deadline = Date.now() + launchTimeout; Date.now() < deadline; ) {
        await new Promise((resolve) => setTimeout(resolve, Math.min(LAUNCH_CHECK_MS, launchTimeout)));
        if (await isRunning(configDir, projectDirs)) return "session";
      }
      return "unconfirmed";
    },
  };
}

/** A running session, with the integrated terminal it runs in, normally through a shell. */
interface LocatedSession extends RunningSession {
  terminal?: Terminal;
}

async function locateSessions(configDir: string, terminals: readonly Terminal[]): Promise<LocatedSession[]> {
  if (terminals.length === 0) return [];
  const sessions = await notedSessions(configDir);
  if (!sessions?.length) return [];

  const [parents, pids] = await Promise.all([parentProcesses(), Promise.all(terminals.map(({ processId }) => processId))]);
  const terminalOf = (pid: number): Terminal | undefined => {
    const seen = new Set<number>();
    for (let current: number | undefined = pid; current && parents.has(current) && !seen.has(current); current = parents.get(current)) {
      const found = pids.indexOf(current);
      if (found >= 0) return terminals[found];
      seen.add(current);
    }
    return undefined;
  };
  // The note of a process that has ended may still be there.
  return sessions.filter(({ pid }) => parents.has(pid)).map((session) => ({ ...session, terminal: terminalOf(session.pid) }));
}

/** The parent of every process on this machine, by process id. */
async function parentProcesses(): Promise<Map<number, number>> {
  const run = promisify(execFile);
  const { stdout } =
    process.platform === "win32"
      ? await run(
          "powershell.exe",
          [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            'Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }',
          ],
          { windowsHide: true },
        )
      : await run("ps", ["-A", "-o", "pid=,ppid="]);
  const pairs = [...stdout.matchAll(/^\s*(\d+)\s+(\d+)\s*$/gm)];
  return new Map(pairs.map(([, pid, parent]) => [Number(pid), Number(parent)]));
}
