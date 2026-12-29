// Run by `npm run check-resume`: checks with real Claude Code that a conversation whose terminal was closed can be resumed in
// a new one under the same session id, which Skill Relay depends on (see docs/adr/0002-one-session-per-run.md). It uses a
// little of your plan, so it is never run by the tests or CI.
import { spawn } from "node:child_process";
import console from "node:console";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, relative } from "node:path";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";

const MODEL = "haiku";
/** Long enough to answer whether the folder is to be trusted. */
const TIMEOUT_MS = 45_000;

if (!process.stdin.isTTY || !process.stdout.isTTY) {
  console.error("Run this in a terminal: Claude Code needs one, and may ask you whether it can trust the temporary folder.");
  process.exit(1);
}

const configDir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
const project = realpathSync.native(mkdtempSync(join(tmpdir(), "skill-relay-check-")));
const transcriptsDir = join(configDir, "projects", project.replace(/[^a-zA-Z0-9]/g, "-"));
// Started from within Claude Code, it would take itself for a part of that session.
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name === "CLAUDE_CONFIG_DIR" || !/^CLAUDE/.test(name)));

/** What closing a terminal does to the processes in it. Windows has no such signal, and ends them at once. */
const END = process.platform === "win32" ? "SIGKILL" : "SIGHUP";
const isAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Not allowed to signal it, but it exists.
    return error.code === "EPERM";
  }
};

const parse = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    // It is being written.
    return undefined;
  }
};
const filesIn = (folder, extension) =>
  existsSync(folder) ? readdirSync(folder).filter((name) => name.endsWith(extension)).map((name) => join(folder, name)) : [];
/** What Claude Code notes down about its processes in the temporary folder. */
const notes = () =>
  filesIn(join(configDir, "sessions"), ".json")
    .map((file) => existsSync(file) && parse(readFileSync(file, "utf8")))
    .filter((note) => note && relative(project, note.cwd ?? "") === "");
/** For each transcript, its session id and how many replies it holds. */
const transcripts = () =>
  filesIn(transcriptsDir, ".jsonl").map((file) => {
    const entries = readFileSync(file, "utf8").split("\n").map(parse);
    // One reply may take several entries, such as its thinking and its text.
    const texts = entries.filter(
      (entry) => entry?.type === "assistant" && entry.message?.stop_reason === "end_turn" && entry.message.content?.some?.(({ type }) => type === "text"),
    );
    return { id: relative(transcriptsDir, file).replace(/\.jsonl$/, ""), replies: new Set(texts.map(({ message }) => message.id)).size };
  });

const countReplies = () => transcripts().reduce((sum, { replies }) => sum + replies, 0);

/** Runs Claude Code until it has replied, then ends it the way closing its terminal does. Yields its session id, if it started. */
async function converse(args) {
  const repliesBefore = countReplies();
  const known = notes().map(({ pid }) => pid);
  // Through a shell, which finds `claude` whether it is a program or a script. Nothing in here comes from the user.
  const child = spawn(`claude ${args}`, { cwd: project, env, shell: true, stdio: "inherit" });
  let ended = false;
  child.on("exit", () => (ended = true));
  let note;
  for (const deadline = Date.now() + TIMEOUT_MS; Date.now() < deadline && !ended; ) {
    await sleep(250);
    note = notes().find(({ pid }) => !known.includes(pid)) ?? note;
    if (note && countReplies() > repliesBefore) break;
  }
  const pids = [note?.pid, child.pid].filter(Boolean);
  for (const pid of pids) if (isAlive(pid)) process.kill(pid, END);
  for (const deadline = Date.now() + 5000; Date.now() < deadline && pids.some(isAlive); ) await sleep(100);
  // Otherwise the next one would open the same conversation twice, which says nothing about resuming it.
  if (pids.some(isAlive)) throw new Error("Claude Code could not be ended");
  // Claude Code had no chance to give the terminal back as it was: screen, cursor, mouse, paste and focus reports.
  process.stdout.write("\x1b[?1049l\x1b[?25h\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?2004l\x1b[?1004l\x1b[0m\r\n");
  return note?.sessionId;
}

const report = [];
let works = false;
try {
  console.log(`Starting Claude Code in ${project}, an empty folder. If it asks whether you trust it, say yes.`);
  const first = await converse(`--model ${MODEL} "Reply with OK only"`);
  const before = transcripts();
  report.push(`Started:  noted session ${first ?? "none"}, transcripts ${JSON.stringify(before)}`);
  if (first) {
    const second = await converse(`--model ${MODEL} --resume ${first} "Reply with DONE only"`);
    const after = transcripts();
    report.push(`Resumed:  noted session ${second ?? "none"}, transcripts ${JSON.stringify(after)}`);
    works = second === first && after.length === 1 && after[0].id === first && before[0]?.replies > 0 && after[0].replies > before[0].replies;
  }
} catch (error) {
  report.push(error.message);
} finally {
  // Both were made for this check alone.
  for (const folder of [project, transcriptsDir]) {
    try {
      rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (error) {
      report.push(`Could not delete ${folder}: ${error.message}`);
    }
  }
}
console.log(report.join("\n"));
console.log(works ? "Resuming works: the session keeps its id and its transcript." : "RESUMING DOES NOT WORK as Skill Relay needs it.");
process.exit(works ? 0 : 1);
