import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { InstalledSkill } from "../core";
import { createClaudeCodeAdapter } from "./claudeCode";

const ANSWERS = "Q1) One\nand more\nQ2) Two";

let configDir: string;
beforeEach(() => {
  configDir = mkdtempSync(join(tmpdir(), "skill-relay-"));
});
afterEach(() => rmSync(configDir, { recursive: true, force: true }));

/** The folder open in VS Code. */
const projectDir = () => join(configDir, "project");
/** A session that Claude Code runs in this process. This test's own process stands in for it. */
const running = (sessionId: string, pid = process.pid, cwd = projectDir()) => {
  mkdirSync(join(configDir, "sessions"), { recursive: true });
  writeFileSync(join(configDir, "sessions", `${pid}.json`), JSON.stringify({ pid, sessionId, cwd }));
};
/** Records everything typed, with Enter as `\r` like VS Code does. */
const fakeTerminal = (processId: number | undefined) => {
  const typed: string[] = [];
  return {
    typed,
    processId: Promise.resolve(processId),
    sendText: (text: string, execute = true) => void typed.push(execute ? `${text}\r` : text),
    show: () => {},
  };
};
const adapterFor = (terminals: ReturnType<typeof fakeTerminal>[]) => {
  const copied: string[] = [];
  const clipboard = { writeText: async (value: string) => void copied.push(value) };
  return { adapter: createClaudeCodeAdapter({ configDir, projectDirs: [projectDir()], terminals: () => terminals, clipboard }), copied };
};
const send = async (text: string, terminals: ReturnType<typeof fakeTerminal>[]) => {
  const { adapter, copied } = adapterFor(terminals);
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

describe("Starting a Skill in Claude Code", () => {
  const tdd = { name: "tdd", namespace: "team" };
  const start = async (session: string | undefined, terminals: ReturnType<typeof fakeTerminal>[], skill: InstalledSkill = tdd) => {
    const { adapter, copied } = adapterFor(terminals);
    return { sentTo: await adapter.startSkill(skill, session), copied };
  };
  const typedCommand = (command: string) => [`\x1b[200~${command}\x1b[201~`, "\r"];

  test("its command is typed into the terminal running the session", async () => {
    running("mine");
    const terminal = fakeTerminal(process.ppid);
    expect(await start("mine", [terminal])).toEqual({ sentTo: "session", copied: [] });
    expect(terminal.typed).toEqual(typedCommand("/team:tdd"));
  });

  test("a Skill without a namespace goes by its name alone", async () => {
    running("mine");
    const terminal = fakeTerminal(process.ppid);
    await start("mine", [terminal], { name: "tdd" });
    expect(terminal.typed).toEqual(typedCommand("/tdd"));
  });

  test.each([["no session is known", undefined], ["the known one has ended", "ended"]])(
    "the only session running in the workspace's terminals is used when %s",
    async (_, session) => {
      running("only");
      running("elsewhere", process.ppid, join(configDir, "elsewhere"));
      const terminal = fakeTerminal(process.pid);
      expect(await start(session, [terminal])).toMatchObject({ sentTo: "session" });
      expect(terminal.typed).toEqual(typedCommand("/team:tdd"));
    },
  );

  test.each([
    ["several sessions could be meant", undefined, () => (running("one"), running("two", process.ppid)), () => [process.pid, process.ppid]],
    ["the known session runs outside the terminals", "mine", () => (running("mine", process.ppid), running("other")), () => [process.pid]],
    ["the only session runs in another project", undefined, () => running("one", process.pid, configDir), () => [process.pid]],
  ])("its command goes to the clipboard when %s", async (_, session, prepare, pids) => {
    prepare();
    const terminals = pids().map(fakeTerminal);
    expect(await start(session, terminals)).toEqual({ sentTo: "clipboard", copied: ["/team:tdd"] });
    expect(terminals.flatMap(({ typed }) => typed)).toEqual([]);
  });
});
