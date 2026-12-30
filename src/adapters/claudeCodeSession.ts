import { open, readdir, stat } from "node:fs/promises";
import { basename, join, relative } from "node:path";
import type { AgentEvent, InstalledSkill } from "../core";
import type { ClaudeCodeOptions } from "./claudeCode";
import { ifExists, withRealPaths } from "./files";

/** What Claude Code writes in the user's place when they press Esc, with nothing that says whom it comes from. */
const INTERRUPTED = "[Request interrupted by user";

/** How far before a scan the entries of a session that is new to it may have been written. */
const SLACK_MS = 10_000;

/**
 * Follows the transcripts that Claude Code writes for each session in these projects: one JSON entry per line, only ever
 * added to. They are polled, because file system events are unreliable for files that stay open while they grow.
 */
export function followSessions(
  { configDir, projectDirs, pollInterval }: Required<Pick<ClaudeCodeOptions, "configDir" | "projectDirs" | "pollInterval">>,
  listener: (event: AgentEvent) => void,
): () => void {
  /** For each transcript, how many bytes have been dealt with, and since when its entries count as news. */
  const transcripts = new Map<string, { offset: number; since: number }>();
  let since = Date.now();
  let stopped = false;
  /** The files and folders that couldn't be read last time. */
  const failing = new Set<string>();
  let timer: NodeJS.Timeout | undefined;

  const readNew = async (file: string): Promise<void> => {
    const stats = await ifExists(stat(file));
    if (!stats) return;
    let transcript = transcripts.get(file);
    if (!transcript) {
      // A forked session starts with a copy of an older one's entries, so even a new file may hold old ones.
      transcript = { offset: stats.mtimeMs < since ? stats.size : 0, since };
      transcripts.set(file, transcript);
    }
    if (stats.size <= transcript.offset) return;
    const { text, bytes } = await readLines(file, transcript.offset, stats.size);
    transcript.offset += bytes;

    for (const line of text.split("\n")) {
      const entry = parseEntry(line);
      if (!entry || Date.parse(entry.timestamp ?? "") < transcript.since) continue;
      for (const event of eventsIn(entry, basename(file, ".jsonl"))) if (!stopped) listener(event);
    }
  };

  /** A failure is often temporary, such as a locked file: it is reported once, and the next scan tries again. */
  const attempt = async (path: string, reading: () => Promise<void>): Promise<void> => {
    try {
      await reading();
      failing.delete(path);
    } catch (error) {
      if (!failing.has(path)) console.error("Skill Relay could not read Claude Code's sessions:", error);
      failing.add(path);
    }
  };

  const scan = async (): Promise<void> => {
    const startedAt = Date.now();
    for (const folder of await transcriptFolders(configDir, projectDirs)) {
      await attempt(folder, async () => {
        const files = ((await ifExists(readdir(folder))) ?? []).filter((name) => name.endsWith(".jsonl"));
        for (const file of files.map((name) => join(folder, name))) await attempt(file, () => readNew(file));
      });
    }
    since = Math.max(since, startedAt - SLACK_MS);
  };

  const poll = async (): Promise<void> => {
    await attempt(configDir, scan);
    if (!stopped) timer = setTimeout(() => void poll(), pollInterval);
  };
  void poll();

  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

/** The project whose folder Claude Code has to run in to resume this session. Undefined when there is no transcript of it. */
export async function projectOf(session: string, configDir: string, projectDirs: string[]): Promise<string | undefined> {
  for (const project of projectDirs) {
    for (const folder of await transcriptFolders(configDir, [project])) {
      if (await ifExists(stat(join(folder, `${session}.jsonl`)))) return project;
    }
  }
  return undefined;
}

/** Claude Code names a project's folder after its path, normally the real one behind any link. */
async function transcriptFolders(configDir: string, projectDirs: string[]): Promise<string[]> {
  return (await withRealPaths(projectDirs))
    .map((path) => join(configDir, "projects", path.replace(/[^a-zA-Z0-9]/g, "-")))
    // Compared as paths, since Windows ignores case.
    .filter((folder, i, all) => all.findIndex((other) => relative(other, folder) === "") === i);
}

/** The complete lines in this part of the file. The last one may still be being written. */
async function readLines(file: string, start: number, end: number): Promise<{ text: string; bytes: number }> {
  const handle = await open(file);
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(end - start), 0, end - start, start);
    const bytes = buffer.subarray(0, bytesRead).lastIndexOf("\n") + 1;
    return { text: buffer.toString("utf8", 0, bytes), bytes };
  } finally {
    await handle.close();
  }
}

/** The parts of a transcript entry that matter here. Its format is Claude Code's own and may change. */
interface Entry {
  type?: string;
  timestamp?: string;
  /** Written by a subagent. */
  isSidechain?: boolean;
  message?: {
    content?: string | { type: string; text?: string }[];
    /** Why the model stopped: `end_turn` when it now waits for the user. */
    stop_reason?: string | null;
  };
  /** Who a user entry comes from: subagents and finished background tasks write some too. */
  origin?: { kind?: string };
  /** What a tool returned, in the entry that hands it to the model. */
  toolUseResult?: unknown;
}

function parseEntry(line: string): Entry | undefined {
  try {
    return (JSON.parse(line) as Entry | null) ?? undefined;
  } catch {
    return undefined;
  }
}

function eventsIn({ type, isSidechain, message, origin, toolUseResult }: Entry, session: string): AgentEvent[] {
  if (isSidechain) return [];
  const content = message?.content ?? [];
  const texts = typeof content === "string" ? [content] : content.flatMap((block) => (block.type === "text" && block.text) || []);

  if (type === "assistant") {
    const endsTurn = message?.stop_reason === "end_turn";
    return texts.map((text) => ({ type: "agentMessage", text, endsTurn, session }));
  }
  if (type !== "user") return [];

  // Only the Skill tool's result tells that the Skill was found and allowed to start.
  const { success, commandName } = (toolUseResult ?? {}) as { success?: boolean; commandName?: string };
  if (success && commandName) return [{ type: "skillStarted", skill: readSkill(commandName), startedBy: "agent", session }];
  // Built-in commands such as /clear put the name first instead.
  const typed = texts.flatMap((text) => {
    const [, name, args] = /^<command-message>[^<]*<\/command-message>\s*<command-name>\/([^<]+)<\/command-name>(?:\s*<command-args>([^]*)<\/command-args>)?/.exec(text) ?? [];
    return name ? [{ skill: readSkill(name), ...(args && { args }) }] : [];
  });
  // Subagents and background tasks only write such an entry to have Claude reply to it.
  const stopsReply = (origin?.kind !== undefined && origin.kind !== "human") || texts.some((text) => text.startsWith(INTERRUPTED));
  return [
    ...(stopsReply ? [{ type: "replyStopped" as const, session }] : []),
    ...(origin?.kind === "human" ? [{ type: "userMessage" as const, session }] : []),
    ...typed.map((started): AgentEvent => ({ type: "skillStarted", ...started, startedBy: "user", session })),
  ];
}

/** Reads a name such as `tdd` or, for a plugin's Skill, `plugin:tdd`. */
function readSkill(fullName: string): InstalledSkill {
  const colon = fullName.lastIndexOf(":");
  return colon < 0 ? { name: fullName } : { namespace: fullName.slice(0, colon), name: fullName.slice(colon + 1) };
}
