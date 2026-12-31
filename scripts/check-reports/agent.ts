import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { claudeEnv } from "../realClaude.mjs";

const REPLY_TIMEOUT_MS = 300_000;
const END_TIMEOUT_MS = 10_000;

/** What Claude Code did until it waited for the user again. */
export interface Reply {
  /** Each text it wrote to the user, in order. */
  texts: string[];
  /** The Skills it started by itself. */
  skills: string[];
  /** Whether it wanted to do something that it had no permission for. */
  refused: boolean;
  /** How long the conversation has become. */
  tokens: number;
  model: string;
}

/** The parts of Claude Code's output that are read here. */
interface Line {
  type: string;
  subtype?: string;
  session_id?: string;
  parent_tool_use_id?: string | null;
  is_error?: boolean;
  result?: string;
  permission_denials?: unknown[];
  message?: {
    model: string;
    content: { type: string; text?: string; name?: string; input?: { skill?: string } }[];
    usage: { input_tokens: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
  };
}

interface Launch {
  project: string;
  /** The file with the instruction, which is added to the system prompt. */
  instructions: string;
  model?: string;
  refusesCommands?: boolean;
  /** The session to go on with. */
  resume?: string;
}

/** Starts Claude Code without a terminal, as one process for the whole conversation. The user's own settings and Skills are left out. */
export function startAgent({ project, instructions, model, refusesCommands, resume }: Launch) {
  const args = [
    "-p --input-format stream-json --output-format stream-json --verbose",
    "--setting-sources project --strict-mcp-config --permission-mode acceptEdits",
    `--allowedTools ${refusesCommands ? "Skill" : "Skill,Bash,PowerShell"}`,
    `--append-system-prompt-file "${instructions}"`,
    model ? `--model ${model}` : "",
    resume ? `--resume ${resume}` : "",
  ];
  // Through a shell, which finds `claude` whether it is a program or a script. The model's name comes from the user: `check-reports.mjs` only
  // lets harmless characters through.
  // Elsewhere than on Windows it takes the shell's place, so that stopping the one stops the other.
  const child = spawn(`${process.platform === "win32" ? "" : "exec "}claude ${args.join(" ")}`, { cwd: project, env: claudeEnv, shell: true });
  let errors = "";
  child.stderr.setEncoding("utf8").on("data", (text: string) => (errors += text));
  // Told once it has ended, which is why writing to it fails.
  child.stdin.on("error", ({ message }) => (errors += message));
  const closed = new Promise<void>((resolve) => child.on("close", () => resolve()));
  let session: string | undefined;
  let onLine: (line: Line) => void = () => {};
  createInterface({ input: child.stdout }).on("line", (text) => {
    if (!text.startsWith("{")) return;
    let line: Line;
    try {
      line = JSON.parse(text) as Line;
    } catch {
      // Cut off when it was stopped or crashed.
      errors += `Unreadable output: ${text.slice(0, 200)}\n`;
      return;
    }
    session = line.session_id ?? session;
    onLine(line);
  });

  return {
    session: () => session,
    async say(text: string): Promise<Reply> {
      const reply: Reply = { texts: [], skills: [], refused: false, tokens: 0, model: "" };
      let timer: NodeJS.Timeout | undefined;
      const replied = new Promise<Reply>((resolve, reject) => {
        timer = setTimeout(() => reject(new Error("no reply in time")), REPLY_TIMEOUT_MS);
        void closed.then(() => reject(new Error(`Claude Code ended: ${errors.trim() || "no reason given"}`)));
        onLine = (line) => {
          // What a subagent writes isn't shown to the user.
          if (line.type === "assistant" && line.message && !line.parent_tool_use_id) {
            const { model: by, content, usage } = line.message;
            reply.model = by;
            reply.tokens = usage.input_tokens + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0);
            for (const part of content) {
              if (part.type === "text" && part.text?.trim()) reply.texts.push(part.text);
              if (part.name === "Skill" && part.input?.skill) reply.skills.push(part.input.skill);
            }
          }
          if (line.type !== "result") return;
          reply.refused = (line.permission_denials?.length ?? 0) > 0;
          if (line.is_error) reject(new Error(line.result ?? line.subtype ?? "Claude Code failed"));
          else resolve(reply);
        };
      });
      child.stdin.write(`${JSON.stringify({ type: "user", message: { role: "user", content: text } })}\n`);
      try {
        return await replied;
      } finally {
        clearTimeout(timer);
        onLine = () => {};
      }
    },
    /** Lets it finish by itself, so that the conversation is saved. */
    async end(): Promise<void> {
      child.stdin.end();
      const timer = setTimeout(() => {
        console.log("Claude Code didn't end by itself, and is stopped");
        // Windows would only end the shell around it.
        if (process.platform === "win32") spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"]);
        else child.kill();
      }, END_TIMEOUT_MS);
      await closed;
      clearTimeout(timer);
    },
  };
}

/** Has Claude Code delete all it keeps about a project that was made for a check alone. Yields what went wrong. */
export function forget(project: string): Promise<string[]> {
  return new Promise((resolve) => {
    const child = spawn(`claude purge --yes "${project}"`, { cwd: project, env: claudeEnv, shell: true });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (text: string) => (output += text));
    child.on("close", (status) => resolve(status === 0 ? [] : [`Claude Code still has data about ${project}: ${output.trim()}`]));
  });
}
