import { execFile } from "node:child_process";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import type { AnswersSentTo } from "../core";
import { ifExists, readJson } from "./files";

/** The part of VS Code's terminals that matters here. */
export interface Terminal {
  /** The process the terminal started, normally a shell. */
  readonly processId: PromiseLike<number | undefined>;
  /** Types the text, followed by Enter unless `execute` is false. */
  sendText(text: string, execute?: boolean): void;
}

export interface Clipboard {
  writeText(text: string): PromiseLike<void>;
}

interface AnswerSenderOptions {
  configDir: string;
  terminals: () => readonly Terminal[];
  clipboard: Clipboard;
}

/** Tells Claude Code that the text is pasted, so that its line breaks don't submit it. */
const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";
/** An Enter that comes along with a paste may be taken as part of it. */
const ENTER_DELAY_MS = 200;
/** All but tabs and line breaks. */
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;

/**
 * Types Answers into the integrated terminal that runs the session. Any other terminal could run them as shell commands,
 * so without certainty they go to the clipboard instead.
 */
export function createAnswerSender({ configDir, terminals, clipboard }: AnswerSenderOptions) {
  return async (text: string, session: string): Promise<AnswersSentTo> => {
    const terminal = await findTerminal(configDir, terminals(), session).catch((error) => {
      console.error("Skill Relay could not look for Claude Code's terminal:", error);
      return undefined;
    });
    if (!terminal) {
      await clipboard.writeText(text);
      return "clipboard";
    }
    terminal.sendText(`${PASTE_START}${text.replace(CONTROL_CHARACTERS, "")}${PASTE_END}`, false);
    await new Promise((resolve) => setTimeout(resolve, ENTER_DELAY_MS));
    terminal.sendText("", true);
    return "session";
  };
}

/** The terminal that runs the session's process, normally through its shell. */
async function findTerminal(configDir: string, terminals: readonly Terminal[], session: string): Promise<Terminal | undefined> {
  if (terminals.length === 0) return undefined;
  const pids = await processesOf(configDir, session);
  if (pids.length === 0) return undefined;

  const [parents, shells] = await Promise.all([parentProcesses(), Promise.all(terminals.map(({ processId }) => processId))]);
  for (const pid of pids) {
    const seen = new Set<number>();
    // One that has ended isn't in the list, though its file may still be there.
    for (let current: number | undefined = pid; current && parents.has(current) && !seen.has(current); current = parents.get(current)) {
      const found = shells.indexOf(current);
      if (found >= 0) return terminals[found];
      seen.add(current);
    }
  }
  return undefined;
}

/** Claude Code keeps a file for each of its running processes, naming its current session. */
async function processesOf(configDir: string, session: string): Promise<number[]> {
  const folder = join(configDir, "sessions");
  const files = ((await ifExists(readdir(folder))) ?? []).filter((name) => name.endsWith(".json"));
  const running = await Promise.all(
    // One that is being written can't be read, and only matters if it is this session's.
    files.map((name) => readJson<{ pid?: number; sessionId?: string }>(join(folder, name)).catch(() => undefined)),
  );
  return running.flatMap((process) => (process?.sessionId === session && process.pid ? [process.pid] : []));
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
