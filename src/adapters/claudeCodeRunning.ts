import { readdir } from "node:fs/promises";
import { join, relative } from "node:path";
import type { AgentEvent } from "../core";
import { listProcesses } from "./processes";
import { ifExists, readJson, withRealPaths } from "./files";

/** What Claude Code notes down about each of its running processes. */
export interface RunningSession {
  pid: number;
  sessionId: string;
  cwd: string;
  /** In milliseconds, as for `Date`. */
  startedAt: number;
  /** Of Claude Code. */
  version?: string;
  /** It goes on without a terminal, even after VS Code is closed. */
  inBackground: boolean;
}

/** Undefined when Claude Code has never noted down any. The note of a process that has ended may still be there. */
export async function notedSessions(configDir: string): Promise<RunningSession[] | undefined> {
  const folder = join(configDir, "sessions");
  const files = (await ifExists(readdir(folder)))?.filter((name) => name.endsWith(".json"));
  const notes = files && (await Promise.all(
    // One that is being written can't be read. It is then as if that session wasn't running.
    files.map((name) => readJson<Partial<RunningSession> & { kind?: string }>(join(folder, name)).catch(() => undefined)),
  ));
  return notes?.flatMap((note) => (note?.pid && note.sessionId ? [{ pid: note.pid, sessionId: note.sessionId, cwd: note.cwd ?? "", startedAt: note.startedAt ?? 0, version: note.version, inBackground: note.kind === "bg" }] : []));
}

export async function inProjects<T extends RunningSession>(sessions: T[], projectDirs: string[]): Promise<T[]> {
  const folders = await withRealPaths(projectDirs);
  return sessions.filter(({ cwd }) => folders.some((folder) => relative(folder, cwd) === ""));
}

const watchingSince = Date.now();
/** A process and its note are not timed in the same way. */
const CLOCK_SLACK_MS = 2000;
/** Whether the process that a note is about still runs, by `noteKey`. Once it has ended, another program may get its id. */
const stillRuns = new Map<string, boolean>();
const noteKey = ({ pid, startedAt }: RunningSession) => `${pid} ${startedAt}`;

/** The noted sessions whose process still runs. Undefined when there is no telling. */
export async function liveSessions(configDir: string): Promise<RunningSession[] | undefined> {
  const sessions = await notedSessions(configDir);
  if (!sessions) return undefined;
  for (const session of sessions) if (!isAlive(session.pid)) stillRuns.set(noteKey(session), false);
  // The end of any younger one is seen here in time. Looking up when processes started takes long, so it is done once for each.
  const unsure = sessions.filter((session) => session.startedAt > 0 && session.startedAt < watchingSince && !stillRuns.has(noteKey(session)));
  if (unsure.length > 0) {
    const processes = await listProcesses().catch(() => undefined);
    for (const session of unsure) {
      const started = processes?.get(session.pid)?.startedAt;
      stillRuns.set(noteKey(session), started === undefined || started <= session.startedAt + CLOCK_SLACK_MS);
    }
  }
  return sessions.filter((session) => stillRuns.get(noteKey(session)) !== false);
}

/** The sessions that run in these projects, in any terminal. Undefined when there is no telling. */
export async function runningIn(configDir: string, projectDirs: string[]): Promise<RunningSession[] | undefined> {
  const sessions = await liveSessions(configDir);
  return sessions && (await inProjects(sessions, projectDirs)).filter(({ inBackground }) => !inBackground);
}

/** Whether Claude Code runs in one of these projects, in any terminal. Undefined when there is no telling. */
export async function isRunning(configDir: string, projectDirs: string[]): Promise<boolean | undefined> {
  const running = await runningIn(configDir, projectDirs);
  return running && running.length > 0;
}

/** The ids of the sessions that are open now, in any folder, also in the background. Undefined when there is no telling. */
export async function openSessions(configDir: string): Promise<string[] | undefined> {
  const sessions = await liveSessions(configDir);
  return sessions && [...new Set(sessions.map(({ sessionId }) => sessionId))].sort();
}

/** Tells which sessions are open, and whether Claude Code runs in these projects, at first and at each change. Returns a function that stops this. */
export function followRunning(
  { configDir, projectDirs, pollInterval }: { configDir: string; projectDirs: string[]; pollInterval: number },
  listener: (event: Extract<AgentEvent, { type: "running" | "openSessions" }>) => void,
): () => void {
  let last: boolean | undefined;
  let lastOpen: string | undefined;
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  const poll = async (): Promise<void> => {
    // Often temporary, and followed by another try.
    const open = await openSessions(configDir).catch(() => undefined);
    const running = await isRunning(configDir, projectDirs).catch(() => undefined);
    if (stopped) return;
    if (open && open.join() !== lastOpen) {
      lastOpen = open.join();
      listener({ type: "openSessions", sessions: open });
    }
    if (running !== undefined && running !== last) {
      last = running;
      listener({ type: "running", running });
    }
    timer = setTimeout(() => void poll(), pollInterval);
  };
  void poll();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

function isAlive(pid: number): boolean {
  try {
    // Signal 0 only checks that the process exists.
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
