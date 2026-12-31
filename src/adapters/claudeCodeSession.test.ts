import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AgentEvent } from "../core";
import { createClaudeCodeAdapter } from "./claudeCode";

/** Recorded from a real Claude Code session, then shortened and stripped of private details. */
const recorded = readFileSync(join(__dirname, "fixtures", "session.jsonl"), "utf8");
/** What the recorded session amounts to. */
const recordedEvents: AgentEvent[] = [
  { type: "skillStarted", skill: { namespace: "mattpocock-skills", name: "implement" }, startedBy: "user", session: "session", args: "#4" },
  { type: "agentMessage", text: "The `--comments` view left out the ticket body, so I'll fetch it as JSON.", endsTurn: false, session: "session" },
  { type: "skillStarted", skill: { namespace: "mattpocock-skills", name: "tdd" }, startedBy: "agent", session: "session" },
  { type: "skillStarted", skill: { namespace: "mattpocock-skills", name: "code-review" }, startedBy: "agent", session: "session" },
  { type: "agentMessage", text: "❓ **Q1** - **Storage**: Is the repo fine?\n\n➡️ Yes.", endsTurn: true, session: "session" },
  { type: "userMessage", session: "session" },
  // A background task finished, which Claude replies to.
  { type: "replyStopped", session: "session" },
];

/** Recorded in the same way from a conversation that began with /clear, and was compacted later. */
const recordedCleared = readFileSync(join(__dirname, "fixtures", "cleared.jsonl"), "utf8");

const minutesLater = (minutes: number) => new Date(Date.parse("2026-12-22T21:10:00Z") + minutes * 60_000).toISOString();
const entry = (type: "user" | "assistant", content: unknown, more: object = {}) =>
  `${JSON.stringify({ type, isSidechain: false, timestamp: minutesLater(30), message: { role: type, content }, ...more })}\n`;
const says = (text: string, more?: object) => entry("assistant", [{ type: "text", text }], more);
/** Where a conversation came from, the latest last. It has no time of its own. */
const derivedFrom = (...sessions: unknown[]) => `${JSON.stringify({ type: "derived-from", v: 1, sessions })}\n`;
const cleared = (id: string) => ({ type: "claude_code_session", id, via: "clear" });
const message = (text: string, session = "session"): AgentEvent => ({ type: "agentMessage", text, endsTurn: false, session });

let root: string;
let stops: (() => void)[];
beforeEach(() => {
  // The real path, as Claude Code records it: the temporary folder may itself be behind a link.
  root = realpathSync.native(mkdtempSync(join(tmpdir(), "skill-relay-")));
  stops = [];
  // Just before the recorded session.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(minutesLater(0)) });
});
afterEach(() => {
  for (const stop of stops) stop();
  vi.useRealTimers();
  rmSync(root, { recursive: true, force: true });
});

/** The transcript of one of the project's sessions. */
const transcript = (session = "session", project = join(root, "my_project")) => {
  const folder = join(root, "config", "projects", project.replace(/[^a-zA-Z0-9]/g, "-"));
  mkdirSync(folder, { recursive: true });
  return join(folder, `${session}.jsonl`);
};
const follow = (projectDirs = [join(root, "my_project")]) => {
  const events: AgentEvent[] = [];
  const adapter = createClaudeCodeAdapter({ configDir: join(root, "config"), projectDirs, pollInterval: 5, terminals: () => [], openTerminal: () => expect.unreachable(), openedTerminals: { read: () => [], write: () => expect.unreachable() }, clipboard: { writeText: async () => {} } });
  const stop = adapter.followSession((event) => events.push(event));
  stops.push(stop);
  return { events, stop };
};
/** Waits for exactly these events. */
const expectEvents = (events: AgentEvent[], expected: AgentEvent[]) => vi.waitFor(() => expect(events).toEqual(expected), 5000);

describe("Following Claude Code's sessions", () => {
  test("a recorded session yields the Skills started and the Agent's messages", async () => {
    const { events } = follow();
    writeFileSync(transcript(), recorded);
    await expectEvents(events, recordedEvents);
  });

  test("new entries are followed as they are written, even in pieces", async () => {
    writeFileSync(transcript(), "");
    const { events } = follow();
    appendFileSync(transcript(), says("one"));
    await expectEvents(events, [message("one")]);

    const bytes = Buffer.from(says("déjà vu"));
    const middleOfLetter = bytes.indexOf("é") + 1;
    appendFileSync(transcript(), bytes.subarray(0, middleOfLetter));
    await new Promise((resolve) => setTimeout(resolve, 50));
    appendFileSync(transcript(), bytes.subarray(middleOfLetter));
    await expectEvents(events, [message("one"), message("déjà vu")]);
  });

  test("what happened before is left out", async () => {
    // One session ended long ago; the other is still being written, or was copied into a new file by a fork.
    writeFileSync(transcript("ended"), recorded);
    utimesSync(transcript("ended"), new Date(minutesLater(-60)), new Date(minutesLater(-60)));
    writeFileSync(transcript("copied"), says("old", { timestamp: minutesLater(-5) }) + says("new"));
    const { events } = follow();
    await expectEvents(events, [message("new", "copied")]);

    appendFileSync(transcript("ended"), says("resumed"));
    await expectEvents(events, [message("new", "copied"), message("resumed", "ended")]);
  });

  test("a recorded session that began with /clear replaces the one before, and /compact changes nothing", async () => {
    const { events } = follow();
    writeFileSync(transcript("cleared"), recordedCleared);
    await expectEvents(events, [
      { type: "sessionReplaced", from: "session", session: "cleared" },
      { type: "userMessage", session: "cleared", startsSkill: true },
      { type: "skillStarted", skill: { namespace: "mattpocock-skills", name: "diagnosing-bugs" }, startedBy: "user", session: "cleared", args: "#64" },
      message("I'll read the ticket first.", "cleared"),
      message("I'll go on with the fixes.", "cleared"),
    ]);
  });

  test("sessions cleared one right after the other are reported in that order, whatever their ids", async () => {
    writeFileSync(transcript("a"), derivedFrom(cleared("b")) + says("third", { timestamp: minutesLater(3) }));
    writeFileSync(transcript("b"), derivedFrom(cleared("c")) + says("second", { timestamp: minutesLater(2) }));
    writeFileSync(transcript("c"), says("first", { timestamp: minutesLater(1) }));
    const { events } = follow();
    await expectEvents(events, [
      message("first", "c"),
      { type: "sessionReplaced", from: "c", session: "b" },
      message("second", "b"),
      { type: "sessionReplaced", from: "b", session: "a" },
      message("third", "a"),
    ]);
  });

  test("a session that was cleared before is left out", async () => {
    writeFileSync(transcript(), derivedFrom(cleared("earlier")) + says("old", { timestamp: minutesLater(-5) }) + says("new"));
    const { events } = follow();
    await expectEvents(events, [message("new")]);
  });

  test.each([
    ["no earlier session", []],
    ["a fork of a cleared one", [cleared("earlier"), { id: "forked", via: "fork" }]],
    ["one without an id", [{ via: "clear" }]],
    ["one that can't be read", [null]],
  ])("a transcript that names %s replaces none", async (_, origins) => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const { events } = follow();
    const unknown = `${JSON.stringify({ type: "derived-from", sessions: "changed" })}\n${JSON.stringify({ type: "derived-from" })}\n`;
    writeFileSync(transcript(), unknown + derivedFrom(...origins) + says("one"));
    await expectEvents(events, [message("one")]);
    expect(logged).not.toHaveBeenCalled();
    logged.mockRestore();
  });

  test("a Skill that was refused has not started", async () => {
    const { events } = follow();
    const refused =
      entry("assistant", [{ type: "tool_use", id: "t1", name: "Skill", input: { skill: "tdd" } }]) +
      entry("user", [{ type: "tool_result", tool_use_id: "t1", is_error: true, content: "Refused" }], {
        toolUseResult: "Error: Refused",
      });
    writeFileSync(transcript(), refused + says("end"));
    await expectEvents(events, [message("end")]);
  });

  test("a Skill typed with an image attached is recognised, but not one merely mentioned", async () => {
    const { events } = follow();
    const command = "<command-message>tdd</command-message>\n<command-name>/tdd</command-name>";
    writeFileSync(
      transcript(),
      entry("user", `Why does it say ${command}?`) + entry("user", [{ type: "text", text: command }, { type: "image" }]),
    );
    await expectEvents(events, [{ type: "skillStarted", skill: { name: "tdd" }, startedBy: "user", session: "session" }]);
  });

  test("a message that starts no Skill is reported as such, and a built-in command as none", async () => {
    const { events } = follow();
    const builtIn = "<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args></command-args>";
    writeFileSync(transcript(), entry("user", builtIn) + entry("user", "Also fix the title", { origin: { kind: "human" } }) + says("end"));
    await expectEvents(events, [{ type: "userMessage", session: "session" }, message("end")]);
  });

  test("what the user typed after Skill Relay's own command is passed on", async () => {
    const { events } = follow();
    const command = "<command-message>skill-relay</command-message>\n<command-name>/skill-relay</command-name>\n<command-args>done</command-args>";
    writeFileSync(transcript(), entry("user", command, { origin: { kind: "human" } }));
    await expectEvents(events, [
      { type: "userMessage", session: "session", startsSkill: true },
      { type: "skillStarted", skill: { name: "skill-relay" }, startedBy: "user", session: "session", args: "done" },
    ]);
  });

  test.each([
    ["Esc", [{ type: "text", text: "[Request interrupted by user]" }], {}],
    ["Esc while a tool runs", [{ type: "text", text: "[Request interrupted by user for tool use]" }], {}],
    ["a finished background task", "<task-notification>done</task-notification>", { origin: { kind: "task-notification" } }],
  ])("%s is reported as the end of the reply before it", async (_, content, more) => {
    const { events } = follow();
    writeFileSync(transcript(), says("one") + entry("user", content, more) + says("two"));
    await expectEvents(events, [message("one"), { type: "replyStopped", session: "session" }, message("two")]);
  });

  test("subagents and unreadable lines are left out", async () => {
    const { events } = follow();
    writeFileSync(transcript(), says("from a subagent", { isSidechain: true }) + "{ broken\nnull\n" + says("end"));
    await expectEvents(events, [message("end")]);
  });

  test("a transcript that can't be read doesn't hold up the others", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const { events } = follow();
    // A link to itself can't be opened on any system.
    symlinkSync(transcript("a-broken"), transcript("a-broken"), "junction");
    writeFileSync(transcript(), says("one"));
    await expectEvents(events, [message("one")]);
    logged.mockRestore();
  });

  test("only the workspace's own sessions are followed", async () => {
    const { events } = follow();
    writeFileSync(transcript("other", join(root, "elsewhere")), says("elsewhere"));
    writeFileSync(transcript(), says("here"));
    await expectEvents(events, [message("here")]);
  });

  test("a workspace opened through a link is followed under its real path", async () => {
    mkdirSync(join(root, "my_project"));
    symlinkSync(join(root, "my_project"), join(root, "link"), "junction");
    const { events } = follow([join(root, "link")]);
    writeFileSync(transcript(), says("here"));
    await expectEvents(events, [message("here")]);
  });

  test("nothing more is reported once stopped", async () => {
    const { events, stop } = follow();
    writeFileSync(transcript(), says("one"));
    await expectEvents(events, [message("one")]);
    stop();
    appendFileSync(transcript(), says("two"));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(events).toEqual([message("one")]);
  });
});
