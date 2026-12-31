// Runs inside the VS Code that `npm run check-vscode` opens. Reloading the window starts this file again, so each phase ends
// with a reload and leaves what the next one needs in STATE.
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import * as vscode from "vscode";
import defaultSkillPack from "../../skill-packs/default.yaml";
import { createClaudeCodeAdapter } from "../../src/adapters/claudeCode";
import type { OpenedTerminal } from "../../src/adapters/openedTerminals";
import { createCore, type AgentEvent, type ViewState } from "../../src/core";
import { createRepoFiles } from "../../src/repoFiles";

const TICKET = "#52";
const DESCRIPTION = "The form has no text field.\n\nAdd one, with \"quotes\" & $(echo a command).";
const STEP_TIMEOUT_MS = 40_000;
const LATE_PHASE = 4;
const UNKNOWN_SESSION = "11111111-2222-4333-8444-555555555555";
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const folder = vscode.workspace.workspaceFolders![0].uri;
  const inFolder = (name: string) => join(folder.fsPath, name);
  const report = (line: string) => appendFileSync(inFolder("report.txt"), `${line}\n`);
  const quit = () => void vscode.commands.executeCommand("workbench.action.quit");
  const { phase, session } = JSON.parse(readFileSync(inFolder("state.json"), "utf8")) as { phase: number; session?: string };
  try {
    const next = await runPhase(phase, session, folder, context.workspaceState, report);
    if (next) {
      writeFileSync(inFolder("state.json"), JSON.stringify({ phase: phase + 1, session: next }));
      // Never settles: it ends this very process.
      void vscode.commands.executeCommand("workbench.action.reloadWindow");
      return;
    }
    report("PASSED");
  } catch (error) {
    report(`FAILED in phase ${phase}: ${error instanceof Error ? error.message : String(error)}`);
  }
  for (const terminal of vscode.window.terminals) terminal.dispose();
  quit();
}

/** Yields the session to go on with after a reload, if there is more to check. */
async function runPhase(phase: number, known: string | undefined, folder: vscode.Uri, kept: vscode.Memento, report: (line: string) => void): Promise<string | undefined> {
  const configDir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
  let opened = 0;
  let lastOpened: vscode.Terminal | undefined;
  const adapter = createClaudeCodeAdapter({
    configDir,
    projectDirs: [folder.fsPath],
    terminals: () => vscode.window.terminals,
    openTerminal: (options) => (opened++, (lastOpened = vscode.window.createTerminal(options))),
    openedTerminals: { read: () => kept.get<OpenedTerminal[]>("opened", []), write: (terminals) => kept.update("opened", terminals) },
    // Too short for any session, so that it shows up late.
    ...(phase === LATE_PHASE && { launchTimeout: 1 }),
    // The user's own is left alone.
    clipboard: { writeText: async () => {} },
  });
  const core = createCore({
    adapter,
    translate: (message, ...args) => message.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)])),
    defaultSkillPack,
    allowLoops: false,
    repo: createRepoFiles(folder),
    keepRunsOutOfGit: false,
  });
  const events: AgentEvent[] = [];
  let open: string[] | undefined;
  adapter.followSession((event) => (event.type === "openSessions" ? (open = event.sessions) : events.push(event)));
  core.followAgent((error) => report(`Error while following Claude Code: ${String(error)}`));
  await core.loadSkillPacks();
  await core.loadRuns();
  let state: ViewState | undefined;
  const view = core.attachView({ post: (message) => (state = message.state) });
  await view.receive({ type: "ready" });
  const shown = () => {
    if (state?.kind !== "workflows") throw new Error(`no Workflow is shown: ${JSON.stringify(state)}`);
    return state;
  };

  const until = async <T>(what: string, find: () => T | undefined | false): Promise<T> => {
    for (const deadline = Date.now() + STEP_TIMEOUT_MS; Date.now() < deadline; await sleep(200)) {
      const found = find();
      if (found) return found;
    }
    throw new Error(`${what} never happened. Notice: ${shown().notice ?? "none"}`);
  };
  const expect = (what: string, actual: unknown, expected: unknown) => {
    if (actual !== expected) throw new Error(`${what}: expected ${String(expected)}, got ${String(actual)}`);
  };

  const isStartOf = (skill: string) => (event: AgentEvent) => event.type === "skillStarted" && event.skill.name === skill;
  /** Starts a Run of the only Workflow here, which makes it the active one. Yields its id. */
  const startRun = async (about: { ticket: string; description?: string }): Promise<string> => {
    const workflow = shown().packs.flatMap(({ workflows }) => workflows).find(({ title }) => title === "Check");
    await view.receive({ type: "startRun", workflowId: workflow!.id, ...about });
    return shown().run!.id;
  };

  /** Starts the Step whose Skill has the same name, and marks it as done. Yields its session. */
  const doStep = async (name: string, situation: string, expected: { newTerminals: number; session?: string; about?: string }): Promise<string> => {
    events.length = 0;
    opened = 0;
    const start = shown().graph.nodes.find(({ id }) => id === name)?.actions?.[0];
    if (!start) throw new Error(`the Step ${name} can't be started`);
    await view.receive(start.message);
    const isStart = isStartOf(name);
    await until(`the start of ${name}`, () => events.some(isStart));
    const reply = await until(`the reply to ${name}`, () =>
      events.slice(events.findIndex(isStart)).find((event) => event.type === "agentMessage" && event.endsTurn),
    );
    const session = "session" in reply ? reply.session : "";
    expect(`${situation}: new terminals`, opened, expected.newTerminals);
    if (expected.session) expect(`${situation}: session`, session, expected.session);
    const started = events.find(isStart);
    const args = started?.type === "skillStarted" ? started.args : undefined;
    expect(`${situation}: what the Skill was told`, args?.replace(/\r\n?/g, "\n").trim() || undefined, expected.about);
    if (opened > 0 && !vscode.window.terminals.some((terminal) => terminal.name === `Check ${TICKET}`)) {
      throw new Error(`${situation}: no terminal is named after the Run, only ${vscode.window.terminals.map((terminal) => terminal.name).join(", ")}`);
    }
    // Told for information only: the Skills ask for a reply of one word, so the Agent may leave the report out.
    const reported = "text" in reply && reply.text.includes("```skill-relay-step");
    await view.receive({ type: "finishStep", runId: shown().run!.id, stepId: name, state: "done" });
    report(`ok  ${situation}: ${opened > 0 ? "opened a new terminal" : "used the open terminal"}, session ${session}${reported ? ", end of the Step reported" : ""}`);
    return session;
  };
  const closeTerminals = async (session: string) => {
    await until(`${session} being open`, () => open?.includes(session));
    for (const terminal of vscode.window.terminals) terminal.dispose();
    await until("the end of the session", () => vscode.window.terminals.length === 0 && open !== undefined && !open.includes(session));
  };
  /** VS Code brings its terminals back a moment after it has started. */
  const afterReload = async (terminals: number, isOpen: boolean) => {
    await until("word about the open sessions", () => open);
    await sleep(2000);
    expect("terminals after the reload", vscode.window.terminals.length, terminals);
    expect("the session still runs after the reload", open?.includes(known!), isOpen);
    await view.receive({ type: "selectRun", runId: core.listRuns()[0].id });
  };

  switch (phase) {
    case 1: {
      await startRun({ ticket: TICKET, description: DESCRIPTION });
      // The user's own, which the Run has to leave alone.
      const other = vscode.window.createTerminal({ name: "Other", cwd: folder.fsPath });
      other.sendText("claude");
      await until("another session", () => events.some((event) => event.type === "running" && event.running));
      const session = await doStep("alpha", "First Step, another session open", { newTerminals: 1, about: `${TICKET}\n\n${DESCRIPTION}` });
      await closeTerminals(session);
      await doStep("beta", "Terminal closed", { newTerminals: 1, session });
      return session;
    }
    case 2: {
      await afterReload(1, true);
      await doStep("gamma", "VS Code reloaded, terminal open", { newTerminals: 0, session: known });
      // One that the user opened stays, although it is open too.
      const own = vscode.window.createTerminal({ name: "Other", cwd: folder.fsPath });
      expect("the Run's terminal was closed", await core.closeTerminal(shown().run!.id), true);
      await until("the end of the session", () => open !== undefined && !open.includes(known!));
      expect("the terminals that are left", vscode.window.terminals.map(({ name }) => name).join(), "Other");
      expect("the Run has another terminal to close", await core.hasTerminal(shown().run!.id), false);
      own.dispose();
      await until("the end of the other terminal", () => vscode.window.terminals.length === 0);
      report("ok  VS Code reloaded: only the Run's own terminal was closed");
      return known;
    }
    case 3: {
      await afterReload(0, false);
      await doStep("delta", "Terminal closed, VS Code reloaded", { newTerminals: 1, session: known });
      const transcript = join(configDir, "projects", folder.fsPath.replace(/[^a-zA-Z0-9]/g, "-"), `${UNKNOWN_SESSION}.jsonl`);
      // Empty, so that Claude Code refuses it.
      writeFileSync(transcript, "{}\n");
      try {
        expect("a conversation that can't be resumed", await adapter.continueSession(UNKNOWN_SESSION, { name: "alpha" }, { runId: "check", name: "Check", instructions: "" }), "lost");
      } finally {
        rmSync(transcript);
      }
      report("ok  Conversation refused by Claude Code: reported as lost");
      return known;
    }
    case LATE_PHASE: {
      // Read from the file: selecting a Run to see whether it has a session would make it the active one.
      const links = join(folder.fsPath, ".skill-relay", "local", "sessions.json");
      const runOf = (session: string) => (existsSync(links) ? new RegExp(`"([^"]+)"\\s*:\\s*"${session}"`).exec(readFileSync(links, "utf8"))?.[1] : undefined);
      // Without a Ticket or description, Claude Code gets the command at once and runs it when it is ready.
      const late = await startRun({ ticket: "" });
      await view.receive(shown().graph.nodes.find(({ id }) => id === "alpha")!.actions![0].message);
      expect("the session is late", shown().notice?.includes("has not started yet"), true);
      expect("another Run was started", (await startRun({ ticket: "" })) !== late, true);
      expect("the Skill started before the other Run was", events.some(isStartOf("alpha")), false);
      const started = await until("the late start of alpha", () => events.find(isStartOf("alpha")));
      const session = "session" in started ? started.session : "";
      expect("the Run that got the late session", await until("the late session's link to a Run", () => runOf(session)), late);
      report("ok  Session shows up late, another Run active: went to its own Run");
      await until("the reply to alpha", () => events.some((event) => event.type === "agentMessage" && event.endsTurn && event.session === session));
      await view.receive({ type: "selectRun", runId: late });
      await view.receive({ type: "finishStep", runId: late, stepId: "alpha", state: "done" });
      // The one of the phase before is still open too.
      lastOpened!.sendText("/clear");
      const replaced = await until("the session after /clear", () => events.find((event) => event.type === "sessionReplaced"));
      if (replaced.type !== "sessionReplaced") throw new Error("no session was replaced");
      expect("the session that was cleared", replaced.from, session);
      const cleared = replaced.session;
      expect("the Run that got the cleared session", await until("the cleared session's link to a Run", () => runOf(cleared)), late);
      await until("the cleared session being open", () => open?.includes(cleared));
      await doStep("beta", "Session cleared", { newTerminals: 0, session: cleared });
      return undefined;
    }
    default:
      throw new Error("there is no such phase");
  }
}
