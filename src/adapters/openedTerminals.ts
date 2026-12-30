import { isAlive, listProcesses } from "./processes";

/** A terminal that Skill Relay opened, known by the shell that runs in it. */
export interface OpenedTerminal {
  pid: number;
  /** When that shell was seen, in milliseconds. A process with the same id that started later is another program. */
  seenAt: number;
  /** The Workflow Run that it was opened for, if any. */
  runId?: string;
}

/** Keeps them while VS Code is reloaded, which leaves the terminals and their shells as they are. */
export interface OpenedTerminalStore {
  /** In the order they were opened. */
  read(): readonly OpenedTerminal[];
  write(opened: OpenedTerminal[]): PromiseLike<void>;
}

interface WithProcess {
  readonly processId: PromiseLike<number | undefined>;
}

/** Remembers this new terminal, and forgets those that are gone. */
export async function rememberTerminal(store: OpenedTerminalStore, { processId }: WithProcess, runId: string | undefined): Promise<void> {
  const pid = await processId;
  if (pid === undefined) return;
  const others = store.read().filter((opened) => opened.pid !== pid && isAlive(opened.pid));
  await store.write([...others, { pid, seenAt: Date.now(), ...(runId !== undefined && { runId }) }]);
}

/** Those of the terminals that Skill Relay opened, in that order. One about which there is no telling is left out. */
export async function openedAmong<T extends WithProcess>(store: OpenedTerminalStore, terminals: readonly T[]): Promise<{ terminal: T; runId?: string }[]> {
  const opened = store.read();
  if (opened.length === 0) return [];
  const pids = await Promise.all(terminals.map(({ processId }) => processId));
  const found = opened.flatMap((one) => {
    const terminal = terminals[pids.indexOf(one.pid)];
    return terminal ? [{ ...one, terminal }] : [];
  });
  // Looking up the processes takes long.
  if (found.length === 0) return [];
  const processes = await listProcesses();
  return found.filter(({ pid, seenAt }) => (processes.get(pid)?.startedAt ?? Infinity) <= seenAt);
}
