import { execFile } from "node:child_process";
import { promisify } from "node:util";

export interface Process {
  /** The id of the process that started it. */
  parent: number;
  /** In milliseconds, as for `Date`, when that can be told. */
  startedAt?: number;
}

/** Every process on this machine, by id. Takes a while, above all on Windows. */
export async function listProcesses(): Promise<Map<number, Process>> {
  const lines = (process.platform === "win32" ? await fromWindows() : await fromPs()).matchAll(/^\s*(\d+)\s+(\d+)(?:[^\S\n]+(\S.*?))?\s*$/gm);
  return new Map(
    [...lines].map(([, id, parent, started]) => {
      const startedAt = /^\d+$/.test(started) ? Number(started) : Date.parse(started);
      return [Number(id), { parent: Number(parent), ...(!Number.isNaN(startedAt) && { startedAt }) }];
    }),
  );
}

/** Whether a process with this id runs. Quick, unlike `listProcesses`. */
export function isAlive(pid: number): boolean {
  try {
    // Signal 0 only checks that the process exists.
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ESRCH") return false;
    // It exists, but belongs to someone else.
    if (code === "EPERM") return true;
    throw error;
  }
}

const run = promisify(execFile);

async function fromWindows(): Promise<string> {
  const each = '"$($_.ProcessId) $($_.ParentProcessId) $(if ($_.CreationDate) { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() })"';
  const command = `Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, CreationDate | ForEach-Object { ${each} }`;
  return (await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], { windowsHide: true })).stdout;
}

async function fromPs(): Promise<string> {
  // In a language that `Date.parse` reads.
  const options = { env: { ...process.env, LC_ALL: "C" } };
  // Not every `ps` can tell when a process started.
  const { stdout } = await run("ps", ["-A", "-o", "pid=,ppid=,lstart="], options).catch(() => run("ps", ["-A", "-o", "pid=,ppid="], options));
  return stdout;
}
