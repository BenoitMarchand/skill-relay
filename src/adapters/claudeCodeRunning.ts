import { readdir } from "node:fs/promises";
import { join, relative } from "node:path";
import type { AgentEvent } from "../core";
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

/** The sessions that run in these projects, in any terminal. Undefined when there is no telling. */
export async function runningIn(configDir: string, projectDirs: string[]): Promise<RunningSession[] | undefined> {
  const sessions = await notedSessions(configDir);
  if (!sessions) return undefined;
  return (await inProjects(sessions, projectDirs)).filter(({ inBackground, pid }) => !inBackground && isAlive(pid));
}

/** Whether Claude Code runs in one of these projects, in any terminal. Undefined when there is no telling. */
export async function isRunning(configDir: string, projectDirs: string[]): Promise<boolean | undefined> {
  const running = await runningIn(configDir, projectDirs);
  return running && running.length > 0;
}

/** The ids of the sessions that are open now, in any folder, also in the background. Undefined when there is no telling. */
export async function openSessions(configDir: string): Promise<string[] | undefined> {
  const sessions = await notedSessions(configDir);
  return sessions && [...new Set(sessions.filter(({ pid }) => isAlive(pid)).map(({ sessionId }) => sessionId))].sort();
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
    const [running, open] = await Promise.all([
      isRunning(configDir, projectDirs).catch(() => undefined),
      openSessions(configDir).catch(() => undefined),
    ]);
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
