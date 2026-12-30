import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { createClaudeCodeAdapter } from "./claudeCode";
import { isAlive, listProcesses } from "./processes";

// With the real processes of this computer, which are looked up in another way on Windows. All other tests make theirs up.
// The lookup takes seconds on Windows when the computer is busy, such as with lint and types at the same time.
const TIMEOUT_MS = 30_000;

test("this process is found, with its parent and when it started", async () => {
  const own = (await listProcesses()).get(process.pid);
  expect(own?.parent).toBe(process.ppid);
  // `ps` tells it in whole seconds.
  expect(Math.abs(own!.startedAt! - (Date.now() - process.uptime() * 1000))).toBeLessThan(5000);
  expect([isAlive(process.pid), isAlive(999_999_999)]).toEqual([true, false]);
}, TIMEOUT_MS);

test("the terminal whose shell runs the session is found, whatever other notes hold for a process id", async () => {
  const configDir = mkdtempSync(join(tmpdir(), "skill-relay-"));
  try {
    // This process stands in for Claude Code, and its parent for the shell.
    mkdirSync(join(configDir, "sessions"));
    const note = { pid: process.pid, sessionId: "mine", cwd: configDir, startedAt: Date.now(), kind: "interactive" };
    writeFileSync(join(configDir, "sessions", `${process.pid}.json`), JSON.stringify(note));
    // Looking any of these up throws an error, instead of finding nothing.
    for (const pid of ["x", 1.5, 2 ** 40]) writeFileSync(join(configDir, "sessions", `${pid}.json`), JSON.stringify({ ...note, pid, sessionId: "broken" }));
    const typed: [terminal: string, text: string][] = [];
    const terminal = (name: string, pid: number) => ({ processId: Promise.resolve(pid), sendText: (text: string) => void typed.push([name, text]), show: () => {}, dispose: () => expect.unreachable() });
    const adapter = createClaudeCodeAdapter({
      configDir,
      projectDirs: [configDir],
      terminals: () => [terminal("other", 999_999_999), terminal("shell", process.ppid)],
      openTerminal: () => expect.unreachable(),
      openedTerminals: { read: () => [], write: () => expect.unreachable() },
      clipboard: { writeText: () => expect.unreachable() },
    });
    expect(await adapter.sendAnswers("1. Yes", "mine")).toBe("session");
    expect(typed).toEqual([["shell", "\x1b[200~1. Yes\x1b[201~"], ["shell", ""]]);
  } finally {
    rmSync(configDir, { recursive: true, force: true });
  }
}, TIMEOUT_MS);
