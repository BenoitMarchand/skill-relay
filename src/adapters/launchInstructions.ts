import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, sep } from "node:path";
import { ifExists } from "./files";

/** Paths that mean the same in every shell, between double quotes. */
const SHELL_SAFE_PATH = /^[\p{L}\p{M}\p{N}/:._ ~'()+,@-]+$/u;

/**
 * Saves the instructions for Claude Code to add to its system prompt, and yields the options that say so. The text itself must
 * not get to the shell. Without them Claude Code can still be started, so none are given when that fails.
 */
export async function instructionOptions(configDir: string, instructions: string): Promise<string[]> {
  try {
    const folder = join(configDir, "skill-relay");
    // Named after what it says: a session launched a moment ago may still be about to read another one.
    const name = `instructions-${createHash("sha256").update(instructions).digest("hex").slice(0, 16)}.md`;
    const file = join(folder, name);
    // Some shells change backslashes.
    const path = file.split(sep).join("/");
    if (!SHELL_SAFE_PATH.test(path)) throw new Error(`A shell could change the path ${path}`);
    if ((await ifExists(readFile(file, "utf8"))) !== instructions) {
      await mkdir(folder, { recursive: true });
      await writeFile(file, instructions);
    }
    return ["--append-system-prompt-file", `"${path}"`];
  } catch (error) {
    console.error("Skill Relay could not tell Claude Code to report the end of each Step:", error);
    return [];
  }
}
