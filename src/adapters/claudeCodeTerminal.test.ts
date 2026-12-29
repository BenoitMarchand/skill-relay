import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AgentEvent, InstalledSkill } from "../core";
import { createClaudeCodeAdapter, type ClaudeCodeOptions } from "./claudeCode";

const ANSWERS = "Q1) One\nand more\nQ2) Two";

let configDir: string;
beforeEach(() => {
  configDir = mkdtempSync(join(tmpdir(), "skill-relay-"));
});
afterEach(() => rmSync(configDir, { recursive: true, force: true }));

/** The folder open in VS Code. */
const projectDir = () => join(configDir, "project");
/** A session that Claude Code runs in this process. This test's own process stands in for it. */
const running = (sessionId: string, pid = process.pid, cwd = projectDir(), startedAt = Date.now() + 60_000, kind = "interactive") => {
  mkdirSync(join(configDir, "sessions"), { recursive: true });
  writeFileSync(join(configDir, "sessions", `${pid}.json`), JSON.stringify({ pid, sessionId, cwd, startedAt, kind }));
};
/** A session that goes on without any terminal. */
const runningInBackground = (sessionId: string, pid: number) => running(sessionId, pid, projectDir(), 0, "bg");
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
const adapterFor = (terminals: ReturnType<typeof fakeTerminal>[], openTerminal: ClaudeCodeOptions["openTerminal"] = () => expect.unreachable(), remoteControl = false) => {
  const copied: string[] = [];
  const clipboard = { writeText: async (value: string) => void copied.push(value) };
  const adapter = createClaudeCodeAdapter({
    configDir,
    projectDirs: [projectDir()],
    pollInterval: 5,
    launchTimeout: 100,
    remoteControl: () => remoteControl,
    terminals: () => terminals,
    openTerminal,
    clipboard,
  });
  return { adapter, copied };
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
    expect(await start("mine", [terminal])).toEqual({ sentTo: { session: "mine" }, copied: [] });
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
      expect(await start(session, [terminal])).toMatchObject({ sentTo: { session: "only" } });
      expect(terminal.typed).toEqual(typedCommand("/team:tdd"));
    },
  );

  test("the known session is used even when it has moved to another folder, and one runs outside the terminals", async () => {
    running("mine", process.pid, join(projectDir(), "packages"));
    running("outside", process.ppid);
    const terminal = fakeTerminal(process.pid);
    expect(await start("mine", [terminal])).toEqual({ sentTo: { session: "mine" }, copied: [] });
    expect(terminal.typed).toEqual(typedCommand("/team:tdd"));
  });

  test.each([
    ["several sessions could be meant", undefined, () => (running("one"), running("two", process.ppid)), () => [process.pid, process.ppid]],
  ])("its command goes to the clipboard when %s", async (_, session, prepare, pids) => {
    prepare();
    const terminals = pids().map(fakeTerminal);
    expect(await start(session, terminals)).toEqual({ sentTo: "clipboard", copied: ["/team:tdd"] });
    expect(terminals.flatMap(({ typed }) => typed)).toEqual([]);
  });

  test("with one of two sessions to avoid, the other is used", async () => {
    running("theirs");
    running("free", process.ppid);
    const [theirs, free] = [process.pid, process.ppid].map(fakeTerminal);
    const { adapter } = adapterFor([theirs, free]);
    expect(await adapter.startSkill(tdd, undefined, undefined, ["theirs"])).toEqual({ session: "free" });
    expect([theirs.typed, free.typed]).toEqual([[], typedCommand("/team:tdd")]);
  });

  test.each(["startSkill", "launch"] as const)("%s opens a new terminal when the only session is to be avoided", async (call) => {
    running("theirs");
    const [theirs, opened] = [process.pid, undefined].map(fakeTerminal);
    const { adapter } = adapterFor([theirs], () => opened);
    await (call === "launch" ? adapter.launch(tdd, undefined, ["theirs"]) : adapter.startSkill(tdd, "ended", undefined, ["theirs"]));
    expect(theirs.typed).toEqual([]);
    expect(opened.typed).toEqual(['claude " /team:tdd"\r']);
  });
});

describe("Starting a Skill with what the work is about", () => {
  const tdd = { name: "tdd", namespace: "team" };
  const ABOUT = '#52\n\nSay "hi" & $(run) this';
  const typed = ["/team:tdd", `\x1b[200~ ${ABOUT}\x1b[201~`, "\r"];

  test("it is pasted after the command into the running session", async () => {
    running("mine");
    const terminal = fakeTerminal(process.ppid);
    const { adapter, copied } = adapterFor([terminal]);
    expect(await adapter.startSkill(tdd, "mine", ABOUT)).toEqual({ session: "mine" });
    expect([terminal.typed, copied]).toEqual([typed, []]);
  });

  test("it goes to the clipboard along with the command", async () => {
    running("one");
    running("two", process.ppid);
    const { adapter, copied } = adapterFor([process.pid, process.ppid].map(fakeTerminal));
    expect(await adapter.startSkill(tdd, undefined, ABOUT)).toBe("clipboard");
    expect(copied).toEqual([`/team:tdd ${ABOUT}`]);
  });

  test("it never reaches the shell that launches Claude Code, but waits for the session", async () => {
    mkdirSync(join(configDir, "sessions"));
    const opened = fakeTerminal(process.pid);
    const { adapter, copied } = adapterFor([], () => ({ ...opened, sendText: (text, execute) => (opened.sendText(text, execute), running("new")) }));
    expect(await adapter.launch(tdd, ABOUT)).toEqual({ session: "new" });
    expect([opened.typed, copied]).toEqual([["claude\r", ...typed], []]);
  });

  test("nothing is typed into the new terminal when Claude Code only gets going in another one", async () => {
    mkdirSync(join(configDir, "sessions"));
    const opened = fakeTerminal(999_999_999);
    const { adapter, copied } = adapterFor([], () => ({ ...opened, sendText: (text, execute) => (opened.sendText(text, execute), running("elsewhere")) }));
    expect(await adapter.launch(tdd, ABOUT)).toBe("unconfirmed");
    expect([opened.typed, copied]).toEqual([["claude\r"], [`/team:tdd ${ABOUT}`]]);
  });

  test("it is on the clipboard when the launch isn't confirmed", async () => {
    mkdirSync(join(configDir, "sessions"));
    const opened = fakeTerminal(undefined);
    const { adapter, copied } = adapterFor([], () => opened);
    expect(await adapter.launch(tdd, ABOUT)).toBe("unconfirmed");
    expect([opened.typed, copied]).toEqual([["claude\r"], [`/team:tdd ${ABOUT}`]]);
  });
});

describe("Going on with a session", () => {
  const tdd = { name: "tdd", namespace: "team" };
  const MINE = "3c5ae0ed-5e2b-49d4-afa3-fead2f836d03";
  /** The conversation was saved, as it is from its first message on. */
  const saveTranscript = (session = MINE) => {
    const folder = join(configDir, "projects", projectDir().replace(/[^a-zA-Z0-9]/g, "-"));
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, `${session}.jsonl`), "{}\n");
  };
  /** Claude Code gets going in the terminal it opens, unless `starts` is false. */
  const goOn = async (session: string, { terminals = [] as ReturnType<typeof fakeTerminal>[], about = undefined as string | undefined, starts = true } = {}) => {
    const opened: { cwd: string; typed: string[] }[] = [];
    const { adapter, copied } = adapterFor(terminals, ({ cwd }) => {
      const terminal = fakeTerminal(process.pid);
      opened.push({ cwd, typed: terminal.typed });
      return { ...terminal, sendText: (text, execute) => (terminal.sendText(text, execute), starts && running(session)) };
    });
    return { result: await adapter.continueSession(session, tdd, about), opened, copied };
  };

  test("the command is typed where it runs, even with others open", async () => {
    running(MINE);
    running("other", process.ppid);
    const [mine, other] = [process.pid, process.ppid].map(fakeTerminal);
    expect(await goOn(MINE, { terminals: [other, mine] })).toEqual({ result: { session: MINE }, opened: [], copied: [] });
    expect([mine.typed, other.typed]).toEqual([["\x1b[200~/team:tdd\x1b[201~", "\r"], []]);
  });

  test.each([
    ["its terminal was closed", () => {}],
    ["it ended without cleaning up", () => running(MINE, 999_999_999)],
    ["another program has got its process id since", () => running(MINE, process.pid, projectDir(), Date.now() - 3_600_000)],
  ])("its conversation is resumed in a new terminal when %s, and never replaced by another session", async (_, prepare) => {
    prepare();
    running("other", process.ppid);
    saveTranscript();
    const other = fakeTerminal(process.ppid);
    expect(await goOn(MINE, { terminals: [other] })).toEqual({
      result: { session: MINE },
      opened: [{ cwd: projectDir(), typed: [`claude --resume ${MINE} " /team:tdd"\r`] }],
      copied: [],
    });
    expect(other.typed).toEqual([]);
  });

  test("what the work is about is typed only once the resumed session runs", async () => {
    saveTranscript();
    expect((await goOn(MINE, { about: "$(run)" })).opened[0].typed).toEqual([`claude --resume ${MINE}\r`, "/team:tdd", "\x1b[200~ $(run)\x1b[201~", "\r"]);
    rmSync(join(configDir, "sessions"), { recursive: true });
    const silent = await goOn(MINE, { about: "$(run)", starts: false });
    expect([silent.result, silent.opened[0].typed, silent.copied]).toEqual(["unconfirmed", [`claude --resume ${MINE}\r`], ["/team:tdd $(run)"]]);
  });

  test("it is lost when Claude Code refuses to resume it, which leaves only the shell in the terminal", async () => {
    saveTranscript();
    const shell = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30_000)"]);
    try {
      const { adapter } = adapterFor([], () => fakeTerminal(shell.pid));
      expect(await adapter.continueSession(MINE, tdd)).toBe("lost");
    } finally {
      shell.kill();
    }
  });

  test("nothing is typed when Claude Code notes the session down for a moment, and then refuses to resume it", async () => {
    saveTranscript();
    const shell = fakeTerminal(process.pid);
    const { adapter } = adapterFor([], () => ({
      ...shell,
      sendText: (text, execute) => {
        shell.sendText(text, execute);
        running(MINE);
        setTimeout(() => rmSync(join(configDir, "sessions", `${process.pid}.json`)), 200);
      },
    }));
    expect(await adapter.continueSession(MINE, tdd, "$(run)")).toBe("unconfirmed");
    expect(shell.typed).toEqual([`claude --resume ${MINE}\r`]);
  });

  test("one that is still being resumed isn't resumed a second time", async () => {
    saveTranscript();
    // Something runs in it: this very process.
    const slow = fakeTerminal(process.ppid);
    const terminals: ReturnType<typeof fakeTerminal>[] = [];
    const { adapter, copied } = adapterFor(terminals, () => (terminals.push(slow), slow));
    expect(await adapter.continueSession(MINE, tdd)).toBe("unconfirmed");
    expect(await adapter.continueSession(MINE, tdd, "#52")).toBe("unconfirmed");
    expect(terminals).toHaveLength(1);
    expect(slow.typed).toEqual([`claude --resume ${MINE} " /team:tdd"\r`]);
    expect(copied).toEqual(["/team:tdd #52"]);
    // Once the user has closed it, it is.
    terminals.length = 0;
    await adapter.continueSession(MINE, tdd);
    expect(slow.typed).toHaveLength(2);
  });

  test.each([
    ["there is no transcript of it", MINE, () => {}],
    ["its id could run something in the shell", "x;calc", () => saveTranscript("x;calc")],
  ])("it is lost, and nothing is started, when %s", async (_, session, prepare) => {
    prepare();
    expect(await goOn(session)).toEqual({ result: "lost", opened: [], copied: [] });
  });

  test.each([
    ["outside VS Code's terminals", () => running(MINE)],
    ["in the background", () => runningInBackground(MINE, process.pid)],
  ])("the command goes to the clipboard when it is open %s, since resuming would open it twice", async (_, prepare) => {
    prepare();
    saveTranscript();
    const terminal = fakeTerminal(999_999_999);
    expect(await goOn(MINE, { terminals: [terminal] })).toEqual({ result: "elsewhere", opened: [], copied: ["/team:tdd"] });
    expect(terminal.typed).toEqual([]);
  });

  test("a new session is started on request, even though another one could be used", async () => {
    running("other", process.ppid);
    const other = fakeTerminal(process.ppid);
    const opened = fakeTerminal(process.pid);
    const { adapter } = adapterFor([other], () => ({ ...opened, sendText: (text) => (opened.sendText(text), running("new")) }));
    expect(await adapter.startNew(tdd)).toEqual({ session: "new" });
    expect([opened.typed, other.typed]).toEqual([['claude " /team:tdd"\r'], []]);
  });
});

describe("Telling which sessions are open", () => {
  test("all of them are, wherever they run, until their process ends", async () => {
    running("mine");
    running("elsewhere", process.ppid, configDir);
    running("ended", 999_999_999);
    const told: string[][] = [];
    const stop = adapterFor([]).adapter.followSession((event) => event.type === "openSessions" && told.push(event.sessions));
    await vi.waitFor(() => expect(told).toEqual([["elsewhere", "mine"]]));
    rmSync(join(configDir, "sessions", `${process.pid}.json`));
    await vi.waitFor(() => expect(told).toEqual([["elsewhere", "mine"], ["elsewhere"]]));
    stop();
  });
});

describe("Launching Claude Code", () => {
  const launch = async (skill: InstalledSkill, whenTyped = () => {}, terminals: ReturnType<typeof fakeTerminal>[] = [], remoteControl = false) => {
    const opened: { cwd: string; typed: string[] }[] = [];
    const { adapter, copied } = adapterFor(terminals, ({ cwd }) => {
      const terminal = fakeTerminal(process.pid);
      opened.push({ cwd, typed: terminal.typed });
      return { ...terminal, sendText: (text) => (terminal.sendText(text), whenTyped()) };
    }, remoteControl);
    return { result: await adapter.launch(skill), opened, copied };
  };
  const tdd = { name: "tdd", namespace: "team" };

  test("it starts in a new terminal in the project, with the Skill's command as its first prompt", async () => {
    mkdirSync(join(configDir, "sessions"));
    const { result, opened, copied } = await launch(tdd, () => running("new"));
    expect(result).toEqual({ session: "new" });
    // Without the space, Git Bash takes the command for a path and changes it.
    expect(opened).toEqual([{ cwd: projectDir(), typed: ['claude " /team:tdd"\r'] }]);
    expect(copied).toEqual([]);
  });

  test("with Remote Control, its option comes after the prompt, which it would take for the session's name", async () => {
    mkdirSync(join(configDir, "sessions"));
    const { result, opened } = await launch(tdd, () => running("new"), [], true);
    expect(result).toEqual({ session: "new" });
    expect(opened).toMatchObject([{ typed: ['claude " /team:tdd" --remote-control\r'] }]);
  });

  test("a session in the background doesn't keep it from starting, nor count as the one that has started", async () => {
    runningInBackground("background", process.ppid);
    expect(await launch(tdd)).toMatchObject({ result: "unconfirmed", opened: [{}] });
    expect(await launch(tdd, () => running("new"))).toMatchObject({ result: { session: "new" }, opened: [{}] });
  });

  test("it is unconfirmed when no session shows up", async () => {
    expect(await launch(tdd)).toMatchObject({ result: "unconfirmed", opened: [{}] });
  });

  test("a session that has started in the meantime is used instead", async () => {
    running("only");
    const terminal = fakeTerminal(process.pid);
    expect(await launch(tdd, undefined, [terminal])).toMatchObject({ result: { session: "only" }, opened: [] });
    expect(terminal.typed).toHaveLength(2);
  });

  test.each([
    ["it only runs outside VS Code's terminals", "outside", () => running("outside", process.ppid)],
    ["the only session runs in another project", undefined, () => running("elsewhere", process.pid, configDir)],
    ["the known session runs outside VS Code's terminals, even with another one in them", "outside", () => (running("outside", process.ppid), running("other"))],
  ])("starting a Skill launches it when %s", async (_, session, prepare) => {
    prepare();
    const terminal = fakeTerminal(process.pid);
    // The new session needs a living process of its own, which the others don't use.
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30_000)"]);
    const opened = fakeTerminal(child.pid);
    try {
      const { adapter, copied } = adapterFor([terminal], () => ({ ...opened, sendText: (text) => (opened.sendText(text), running("new", child.pid)) }));
      expect(await adapter.startSkill(tdd, session)).toEqual({ session: "new" });
      expect(opened.typed).toEqual(['claude " /team:tdd"\r']);
      expect([...copied, ...terminal.typed]).toEqual([]);
    } finally {
      child.kill();
    }
  });

  test("when another session starts at the same moment, the one in the new terminal is named", async () => {
    mkdirSync(join(configDir, "sessions"));
    const opened = fakeTerminal(process.pid);
    const { adapter } = adapterFor([], () => ({ ...opened, sendText: () => (running("theirs", process.ppid), running("new")) }));
    expect(await adapter.launch(tdd)).toEqual({ session: "new" });
  });

  test("a session that the user starts elsewhere meanwhile isn't taken for the launched one", async () => {
    mkdirSync(join(configDir, "sessions"));
    const opened = fakeTerminal(999_999_999);
    const { adapter } = adapterFor([], () => ({ ...opened, sendText: () => running("theirs") }));
    expect(await adapter.launch(tdd)).toBe("unconfirmed");
  });

  test("a Skill's name can't run anything else in the shell", async () => {
    const { result, opened, copied } = await launch({ name: "tdd$(rm -rf x)" });
    expect({ result, opened, copied }).toEqual({ result: "clipboard", opened: [], copied: ["/tdd$(rm -rf x)"] });
  });
});

describe("Telling whether Claude Code runs in the workspace", () => {
  const follow = () => {
    const events: AgentEvent[] = [];
    const stop = adapterFor([]).adapter.followSession((event) => event.type === "running" && events.push(event));
    return { events, stop };
  };
  const said = (...running: boolean[]) => running.map((value) => ({ type: "running", running: value }));

  test("it is told at first and at each change", async () => {
    mkdirSync(join(configDir, "sessions"));
    const { events, stop } = follow();
    await vi.waitFor(() => expect(events).toEqual(said(false)));
    running("mine");
    await vi.waitFor(() => expect(events).toEqual(said(false, true)));
    rmSync(join(configDir, "sessions", `${process.pid}.json`));
    await vi.waitFor(() => expect(events).toEqual(said(false, true, false)));
    stop();
  });

  test("a session in the background doesn't count", async () => {
    runningInBackground("background", process.pid);
    const { events, stop } = follow();
    await vi.waitFor(() => expect(events).toEqual(said(false)));
    stop();
  });

  test("sessions that have ended or run in another project don't count", async () => {
    running("ended", 999_999_999);
    running("elsewhere", process.pid, configDir);
    const { events, stop } = follow();
    await vi.waitFor(() => expect(events).toEqual(said(false)));
    stop();
  });

  test("nothing is told when Claude Code doesn't note down its sessions", async () => {
    const { events, stop } = follow();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(events).toEqual([]);
    stop();
  });
});

describe("Asking Claude Code with Skill Relay's own instructions", () => {
  const instructions = { name: "relay-ask", description: 'Says "hi": always', text: "Do it." };
  const skillFile = () => join(configDir, "skills", "relay-ask", "SKILL.md");
  const pasted = (text: string) => `\x1b[200~${text}\x1b[201~`;
  const REQUEST = "Fix it\n\n- now";
  const COMPLETE = `Do it.\n\n## The request\n\n${REQUEST}`;

  test("they are installed as a Skill, and only written again when they change", async () => {
    running("mine");
    const { adapter } = adapterFor([fakeTerminal(process.ppid)]);
    await adapter.ask(instructions, REQUEST, "mine");
    expect(readFileSync(skillFile(), "utf8")).toMatch(
      /^---\nname: relay-ask\ndescription: "Says \\"hi\\": always"\ndisable-model-invocation: true\n---\n[^]*\nDo it\.\n$/,
    );
    writeFileSync(skillFile(), readFileSync(skillFile(), "utf8"));
    utimesSync(skillFile(), 1, 1);
    await adapter.ask(instructions, REQUEST, "mine");
    expect(statSync(skillFile()).mtimeMs).toBe(1000);
    await adapter.ask({ ...instructions, text: "Do more." }, REQUEST, "mine");
    expect(readFileSync(skillFile(), "utf8")).toContain("Do more.");
  });

  test("a session started since then gets the Skill's command, with the request pasted after it", async () => {
    running("mine");
    const terminal = fakeTerminal(process.ppid);
    const { adapter, copied } = adapterFor([terminal]);
    expect(await adapter.ask(instructions, REQUEST, "mine")).toBe("session");
    // The command has to be typed: a long paste isn't taken as one. Typed right after a launch, the space gets lost.
    expect(terminal.typed).toEqual(["/relay-ask", pasted(` ${REQUEST}`), "\r"]);
    expect(copied).toEqual([]);
  });

  test("an older session, which may not know the Skill yet, gets the instructions along with the request", async () => {
    running("mine");
    const terminal = fakeTerminal(process.ppid);
    const { adapter } = adapterFor([terminal]);
    await adapter.ask(instructions, REQUEST, "mine");
    terminal.typed.length = 0;
    const later = Date.now() / 1000 + 120;
    utimesSync(skillFile(), later, later);
    await adapter.ask(instructions, REQUEST, "mine");
    expect(terminal.typed).toEqual(["Follow these instructions:", pasted(` ${COMPLETE}`), "\r"]);
  });

  test("without a clear terminal the whole request goes to the clipboard", async () => {
    running("one");
    running("two", process.ppid);
    const terminals = [process.pid, process.ppid].map(fakeTerminal);
    const { adapter, copied } = adapterFor(terminals);
    expect(await adapter.ask(instructions, REQUEST, undefined)).toBe("clipboard");
    expect(copied).toEqual([COMPLETE]);
    expect(terminals.flatMap(({ typed }) => typed)).toEqual([]);
  });

  test("the only session in VS Code's terminals is used when the known one can't be reached", async () => {
    runningInBackground("mine", process.ppid);
    running("other");
    const terminal = fakeTerminal(process.pid);
    expect(await adapterFor([terminal]).adapter.ask(instructions, REQUEST, "mine")).toBe("session");
    expect(terminal.typed).toEqual(["/relay-ask", pasted(` ${REQUEST}`), "\r"]);
  });

  test("nothing is typed into the terminal that a session in the background was started from", async () => {
    runningInBackground("background", process.pid);
    running("elsewhere", process.ppid);
    const terminal = fakeTerminal(process.pid);
    const { adapter } = adapterFor([terminal], () => fakeTerminal(undefined));
    expect(await adapter.ask(instructions, REQUEST, "background")).toBe("unconfirmed");
    expect(await adapter.sendAnswers("1. Yes", "background")).toBe("clipboard");
    expect(terminal.typed).toEqual([]);
  });

  test("Claude Code is launched when it only runs outside VS Code's terminals, and the request waits for the new session", async () => {
    running("mine", process.ppid);
    const unrelated = fakeTerminal(999_999_999);
    const silent = adapterFor([unrelated], () => fakeTerminal(undefined));
    expect(await silent.adapter.ask(instructions, REQUEST, "mine")).toBe("unconfirmed");
    expect(silent.copied).toEqual([COMPLETE]);

    const opened = fakeTerminal(process.pid);
    const { adapter, copied } = adapterFor([unrelated], () => ({ ...opened, sendText: (text, execute) => (opened.sendText(text, execute), running("new")) }));
    expect(await adapter.ask(instructions, REQUEST, "mine")).toBe("session");
    expect(opened.typed).toEqual(["claude\r", "/relay-ask", pasted(` ${REQUEST}`), "\r"]);
    expect([...copied, ...unrelated.typed]).toEqual([]);
  });

  test("Claude Code is launched first when it isn't running", async () => {
    mkdirSync(join(configDir, "sessions"));
    const opened = fakeTerminal(process.pid);
    const { adapter, copied } = adapterFor([], () => ({ ...opened, sendText: (text, execute) => (opened.sendText(text, execute), running("new")) }));
    expect(await adapter.ask(instructions, REQUEST, undefined)).toBe("session");
    expect(opened.typed).toEqual(["claude\r", "/relay-ask", pasted(` ${REQUEST}`), "\r"]);
    expect(copied).toEqual([]);
  });

  test("it is launched with Remote Control when that is on", async () => {
    mkdirSync(join(configDir, "sessions"));
    const opened = fakeTerminal(process.pid);
    const openTerminal = () => ({ ...opened, sendText: (text: string, execute?: boolean) => (opened.sendText(text, execute), running("new")) });
    expect(await adapterFor([], openTerminal, true).adapter.ask(instructions, REQUEST, undefined)).toBe("session");
    expect(opened.typed).toEqual(["claude --remote-control\r", "/relay-ask", pasted(` ${REQUEST}`), "\r"]);
  });

  test("the request is on the clipboard when the launch isn't confirmed", async () => {
    mkdirSync(join(configDir, "sessions"));
    const { adapter, copied } = adapterFor([], () => fakeTerminal(undefined));
    expect(await adapter.ask(instructions, REQUEST, undefined)).toBe("unconfirmed");
    expect(copied).toEqual([COMPLETE]);
  });
});
