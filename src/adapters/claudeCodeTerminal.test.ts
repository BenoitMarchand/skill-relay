import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createClaudeCodeAdapter } from "./claudeCode";

const ANSWERS = "Q1) One\nand more\nQ2) Two";

let configDir: string;
beforeEach(() => {
  configDir = mkdtempSync(join(tmpdir(), "skill-relay-"));
});
afterEach(() => rmSync(configDir, { recursive: true, force: true }));

/** A session that Claude Code runs in this process. This test's own process stands in for it. */
const running = (sessionId: string, pid = process.pid) => {
  mkdirSync(join(configDir, "sessions"), { recursive: true });
  writeFileSync(join(configDir, "sessions", `${pid}.json`), JSON.stringify({ pid, sessionId }));
};
/** Records everything typed, with Enter as `\r` like VS Code does. */
const fakeTerminal = (processId: number | undefined) => {
  const typed: string[] = [];
  return {
    typed,
    processId: Promise.resolve(processId),
    sendText: (text: string, execute = true) => void typed.push(execute ? `${text}\r` : text),
  };
};
const send = async (text: string, terminals: ReturnType<typeof fakeTerminal>[]) => {
  const copied: string[] = [];
  const clipboard = { writeText: async (value: string) => void copied.push(value) };
  const adapter = createClaudeCodeAdapter({ configDir, projectDirs: [], terminals: () => terminals, clipboard });
  return { sentTo: await adapter.sendAnswers(text, "mine"), copied };
};

describe("Sending Answers to Claude Code", () => {
  test("they are pasted as one message into the terminal running the session, then submitted", async () => {
    running("mine");
    const [closed, other, shell] = [fakeTerminal(undefined), fakeTerminal(999_999_999), fakeTerminal(process.ppid)];
    const { sentTo, copied } = await send(ANSWERS, [closed, other, shell]);
    expect(sentTo).toBe("session");
    expect(shell.typed).toEqual([`\x1b[200~${ANSWERS}\x1b[201~`, "\r"]);
    expect([...closed.typed, ...other.typed, ...copied]).toEqual([]);
  });

  test("they reach a terminal that runs Claude Code without a shell", async () => {
    running("mine");
    const terminal = fakeTerminal(process.pid);
    expect(await send(ANSWERS, [terminal])).toEqual({ sentTo: "session", copied: [] });
    expect(terminal.typed).toHaveLength(2);
  });

  test("control characters can't end the paste early", async () => {
    running("mine");
    const shell = fakeTerminal(process.ppid);
    await send("a\x1b[201~\rb\tc\x03", [shell]);
    expect(shell.typed[0]).toBe("\x1b[200~a[201~b\tc\x1b[201~");
  });

  test.each([
    ["the session runs outside VS Code's terminals", () => running("mine"), 999_999_999],
    ["only another session runs in a terminal", () => running("another"), process.ppid],
    ["the session has ended without cleaning up", () => running("mine", 999_999_999), process.ppid],
    ["Claude Code doesn't say what is running", () => {}, process.ppid],
    [
      "what Claude Code says can't be read",
      () => {
        running("mine");
        writeFileSync(join(configDir, "sessions", "1.json"), "{ broken");
        rmSync(join(configDir, "sessions", `${process.pid}.json`));
      },
      process.ppid,
    ],
  ])("they go to the clipboard when %s", async (_, prepare, terminalPid) => {
    prepare();
    const terminal = fakeTerminal(terminalPid);
    expect(await send(ANSWERS, [terminal])).toEqual({ sentTo: "clipboard", copied: [ANSWERS] });
    expect(terminal.typed).toEqual([]);
  });
});
