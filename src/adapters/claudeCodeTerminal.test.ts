import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AgentAdapter, AgentEvent, InstalledSkill, Work } from "../core";
import { createClaudeCodeAdapter, type ClaudeCodeOptions } from "./claudeCode";
import type { OpenedTerminal } from "./openedTerminals";
import type { Process } from "./processes";

/** What runs on this computer. The real lookup, which is slow on Windows, has its tests in `processes.test.ts`. */
const computer = vi.hoisted(() => ({ processes: new Map<number, Process>(), lookupFails: false, duringLookup: () => {} }));
vi.mock("./processes", () => ({
  listProcesses: async () => {
    if (computer.lookupFails) throw new Error("No processes to be seen");
    computer.duringLookup();
    return new Map(computer.processes);
  },
  isAlive: (pid: number) => computer.processes.has(pid),
}));
/** Two shells in terminals, with Claude Code running in each, and one Claude Code elsewhere. */
const [SHELL, CLAUDE, OTHER_SHELL, OTHER_CLAUDE, OUTSIDE] = [100, 101, 200, 201, 301];
/** The id of no process. */
const ENDED = 999;

/** Could run something in a shell. */
const NAME = 'Bug fix: "$(run)"';
const INSTRUCTIONS = "Report the end of each Step, not `$(run)`.";
const workOf = (about?: string, runId = "run"): Work => ({ runId, name: NAME, instructions: INSTRUCTIONS, ...(about && { about }) });
/** The option that hands the instructions to Claude Code. Their file is the only one there. */
const instructed = () => {
  const folder = join(configDir, "skill-relay");
  const files = readdirSync(folder);
  expect(files).toHaveLength(1);
  return `--append-system-prompt-file "${join(folder, files[0]).replaceAll("\\", "/")}"`;
};
const anyIsFree = () => true;
const ANSWERS = "Q1) One\nand more\nQ2) Two";

/** What VS Code keeps for the Adapter, also through a reload. */
let kept: OpenedTerminal[];
let configDir: string;
beforeEach(() => {
  kept = [];
  configDir = mkdtempSync(join(tmpdir(), "skill-relay-"));
  computer.lookupFails = false;
  computer.duringLookup = () => {};
  computer.processes = new Map([[SHELL, 1], [CLAUDE, SHELL], [OTHER_SHELL, 1], [OTHER_CLAUDE, OTHER_SHELL], [OUTSIDE, 300]].map(([pid, parent]) => [pid, { parent, startedAt: Date.now() }]));
  // Nobody has to wait for the pauses between what is typed, nor for a launch that fails.
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] }).setTimerTickMode("nextTimerAsync");
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(configDir, { recursive: true, force: true });
});

/** The folder open in VS Code. */
const projectDir = () => join(configDir, "project");
/** Claude Code notes down that it runs this session in this process. */
const running = (sessionId: string, pid = CLAUDE, cwd = projectDir(), startedAt = Date.now() + 60_000, kind = "interactive") => {
  mkdirSync(join(configDir, "sessions"), { recursive: true });
  writeFileSync(join(configDir, "sessions", `${pid}.json`), JSON.stringify({ pid, sessionId, cwd, startedAt, kind }));
};
/** A session that goes on without any terminal. */
const runningInBackground = (sessionId: string, pid: number) => running(sessionId, pid, projectDir(), 0, "bg");
const transcriptOf = (session: string) => join(configDir, "projects", projectDir().replace(/[^a-zA-Z0-9]/g, "-"), `${session}.jsonl`);
/** What the saved transcripts tell about where the session came from. */
const originNow = (session: string): string => {
  const text = existsSync(transcriptOf(session)) ? readFileSync(transcriptOf(session), "utf8") : "{}";
  const from = JSON.parse(text).sessions?.[0].id;
  return from ? ` cleared from ${from}${originNow(from)}` : "";
};
/** What is really noted down and running, so that a test can check that it has reached the situation it is about. */
const sessionsNow = (): string => {
  const folder = join(configDir, "sessions");
  if (!existsSync(folder)) return "nothing noted";
  const sessions = readdirSync(folder).sort().map((name) => {
    const text = readFileSync(join(folder, name), "utf8");
    if (!text.endsWith("}")) return "a broken note";
    const { pid, sessionId, cwd, startedAt, kind } = JSON.parse(text);
    const found = computer.processes.get(pid);
    const inTerminal = [SHELL, OTHER_SHELL].includes(found?.parent ?? 0);
    const place = () => {
      if (!found) return "ended";
      if (kind === "bg") return inTerminal ? "in the background of a terminal" : "in the background";
      if (found.startedAt! > startedAt) return "replaced by another program";
      return inTerminal ? "in a terminal" : "outside";
    };
    return `${sessionId}${originNow(sessionId)} ${place()}${cwd === projectDir() ? "" : ` in ${basename(cwd)}`}`;
  });
  return [sessions.join(", ") || "none", ...(computer.lookupFails ? ["lookup fails"] : [])].join(", ");
};
const MINE = "3c5ae0ed-5e2b-49d4-afa3-fead2f836d03";
/** The conversation was saved, as it is from its first message on. */
const saveTranscript = (session = MINE, clearedFrom?: string) => {
  mkdirSync(dirname(transcriptOf(session)), { recursive: true });
  const origin = clearedFrom && { type: "derived-from", sessions: [{ id: clearedFrom, via: "clear" }] };
  writeFileSync(transcriptOf(session), `${JSON.stringify(origin ?? {})}\n`);
};
/** Records everything typed, with Enter as `\r` like VS Code does. */
const fakeTerminal = (processId: number | undefined) => {
  const typed: string[] = [];
  return {
    typed,
    processId: Promise.resolve(processId),
    sendText: (text: string, execute = true) => void typed.push(execute ? `${text}\r` : text),
    show: () => {},
    dispose: () => {},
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
    openedTerminals: { read: () => kept, write: async (opened) => void (kept = opened) },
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
    const [closed, other, shell] = [fakeTerminal(undefined), fakeTerminal(OTHER_SHELL), fakeTerminal(SHELL)];
    const { sentTo, copied } = await send(ANSWERS, [closed, other, shell]);
    expect(sentTo).toBe("session");
    expect(shell.typed).toEqual([`\x1b[200~${ANSWERS}\x1b[201~`, "\r"]);
    expect([...closed.typed, ...other.typed, ...copied]).toEqual([]);
  });

  test("they reach a terminal that runs Claude Code without a shell", async () => {
    running("mine");
    const terminal = fakeTerminal(CLAUDE);
    expect(await send(ANSWERS, [terminal])).toEqual({ sentTo: "session", copied: [] });
    expect(terminal.typed).toHaveLength(2);
  });

  test("control characters can't end the paste early", async () => {
    running("mine");
    const shell = fakeTerminal(SHELL);
    await send("a\x1b[201~\rb\tc\x03", [shell]);
    expect(shell.typed[0]).toBe("\x1b[200~a[201~b\tc\x1b[201~");
  });

  test.each([
    ["the session runs outside VS Code's terminals", () => running("mine", OUTSIDE), "mine outside"],
    ["the session goes on in the background, started from a terminal", () => runningInBackground("mine", CLAUDE), "mine in the background of a terminal"],
    ["only another session runs in a terminal", () => running("another"), "another in a terminal"],
    ["the session has ended without cleaning up", () => running("mine", ENDED), "mine ended"],
    ["Claude Code doesn't say what is running", () => {}, "nothing noted"],
    [
      "what Claude Code says can't be read",
      () => {
        running("mine");
        writeFileSync(join(configDir, "sessions", "1.json"), "{ broken");
        rmSync(join(configDir, "sessions", `${CLAUDE}.json`));
      },
      "a broken note",
    ],
  ])("they go to the clipboard when %s", async (_, prepare, reached) => {
    prepare();
    expect(sessionsNow()).toBe(reached);
    const terminal = fakeTerminal(SHELL);
    expect(await send(ANSWERS, [terminal])).toEqual({ sentTo: "clipboard", copied: [ANSWERS] });
    expect(terminal.typed).toEqual([]);
  });
});

describe("Which session is used", () => {
  const skill = { name: "tdd", namespace: "team" };
  const instructions = { name: "relay-ask", description: "", text: "Do it." };
  const inAnotherProject = () => join(configDir, "elsewhere");
  const nothingNoted = () => {};
  const noneRuns = () => mkdirSync(join(configDir, "sessions"));
  const lookupFails = () => (computer.lookupFails = true);

  interface World {
    adapter: AgentAdapter;
    /** What Claude Code does in a terminal that is opened to resume a session. */
    whenResuming: "starts" | "hangs" | "refuses";
  }
  type Situation = [
    situation: string,
    /** The session of the Run that `continueSession` is for. Any other belongs to none. */
    known: string | undefined,
    prepare: (world: World) => unknown,
    /** The situation that this has to lead to, as `sessionsNow` tells it. */
    reached: string,
    /** What each call does, with its result where that says more. */
    expected: { startSkill?: string; ask?: string; continueSession?: string; startNew?: string },
  ];

  // Two terminals are open, SHELL and OTHER_SHELL. A session runs in the first unless it says otherwise.
  const situations: Situation[] = [
    ["no session runs", undefined, noneRuns, "none", { startSkill: "launched", ask: "launched" }],
    ["one runs only in the background", undefined, () => runningInBackground("background", CLAUDE), "background in the background of a terminal", { startSkill: "launched", ask: "launched" }],
    ["one runs in a terminal", undefined, () => running("only"), "only in a terminal", { startSkill: "typed into only", ask: "typed into only" }],
    ["one runs in a terminal, one outside", undefined, () => (running("only"), running("outside", OUTSIDE)), "only in a terminal, outside outside", { startSkill: "typed into only", ask: "typed into only" }],
    ["one runs in a terminal, and one of another project in the other", undefined, () => (running("only"), running("theirs", OTHER_CLAUDE, inAnotherProject())), "only in a terminal, theirs in a terminal in elsewhere", { startSkill: "typed into only", ask: "typed into only" }],
    ["several run in terminals", undefined, () => (running("one"), running("two", OTHER_CLAUDE)), "one in a terminal, two in a terminal", { startSkill: "launched", ask: "launched" }],
    ["one runs only outside", undefined, () => running("outside", OUTSIDE), "outside outside", { startSkill: "launched", ask: "launched" }],
    ["one runs only in another project", undefined, () => running("theirs", CLAUDE, inAnotherProject()), "theirs in a terminal in elsewhere", { startSkill: "launched", ask: "launched" }],
    ["Claude Code doesn't note down its sessions", undefined, nothingNoted, "nothing noted", { startSkill: "launched", ask: "launched" }],
    ["the processes can't be looked up", undefined, () => (running("only"), lookupFails()), "only in a terminal, lookup fails", { startSkill: "launched and clipboard (unconfirmed)", ask: "launched and clipboard (unconfirmed)", startNew: "launched and clipboard (unconfirmed)" }],

    ["the known one runs in a terminal, with others around", MINE, () => (running(MINE), running("other", OTHER_CLAUDE), running("outside", OUTSIDE)), `${MINE} in a terminal, other in a terminal, outside outside`, { startSkill: "typed into other", ask: "typed into other", continueSession: `typed into ${MINE}` }],
    ["only the known one runs", MINE, () => running(MINE), `${MINE} in a terminal`, { startSkill: "launched", ask: "launched", continueSession: `typed into ${MINE}` }],
    ["the known one was cleared, which nobody was told yet", MINE, () => (running("fresh"), saveTranscript("fresh", MINE)), `fresh cleared from ${MINE} in a terminal`, { startSkill: "launched", ask: "launched" }],
    ["the known one was cleared twice, which nobody was told yet", MINE, () => (running("fresh"), saveTranscript("fresh", "between"), saveTranscript("between", MINE)), `fresh cleared from between cleared from ${MINE} in a terminal`, { startSkill: "launched", ask: "launched" }],
    ["one of nobody's was cleared", MINE, () => (running("fresh"), saveTranscript("fresh", "between")), "fresh cleared from between in a terminal", { startSkill: "typed into fresh", ask: "typed into fresh" }],
    ["the known one has moved to another folder, and one runs outside", MINE, () => (running(MINE, CLAUDE, join(projectDir(), "packages")), running("outside", OUTSIDE)), `${MINE} in a terminal in packages, outside outside`, { startSkill: "launched", ask: "launched", continueSession: `typed into ${MINE}` }],
    ["the known one runs outside", MINE, () => running(MINE, OUTSIDE), `${MINE} outside`, { startSkill: "launched", ask: "launched", continueSession: "clipboard (elsewhere)" }],
    ["the known one runs outside, another in a terminal", MINE, () => (running(MINE, OUTSIDE), running("other")), `other in a terminal, ${MINE} outside`, { startSkill: "typed into other", ask: "typed into other", continueSession: "clipboard (elsewhere)" }],
    ["the known one runs in the background, started from a terminal", MINE, () => (runningInBackground(MINE, CLAUDE), running("outside", OUTSIDE)), `${MINE} in the background of a terminal, outside outside`, { startSkill: "launched", ask: "launched", continueSession: "clipboard (elsewhere)" }],
    ["the known one runs in the background, another in a terminal", MINE, () => (runningInBackground(MINE, OUTSIDE), running("other")), `other in a terminal, ${MINE} in the background`, { startSkill: "typed into other", ask: "typed into other", continueSession: "clipboard (elsewhere)" }],
    ["the known one has ended", MINE, noneRuns, "none", { startSkill: "launched", ask: "launched", continueSession: "resumed" }],
    ["the known one has ended, another runs in a terminal", MINE, () => running("other"), "other in a terminal", { startSkill: "typed into other", ask: "typed into other", continueSession: "resumed" }],
    ["the known one has ended, several run in terminals", MINE, () => (running("one"), running("two", OTHER_CLAUDE)), "one in a terminal, two in a terminal", { startSkill: "launched", ask: "launched", continueSession: "resumed" }],
    ["the known one has ended without cleaning up", MINE, () => (running(MINE, ENDED), running("other", OTHER_CLAUDE)), `other in a terminal, ${MINE} ended`, { startSkill: "typed into other", ask: "typed into other", continueSession: "resumed" }],
    ["another program has got the known one's process id", MINE, () => (running(MINE, CLAUDE, projectDir(), Date.now() - 3_600_000), running("other", OTHER_CLAUDE)), `${MINE} replaced by another program, other in a terminal`, { startSkill: "typed into other", ask: "typed into other", continueSession: "resumed" }],
    ["the known one is still being resumed", MINE, async (world) => {
      noneRuns();
      world.whenResuming = "hangs";
      await world.adapter.continueSession(MINE, skill, workOf());
    }, "none, one being resumed", { startSkill: "launched", ask: "launched", continueSession: "clipboard (unconfirmed)" }],
    ["Claude Code refuses to resume the known one", MINE, (world) => (noneRuns(), (world.whenResuming = "refuses")), "none", { continueSession: "resumed (lost)" }],
    ["Claude Code doesn't note down the known one", MINE, nothingNoted, "nothing noted", { startSkill: "launched", ask: "launched", continueSession: "resumed" }],
    ["the known one runs, but the processes can't be looked up", MINE, () => (running(MINE), lookupFails()), `${MINE} in a terminal, lookup fails`, { startSkill: "launched and clipboard (unconfirmed)", ask: "launched and clipboard (unconfirmed)", continueSession: "clipboard", startNew: "launched and clipboard (unconfirmed)" }],
  ];

  describe.each(situations)("when %s", (_, known, prepare, reached, expected) => {
    // A new session is new whatever else there is.
    test.each(Object.entries({ startNew: "launched", ...expected }))("%s: %s", async (call, outcome) => {
      const terminals = [SHELL, OTHER_SHELL].map(fakeTerminal);
      const opened: { cwd: string; typed: string[] }[] = [];
      const { adapter, copied } = adapterFor(terminals, ({ cwd }) => {
        const [shell, claude] = [100 * (terminals.length + 2), 100 * (terminals.length + 2) + 1];
        const terminal = fakeTerminal(shell);
        opened.push({ cwd, typed: terminal.typed });
        const sendText = (text: string, execute?: boolean): undefined => {
          terminal.sendText(text, execute);
          if (terminal.typed.length > 1) return;
          const resumes = text.includes("--resume");
          computer.processes.set(shell, { parent: 1 });
          if (!resumes || world.whenResuming !== "refuses") computer.processes.set(claude, { parent: shell });
          if (!resumes || world.whenResuming === "starts") running(resumes ? MINE : "new", claude);
        };
        const shown = { ...terminal, sendText };
        terminals.push(shown);
        return shown;
      });
      const world: World = { adapter, whenResuming: "starts" };
      saveTranscript();
      await prepare(world);
      const resuming = opened.splice(0);
      copied.length = 0;
      const typedWhileResuming = resuming.map(({ typed }) => typed.length);
      expect(sessionsNow() + resuming.map(() => ", one being resumed").join("")).toBe(reached);

      const isFree = (session: string) => session !== known;
      const result = await {
        startSkill: () => adapter.startSkill(skill, isFree),
        ask: () => adapter.ask(instructions, "Fix it", isFree),
        continueSession: () => adapter.continueSession(known!, skill, workOf()),
        startNew: () => adapter.startNew(skill, workOf()),
      }[call]!();

      const typedInto = [SHELL, OTHER_SHELL].filter((_, index) => terminals[index].typed.length > 0).map(sessionIn);
      const did = [
        ...typedInto.map((session) => `typed into ${session}`),
        ...opened.map(({ typed }) => (typed[0].includes("--resume") ? "resumed" : "launched")),
        ...copied.map(() => "clipboard"),
      ].join(" and ") || "nothing";
      const saysMore = typeof result === "string" && !["session", "clipboard"].includes(result);
      expect(did + (saysMore ? ` (${result})` : "")).toBe(outcome);

      if (typeof result === "object") expect(result.session).toBe(typedInto[0] ?? (outcome === "resumed" ? MINE : "new"));
      if (call === "ask") expect(result).toBe(copied.length > 0 ? "unconfirmed" : "session");
      expect(opened.map(({ cwd }) => cwd)).toEqual(opened.map(projectDir));
      expect(resuming.map(({ typed }) => typed.length)).toEqual(typedWhileResuming);
      expect(copied).toEqual(copied.map(() => (call === "ask" ? "Do it.\n\n## The request\n\nFix it" : "/team:tdd")));
    });
  });

  /** The session noted down for the Claude Code in this terminal. */
  const sessionIn = (shell: number): string => {
    const [claude] = [...computer.processes].find(([, { parent }]) => parent === shell)!;
    return JSON.parse(readFileSync(join(configDir, "sessions", `${claude}.json`), "utf8")).sessionId;
  };
});

describe("Starting a Skill in Claude Code", () => {
  const tdd = { name: "tdd", namespace: "team" };
  const start = async (terminals: ReturnType<typeof fakeTerminal>[], skill: InstalledSkill = tdd) => {
    const { adapter, copied } = adapterFor(terminals);
    return { sentTo: await adapter.startSkill(skill, anyIsFree), copied };
  };
  const typedCommand = (command: string) => [`\x1b[200~${command}\x1b[201~`, "\r"];

  test("its command is typed into the terminal running the session", async () => {
    running("mine");
    const terminal = fakeTerminal(SHELL);
    expect(await start([terminal])).toEqual({ sentTo: { session: "mine" }, copied: [] });
    expect(terminal.typed).toEqual(typedCommand("/team:tdd"));
  });

  test("a Skill without a namespace goes by its name alone", async () => {
    running("mine");
    const terminal = fakeTerminal(SHELL);
    await start([terminal], { name: "tdd" });
    expect(terminal.typed).toEqual(typedCommand("/tdd"));
  });

});

describe("Starting a Skill with what the work is about", () => {
  const tdd = { name: "tdd", namespace: "team" };
  const ABOUT = '#52\n\nSay "hi" & $(run) this';
  const typed = ["/team:tdd", `\x1b[200~ ${ABOUT}\x1b[201~`, "\r"];

  test("it is pasted after the command into the running session", async () => {
    running("mine");
    const terminal = fakeTerminal(SHELL);
    const { adapter, copied } = adapterFor([terminal]);
    expect(await adapter.continueSession("mine", tdd, workOf(ABOUT))).toEqual({ session: "mine" });
    expect([terminal.typed, copied]).toEqual([typed, []]);
  });

  test("it goes to the clipboard along with the command", async () => {
    running("mine", OUTSIDE);
    const { adapter, copied } = adapterFor([fakeTerminal(SHELL)]);
    expect(await adapter.continueSession("mine", tdd, workOf(ABOUT))).toBe("elsewhere");
    expect(copied).toEqual([`/team:tdd ${ABOUT}`]);
  });

  test("it never reaches the shell that launches Claude Code, but waits for the session", async () => {
    mkdirSync(join(configDir, "sessions"));
    const opened = fakeTerminal(SHELL);
    const { adapter, copied } = adapterFor([], () => ({ ...opened, sendText: (text, execute) => (opened.sendText(text, execute), running("new")) }));
    expect(await adapter.startNew(tdd, workOf(ABOUT))).toEqual({ session: "new" });
    expect([opened.typed, copied]).toEqual([[`claude ${instructed()}\r`, ...typed], []]);
  });

  test("nothing is typed into the new terminal when Claude Code only gets going in another one", async () => {
    mkdirSync(join(configDir, "sessions"));
    const opened = fakeTerminal(OTHER_SHELL);
    const { adapter, copied } = adapterFor([], () => ({ ...opened, sendText: (text, execute) => (opened.sendText(text, execute), running("elsewhere")) }));
    expect(await adapter.startNew(tdd, workOf(ABOUT))).toBe("unconfirmed");
    expect([opened.typed, copied]).toEqual([[`claude ${instructed()}\r`], [`/team:tdd ${ABOUT}`]]);
  });

  test("it is on the clipboard when the launch isn't confirmed", async () => {
    mkdirSync(join(configDir, "sessions"));
    const opened = fakeTerminal(undefined);
    const { adapter, copied } = adapterFor([], () => opened);
    expect(await adapter.startNew(tdd, workOf(ABOUT))).toBe("unconfirmed");
    expect([opened.typed, copied]).toEqual([[`claude ${instructed()}\r`], [`/team:tdd ${ABOUT}`]]);
  });
});

describe("Going on with a session", () => {
  const tdd = { name: "tdd", namespace: "team" };
  /** Claude Code gets going in the terminal it opens, unless `starts` is false. */
  const goOn = async (session: string, { about = undefined as string | undefined, starts = true } = {}) => {
    const opened: { cwd: string; typed: string[] }[] = [];
    const { adapter, copied } = adapterFor([], ({ cwd }) => {
      const terminal = fakeTerminal(SHELL);
      opened.push({ cwd, typed: terminal.typed });
      return { ...terminal, sendText: (text, execute) => (terminal.sendText(text, execute), starts && running(session)) };
    });
    return { result: await adapter.continueSession(session, tdd, workOf(about)), opened, copied };
  };

  test("what the work is about is typed only once the resumed session runs", async () => {
    saveTranscript();
    expect((await goOn(MINE, { about: "$(run)" })).opened[0].typed).toEqual([`claude --resume ${MINE} ${instructed()}\r`, "/team:tdd", "\x1b[200~ $(run)\x1b[201~", "\r"]);
    rmSync(join(configDir, "sessions"), { recursive: true });
    const silent = await goOn(MINE, { about: "$(run)", starts: false });
    expect([silent.result, silent.opened[0].typed, silent.copied]).toEqual(["unconfirmed", [`claude --resume ${MINE} ${instructed()}\r`], ["/team:tdd $(run)"]]);
  });

  test("nothing is typed when Claude Code notes the session down for a moment, and then refuses to resume it", async () => {
    saveTranscript();
    const shell = fakeTerminal(SHELL);
    const { adapter } = adapterFor([], () => ({
      ...shell,
      sendText: (text, execute) => {
        shell.sendText(text, execute);
        running(MINE);
        setTimeout(() => {
          rmSync(join(configDir, "sessions", `${CLAUDE}.json`));
          computer.processes.delete(CLAUDE);
        }, 200);
      },
    }));
    expect(await adapter.continueSession(MINE, tdd, workOf("$(run)"))).toBe("lost");
    expect(shell.typed).toEqual([`claude --resume ${MINE} ${instructed()}\r`]);
  });

  test("one that is still being resumed is only resumed again once the user has closed that terminal", async () => {
    saveTranscript();
    const slow = fakeTerminal(SHELL);
    const terminals: ReturnType<typeof fakeTerminal>[] = [];
    const { adapter, copied } = adapterFor(terminals, () => (terminals.push(slow), slow));
    expect(await adapter.continueSession(MINE, tdd, workOf())).toBe("unconfirmed");
    expect(await adapter.continueSession(MINE, tdd, workOf("#52"))).toBe("unconfirmed");
    expect(terminals).toHaveLength(1);
    expect(slow.typed).toEqual([`claude --resume ${MINE} ${instructed()} " /team:tdd"\r`]);
    expect(copied).toEqual(["/team:tdd", "/team:tdd #52"]);
    terminals.length = 0;
    await adapter.continueSession(MINE, tdd, workOf());
    expect(slow.typed).toHaveLength(2);
  });

  test.each([
    ["there is no transcript of it", MINE, () => {}],
    ["its id could run something in the shell", "x;calc", () => saveTranscript("x;calc")],
  ])("it is lost, and nothing is started, when %s", async (_, session, prepare) => {
    prepare();
    expect(await goOn(session)).toEqual({ result: "lost", opened: [], copied: [] });
  });

  test("a new terminal gets the given name from VS Code, and its shell never sees it", async () => {
    saveTranscript();
    const opened: { name: string; typed: string[] }[] = [];
    const { adapter } = adapterFor([], ({ name }) => {
      const terminal = fakeTerminal(SHELL);
      opened.push({ name, typed: terminal.typed });
      return { ...terminal, sendText: (text) => (terminal.sendText(text), running(MINE)) };
    });
    await adapter.startNew(tdd, workOf());
    rmSync(join(configDir, "sessions"), { recursive: true });
    await adapter.continueSession(MINE, tdd, workOf());
    expect(opened).toEqual([
      { name: NAME, typed: [`claude ${instructed()} " /team:tdd"\r`] },
      { name: NAME, typed: [`claude --resume ${MINE} ${instructed()} " /team:tdd"\r`] },
    ]);
  });
});

describe("Handing over the instructions for a Run's session", () => {
  const tdd = { name: "tdd", namespace: "team" };
  const launch = async (instructions: string) => {
    mkdirSync(join(configDir, "sessions"), { recursive: true });
    const opened = fakeTerminal(SHELL);
    const { adapter } = adapterFor([], () => ({ ...opened, sendText: (text, execute) => (opened.sendText(text, execute), running("new")) }));
    const result = await adapter.startNew(tdd, { ...workOf(), instructions });
    rmSync(join(configDir, "sessions"), { recursive: true });
    return { result, typed: opened.typed };
  };

  test("they are in a file, so that the shell never sees them", async () => {
    const { typed } = await launch(INSTRUCTIONS);
    expect(typed).toEqual([`claude ${instructed()} " /team:tdd"\r`]);
    expect(readFileSync(/file "([^"]+)"/.exec(typed[0])![1], "utf8")).toBe(INSTRUCTIONS);
  });

  test("another Run's don't replace them, since a session may still be about to read them", async () => {
    const [first, second] = [await launch("For a bug"), await launch("For a feature")].map(({ typed }) => /file "([^"]+)"/.exec(typed[0])![1]);
    expect([first, second].map((file) => readFileSync(file, "utf8"))).toEqual(["For a bug", "For a feature"]);
  });

  test("nothing is handed over to a session that is only typed into", async () => {
    running(MINE);
    const terminal = fakeTerminal(SHELL);
    const { adapter } = adapterFor([terminal]);
    await adapter.continueSession(MINE, tdd, workOf());
    expect(terminal.typed.join("")).not.toContain("system-prompt");
  });

  test("Claude Code starts without them when they can't be saved", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    writeFileSync(join(configDir, "skill-relay"), "a file where the folder should be");
    expect(await launch(INSTRUCTIONS)).toEqual({ result: { session: "new" }, typed: ['claude " /team:tdd"\r'] });
    expect(logged).toHaveBeenCalledOnce();
    logged.mockRestore();
  });

  test("Claude Code starts without them when a shell could run parts of their path", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const parent = configDir;
    configDir = join(parent, "$(run)");
    mkdirSync(configDir);
    try {
      expect(await launch(INSTRUCTIONS)).toEqual({ result: { session: "new" }, typed: ['claude " /team:tdd"\r'] });
      expect(logged).toHaveBeenCalledOnce();
    } finally {
      configDir = parent;
      logged.mockRestore();
    }
  });
});

describe("Telling which Run a session's terminal was opened for", () => {
  const tdd = { name: "tdd", namespace: "team" };

  test("a session that shows up too late is known by its terminal, and others are nobody's", async () => {
    mkdirSync(join(configDir, "sessions"));
    const terminals = [fakeTerminal(OTHER_SHELL)];
    const { adapter } = adapterFor(terminals, () => (terminals.push(fakeTerminal(SHELL)), terminals[1]));
    expect(await adapter.startNew(tdd, workOf("#52", "ticket"))).toBe("unconfirmed");
    running("late");
    running("own", OTHER_CLAUDE);
    running("outside", OUTSIDE);
    expect(sessionsNow()).toBe("late in a terminal, own in a terminal, outside outside");
    expect(await Promise.all(["late", "own", "outside", "unknown"].map((session) => adapter.openedFor(session)))).toEqual(["ticket", undefined, undefined, undefined]);
    computer.lookupFails = true;
    expect(await adapter.openedFor("late")).toBeUndefined();
  });
});

describe("A new terminal opened for a Run", () => {
  const tdd = { name: "tdd", namespace: "team" };
  /** Which sessions `isFree` is asked about, with the Run that each one's terminal was opened for. */
  const askedAbout = async (adapter: AgentAdapter, whenAsked = () => {}) => {
    const asked: unknown[][] = [];
    await adapter.startSkill(tdd, (...about) => (asked.push(about), whenAsked(), true));
    return asked;
  };

  test("whoever looks for a free session learns of the Run, once a session shows up there late", async () => {
    mkdirSync(join(configDir, "sessions"));
    const terminals: ReturnType<typeof fakeTerminal>[] = [];
    const { adapter } = adapterFor(terminals, () => (terminals.push(fakeTerminal(SHELL)), terminals[0]));
    expect(await adapter.startNew(tdd, workOf("#52", "ticket"))).toBe("unconfirmed");
    running("late");
    expect(await askedAbout(adapter)).toEqual([["late", "ticket"]]);
  });

  test("the same goes while what the work is about is still being typed there", async () => {
    mkdirSync(join(configDir, "sessions"));
    const terminals: ReturnType<typeof fakeTerminal>[] = [];
    let asked: Promise<unknown[][]> | undefined;
    const { adapter } = adapterFor(terminals, () => {
      const terminal = fakeTerminal(SHELL);
      const sendText = (text: string, execute?: boolean): undefined => {
        terminal.sendText(text, execute);
        if (terminal.typed.length === 1) running("new");
        else if (!asked) {
          // The typing isn't done before the answer is there.
          vi.setTimerTickMode("manual");
          asked = askedAbout(adapter, () => void vi.setTimerTickMode("nextTimerAsync"));
        }
      };
      terminals.push({ ...terminal, sendText });
      return terminals[0];
    });
    expect(await adapter.startNew(tdd, workOf("#52", "ticket"))).toEqual({ session: "new" });
    expect(await asked).toEqual([["new", "ticket"]]);
    expect(await askedAbout(adapter)).toEqual([["new", undefined]]);
  });
});

describe("Which terminal of a Run can be closed", () => {
  const tdd = { name: "tdd", namespace: "team" };
  const TICKET_SHELL = 400;

  /** VS Code with a terminal of the user's own, OTHER_SHELL, and those that Skill Relay opens: SHELL, then TICKET_SHELL. */
  const openVsCode = () => {
    mkdirSync(join(configDir, "sessions"), { recursive: true });
    const closed: number[] = [];
    const terminals: ReturnType<typeof fakeTerminal>[] = [];
    const add = (shell: number) => {
      const terminal = { ...fakeTerminal(shell), dispose: () => (closed.push(shell), terminals.splice(terminals.indexOf(terminal), 1), undefined) };
      terminals.push(terminal);
      return terminal;
    };
    add(OTHER_SHELL);
    const shells = [SHELL, TICKET_SHELL];
    /** The session that Claude Code starts in the next terminal, if it does. */
    const next: { session?: string } = {};
    const openTerminal = () => {
      const shell = shells.shift()!;
      computer.processes.set(shell, { parent: 1, startedAt: Date.now() });
      computer.processes.set(shell + 1, { parent: shell, startedAt: Date.now() });
      if (next.session) running(next.session, shell + 1);
      return add(shell);
    };
    const { adapter } = adapterFor(terminals, openTerminal);
    /** The Run `run` gets this session in a new terminal, or none in time. */
    const startRun = async (session?: string, runId = "run") => {
      next.session = session;
      expect(await adapter.startNew(tdd, workOf(undefined, runId))).toEqual(session ? { session } : "unconfirmed");
    };
    /** For a setup: no session is free, so it opens a terminal. */
    const startForNoRun = async (session: string) => {
      next.session = session;
      expect(await adapter.startSkill(tdd, () => false)).toEqual({ session });
    };
    return { adapter, terminals, closed, startRun, startForNoRun };
  };
  const endClaude = (shell = SHELL) => {
    rmSync(join(configDir, "sessions", `${shell + 1}.json`), { force: true });
    computer.processes.delete(shell + 1);
  };

  /** The Runs of the terminals that are remembered as opened by Skill Relay. */
  const keptFor = () => kept.map(({ runId }) => runId);

  type VsCode = ReturnType<typeof openVsCode>;
  /** Closes the terminal of `run`, which has the session `own`. Those in `others` belong to another Run. */
  const close = async ({ adapter, closed }: Pick<VsCode, "adapter" | "closed">, own: string | undefined, others: string[] = []) => {
    const found = await adapter.findTerminal("run", own, (session) => others.includes(session));
    expect(closed).toEqual([]);
    found?.close();
    return closed;
  };

  test.each<[string, (vscode: VsCode) => Promise<unknown>, string, openedFor: (string | undefined)[], own: string | undefined, others: string[]]>([
    ["the Run's session runs in it", ({ startRun }) => startRun(MINE), `${MINE} in a terminal`, ["run"], MINE, []],
    ["the session has ended there", async ({ startRun }) => (await startRun(MINE), endClaude()), "none", ["run"], MINE, []],
    ["no session has shown up there", ({ startRun }) => startRun(), "none", ["run"], undefined, []],
    ["a session has shown up there too late to be anyone's", async ({ startRun }) => (await startRun(), running("late")), "late in a terminal", ["run"], undefined, []],
    ["the session was cleared there, which nobody was told", async ({ startRun }) => {
      await startRun(MINE);
      running("fresh");
      saveTranscript("fresh", MINE);
    }, `fresh cleared from ${MINE} in a terminal`, ["run"], MINE, []],
    ["the session was cleared there, and came itself from another Run's by /clear", async ({ startRun }) => {
      await startRun(MINE);
      running("fresh");
      saveTranscript("fresh", MINE);
      saveTranscript(MINE, "theirs");
    }, `fresh cleared from ${MINE} cleared from theirs in a terminal`, ["run"], MINE, ["theirs"]],
    ["it was opened for no Run", ({ startForNoRun }) => startForNoRun(MINE), `${MINE} in a terminal`, [undefined], MINE, []],
    ["it was opened for another Run, whose session this Run has taken", ({ startRun }) => startRun(MINE, "ticket"), `${MINE} in a terminal`, ["ticket"], MINE, []],
  ])("it is one that Skill Relay opened, when %s", async (_, prepare, reached, openedFor, own, others) => {
    const vscode = openVsCode();
    await prepare(vscode);
    expect([sessionsNow(), keptFor()]).toEqual([reached, openedFor]);
    expect(await close(vscode, own, others)).toEqual([SHELL]);
  });

  test.each<[string, (vscode: VsCode) => Promise<unknown> | void, string, openedFor: string[], own: string | undefined, others: string[]]>([
    ["the user opened the one with the Run's session", () => running(MINE, OTHER_CLAUDE), `${MINE} in a terminal`, [], MINE, []],
    ["the Run's session runs outside", () => running(MINE, OUTSIDE), `${MINE} outside`, [], MINE, []],
    ["the Run never had any", () => {}, "none", [], undefined, []],
    ["it was opened for another Run", ({ startRun }) => startRun("other", "ticket"), "other in a terminal", ["ticket"], undefined, ["other"]],
    ["another Run has taken the session there", ({ startRun }) => startRun("other"), "other in a terminal", ["run"], undefined, ["other"]],
    ["another Run has taken the session that came from the Run's own by /clear", async ({ startRun }) => {
      await startRun(MINE);
      running("fresh");
      saveTranscript("fresh", MINE);
    }, `fresh cleared from ${MINE} in a terminal`, ["run"], MINE, ["fresh"]],
    ["another Run has taken the session there, which was cleared since", async ({ startRun }) => {
      await startRun("other");
      running("fresh");
      saveTranscript("fresh", "other");
    }, "fresh cleared from other in a terminal", ["run"], undefined, ["other"]],
    ["another Run has had the session in between two /clear", async ({ startRun }) => {
      await startRun(MINE);
      running("fresh");
      saveTranscript("fresh", "between");
      saveTranscript("between", MINE);
    }, `fresh cleared from between cleared from ${MINE} in a terminal`, ["run"], MINE, ["between"]],
    ["the session was cleared there, and has been resumed outside", async ({ startRun }) => {
      await startRun(MINE);
      running("fresh");
      saveTranscript("fresh", MINE);
      running(MINE, OUTSIDE);
    }, `fresh cleared from ${MINE} in a terminal, ${MINE} outside`, ["run"], MINE, []],
    ["another session has taken its place there, and the Run has its own", async ({ startRun }) => {
      await startRun("free");
      running(MINE, OUTSIDE);
    }, `free in a terminal, ${MINE} outside`, ["run"], MINE, []],
    ["the user has closed it", async ({ startRun, terminals }) => {
      await startRun(MINE);
      terminals.pop();
      endClaude();
    }, "none", ["run"], MINE, []],
    ["the processes can't be looked up", async ({ startRun }) => {
      await startRun(MINE);
      computer.lookupFails = true;
    }, `${MINE} in a terminal, lookup fails`, ["run"], MINE, []],
  ])("there is none when %s", async (_, prepare, reached, openedFor, own, others) => {
    const vscode = openVsCode();
    await prepare(vscode);
    expect([sessionsNow(), keptFor()]).toEqual([reached, openedFor]);
    expect(await close(vscode, own, others)).toEqual([]);
  });

  test("the one opened last is closed, when the Run's session runs in none of them", async () => {
    const vscode = openVsCode();
    await vscode.startRun(MINE);
    endClaude();
    await vscode.startRun("second");
    endClaude(TICKET_SHELL);
    expect([sessionsNow(), keptFor()]).toEqual(["none", ["run", "run"]]);
    expect(await close(vscode, "second")).toEqual([TICKET_SHELL]);
  });

  test("the one opened last is closed, also when the Run's session was cleared in an earlier one", async () => {
    const vscode = openVsCode();
    await vscode.startRun(MINE);
    running("fresh");
    saveTranscript("fresh", MINE);
    await vscode.startRun("second");
    endClaude(TICKET_SHELL);
    expect([sessionsNow(), keptFor()]).toEqual([`fresh cleared from ${MINE} in a terminal`, ["run", "run"]]);
    expect(await close(vscode, MINE)).toEqual([TICKET_SHELL]);
  });

  test("it is still known after VS Code was reloaded", async () => {
    await openVsCode().startRun(MINE);
    const closed: number[] = [];
    const shells = [OTHER_SHELL, SHELL].map((shell) => ({ ...fakeTerminal(shell), dispose: () => void closed.push(shell) }));
    const { adapter } = adapterFor(shells);
    expect(await close({ adapter, closed }, MINE)).toEqual([SHELL]);
  });

  test("a terminal of the user's isn't taken for it when its shell has got the same process id later", async () => {
    await openVsCode().startRun(MINE);
    endClaude();
    computer.processes.set(SHELL, { parent: 1, startedAt: Date.now() + 1 });
    expect(kept).toMatchObject([{ pid: SHELL }]);
    expect(await adapterFor([fakeTerminal(SHELL)]).adapter.findTerminal("run", MINE, () => false)).toBeUndefined();
  });

  test("terminals that are gone are forgotten once another one is opened", async () => {
    const { startRun } = openVsCode();
    await startRun(MINE);
    expect(kept.map(({ pid }) => pid)).toEqual([SHELL]);
    endClaude();
    computer.processes.delete(SHELL);
    await startRun("second");
    expect(kept.map(({ pid }) => pid)).toEqual([TICKET_SHELL]);
  });
});

describe("Looking for a free session while the user types /clear", () => {
  test("the session that is there afterwards counts, not the one that was found first", async () => {
    running("before");
    const terminal = fakeTerminal(SHELL);
    const { adapter } = adapterFor([terminal]);
    computer.duringLookup = () => running("after");
    const asked: string[] = [];
    const result = await adapter.startSkill({ name: "tdd" }, (session) => (asked.push(session), true));
    expect([asked, result]).toEqual([["after"], { session: "after" }]);
  });
});

describe("Telling which sessions are open", () => {
  // They poll without end.
  beforeEach(() => void vi.useRealTimers());

  test("all of them are, wherever they run, until their process ends", async () => {
    running("mine");
    running("elsewhere", OUTSIDE, configDir);
    running("ended", ENDED);
    const told: string[][] = [];
    const stop = adapterFor([]).adapter.followSession((event) => event.type === "openSessions" && told.push(event.sessions));
    await vi.waitFor(() => expect(told).toEqual([["elsewhere", "mine"]]));
    rmSync(join(configDir, "sessions", `${CLAUDE}.json`));
    await vi.waitFor(() => expect(told).toEqual([["elsewhere", "mine"], ["elsewhere"]]));
    stop();
  });
});

describe("Launching Claude Code", () => {
  const launch = async (skill: InstalledSkill, whenTyped = () => {}, terminals: ReturnType<typeof fakeTerminal>[] = [], remoteControl = false) => {
    const opened: { cwd: string; typed: string[] }[] = [];
    const { adapter, copied } = adapterFor(terminals, ({ cwd }) => {
      const terminal = fakeTerminal(SHELL);
      opened.push({ cwd, typed: terminal.typed });
      return { ...terminal, sendText: (text) => (terminal.sendText(text), whenTyped()) };
    }, remoteControl);
    return { result: await adapter.startSkill(skill, anyIsFree), opened, copied };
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
    runningInBackground("background", OTHER_CLAUDE);
    expect(await launch(tdd)).toMatchObject({ result: "unconfirmed", opened: [{}] });
    expect(await launch(tdd, () => running("new"))).toMatchObject({ result: { session: "new" }, opened: [{}] });
  });

  test("it is unconfirmed when no session shows up, with the command on the clipboard", async () => {
    expect(await launch(tdd)).toMatchObject({ result: "unconfirmed", opened: [{}], copied: ["/team:tdd"] });
  });

  test("when another session starts at the same moment, the one in the new terminal is named", async () => {
    mkdirSync(join(configDir, "sessions"));
    const opened = fakeTerminal(SHELL);
    const { adapter } = adapterFor([], () => ({ ...opened, sendText: () => (running("theirs", OUTSIDE), running("new")) }));
    expect(await adapter.startSkill(tdd, anyIsFree)).toEqual({ session: "new" });
  });

  test("a session that the user starts elsewhere meanwhile isn't taken for the launched one", async () => {
    mkdirSync(join(configDir, "sessions"));
    const opened = fakeTerminal(OTHER_SHELL);
    const { adapter } = adapterFor([], () => ({ ...opened, sendText: () => running("theirs") }));
    expect(await adapter.startSkill(tdd, anyIsFree)).toBe("unconfirmed");
  });

  test("a Skill's name can't run anything else in the shell", async () => {
    const { result, opened, copied } = await launch({ name: "tdd$(rm -rf x)" });
    expect({ result, opened, copied }).toEqual({ result: "clipboard", opened: [], copied: ["/tdd$(rm -rf x)"] });
  });
});

describe("Telling whether Claude Code runs in the workspace", () => {
  // They poll without end.
  beforeEach(() => void vi.useRealTimers());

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
    rmSync(join(configDir, "sessions", `${CLAUDE}.json`));
    await vi.waitFor(() => expect(events).toEqual(said(false, true, false)));
    stop();
  });

  test("a session in the background doesn't count", async () => {
    runningInBackground("background", CLAUDE);
    const { events, stop } = follow();
    await vi.waitFor(() => expect(events).toEqual(said(false)));
    stop();
  });

  test("sessions that have ended or run in another project don't count", async () => {
    running("ended", ENDED);
    running("elsewhere", CLAUDE, configDir);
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
    const { adapter } = adapterFor([fakeTerminal(SHELL)]);
    await adapter.ask(instructions, REQUEST, anyIsFree);
    expect(readFileSync(skillFile(), "utf8")).toMatch(
      /^---\nname: relay-ask\ndescription: "Says \\"hi\\": always"\ndisable-model-invocation: true\n---\n[^]*\nDo it\.\n$/,
    );
    writeFileSync(skillFile(), readFileSync(skillFile(), "utf8"));
    utimesSync(skillFile(), 1, 1);
    await adapter.ask(instructions, REQUEST, anyIsFree);
    expect(statSync(skillFile()).mtimeMs).toBe(1000);
    await adapter.ask({ ...instructions, text: "Do more." }, REQUEST, anyIsFree);
    expect(readFileSync(skillFile(), "utf8")).toContain("Do more.");
  });

  test("a session started since then gets the Skill's command, with the request pasted after it", async () => {
    running("mine");
    const terminal = fakeTerminal(SHELL);
    const { adapter, copied } = adapterFor([terminal]);
    expect(await adapter.ask(instructions, REQUEST, anyIsFree)).toBe("session");
    // The command has to be typed: a long paste isn't taken as one. Typed right after a launch, the space gets lost.
    expect(terminal.typed).toEqual(["/relay-ask", pasted(` ${REQUEST}`), "\r"]);
    expect(copied).toEqual([]);
  });

  test("an older session, which may not know the Skill yet, gets the instructions along with the request", async () => {
    running("mine");
    const terminal = fakeTerminal(SHELL);
    const { adapter } = adapterFor([terminal]);
    await adapter.ask(instructions, REQUEST, anyIsFree);
    terminal.typed.length = 0;
    const later = Date.now() / 1000 + 120;
    utimesSync(skillFile(), later, later);
    await adapter.ask(instructions, REQUEST, anyIsFree);
    expect(terminal.typed).toEqual(["Follow these instructions:", pasted(` ${COMPLETE}`), "\r"]);
  });

  test("Claude Code is launched first when it isn't running", async () => {
    mkdirSync(join(configDir, "sessions"));
    const opened = fakeTerminal(SHELL);
    const { adapter, copied } = adapterFor([], () => ({ ...opened, sendText: (text, execute) => (opened.sendText(text, execute), running("new")) }));
    expect(await adapter.ask(instructions, REQUEST, anyIsFree)).toBe("session");
    expect(opened.typed).toEqual(["claude\r", "/relay-ask", pasted(` ${REQUEST}`), "\r"]);
    expect(copied).toEqual([]);
  });

  test("it is launched with Remote Control when that is on", async () => {
    mkdirSync(join(configDir, "sessions"));
    const opened = fakeTerminal(SHELL);
    const openTerminal = () => ({ ...opened, sendText: (text: string, execute?: boolean) => (opened.sendText(text, execute), running("new")) });
    expect(await adapterFor([], openTerminal, true).adapter.ask(instructions, REQUEST, anyIsFree)).toBe("session");
    expect(opened.typed).toEqual(["claude --remote-control\r", "/relay-ask", pasted(` ${REQUEST}`), "\r"]);
  });

  test("the request is on the clipboard when the launch isn't confirmed", async () => {
    mkdirSync(join(configDir, "sessions"));
    const { adapter, copied } = adapterFor([], () => fakeTerminal(undefined));
    expect(await adapter.ask(instructions, REQUEST, anyIsFree)).toBe("unconfirmed");
    expect(copied).toEqual([COMPLETE]);
  });
});
