// What the checks with real Claude Code share, and other scripts for their temporary folders.
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

export const configDir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");

/** Started from within Claude Code, it would take itself for a part of that session. */
export const claudeEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => name === "CLAUDE_CONFIG_DIR" || !/^CLAUDE/.test(name)));

export const makeTemporaryFolder = () => realpathSync.native(mkdtempSync(join(tmpdir(), "skill-relay-check-")));

/** Where Claude Code keeps the transcripts of its sessions in this folder. */
export const transcriptsOf = (project) => join(configDir, "projects", project.replace(/[^a-zA-Z0-9]/g, "-"));

/** Deletes folders that were made for a check alone. Yields what went wrong. */
export const deleteFolders = (folders) =>
  folders.flatMap((folder) => {
    try {
      rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      return [];
    } catch (error) {
      return [`Could not delete ${folder}: ${error.message}`];
    }
  });
