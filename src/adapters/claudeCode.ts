import { readdir, stat } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import type { AgentAdapter, InstalledSkill } from "../core";
import { followSessions } from "./claudeCodeSession";
import { createTerminalSender, type Clipboard, type Terminal } from "./claudeCodeTerminal";
import { ifExists, readJson } from "./files";

export interface ClaudeCodeOptions {
  /** Claude Code's own folder, normally `~/.claude`. */
  configDir: string;
  /** The folders open in the workspace. */
  projectDirs: string[];
  /** Milliseconds between two looks at the session transcripts. */
  pollInterval?: number;
  /** The integrated terminals open now. */
  terminals: () => readonly Terminal[];
  clipboard: Clipboard;
}

interface PluginInstall {
  installPath: string;
  /** Only for a plugin installed for a single project. */
  projectPath?: string;
}

export function createClaudeCodeAdapter({
  configDir,
  projectDirs,
  pollInterval = 1000,
  terminals,
  clipboard,
}: ClaudeCodeOptions): AgentAdapter {
  const sender = createTerminalSender({ configDir, projectDirs, terminals, clipboard });

  /** Later settings win: the user's, then each project's shared and local ones. */
  const enabledPlugins = async (): Promise<Record<string, boolean>> => {
    const files = [
      join(configDir, "settings.json"),
      ...projectDirs.flatMap((dir) => [
        join(dir, ".claude", "settings.json"),
        join(dir, ".claude", "settings.local.json"),
      ]),
    ];
    const settings = await Promise.all(files.map((file) => readJson<{ enabledPlugins?: Record<string, boolean> }>(file)));
    return Object.assign({}, ...settings.map((s) => s?.enabledPlugins));
  };

  const pluginSkills = async (): Promise<InstalledSkill[]> => {
    const [installed, enabled] = await Promise.all([
      readJson<{ plugins?: Record<string, PluginInstall[]> }>(join(configDir, "plugins", "installed_plugins.json")),
      enabledPlugins(),
    ]);
    const installs = Object.entries(installed?.plugins ?? {})
      // Like Claude Code, take a plugin that the settings don't mention as disabled.
      .filter(([id]) => enabled[id])
      .flatMap(([id, entries]) => entries.map((entry) => ({ id, ...entry })))
      .filter(({ projectPath }) => !projectPath || projectDirs.some((dir) => relative(dir, projectPath) === ""));

    const skills = await Promise.all(
      installs.map(async ({ id, installPath }) => {
        const manifest = await readJson<{ name?: string; skills?: string | string[] }>(
          join(installPath, ".claude-plugin", "plugin.json"),
        );
        const plugin = manifest?.name ?? id.split("@")[0];
        const places = ["skills", ...[manifest?.skills ?? []].flat()].map((place) => resolve(installPath, place));
        return (await Promise.all(places.map(skillsIn))).flat().map((name) => ({ namespace: plugin, name }));
      }),
    );
    return skills.flat();
  };

  return {
    name: "Claude Code",
    async listSkills() {
      const projectPlaces = (await Promise.all(projectDirs.map(upToRepoRoot))).flat().map((dir) => join(dir, ".claude"));
      const ownPlaces = [...new Set([configDir, ...projectPlaces])].map((dir) => join(dir, "skills"));
      const [own, fromPlugins] = await Promise.all([Promise.all(ownPlaces.map(skillsIn)), pluginSkills()]);
      return [...own.flat().map((name) => ({ name })), ...fromPlugins];
    },
    followSession: (listener) => followSessions({ configDir, projectDirs, pollInterval }, listener),
    sendAnswers: sender.sendToSession,
    startSkill: ({ name, namespace }, session) => sender.sendCommand(`/${namespace ? `${namespace}:` : ""}${name}`, session),
  };
}

/** The folder and its parents up to the root of its repo, where Claude Code looks for Skills. Only itself outside a repo. */
async function upToRepoRoot(folder: string): Promise<string[]> {
  const folders: string[] = [];
  for (let dir = resolve(folder); ; dir = dirname(dir)) {
    folders.push(dir);
    if (await ifExists(stat(join(dir, ".git")))) return folders;
    if (dirname(dir) === dir) return [folder];
  }
}

/** The Skill at this folder, or else the Skills directly inside it. */
async function skillsIn(dir: string): Promise<string[]> {
  if (await isSkill(dir)) return [basename(dir)];
  const names = (await ifExists(readdir(dir))) ?? [];
  const found = await Promise.all(names.map(async (name) => ((await isSkill(join(dir, name))) ? [name] : [])));
  return found.flat();
}

async function isSkill(dir: string): Promise<boolean> {
  return (await ifExists(stat(join(dir, "SKILL.md")))) !== undefined;
}
