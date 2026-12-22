import { readdir, readFile, stat } from "node:fs/promises";
import { basename, join, relative, resolve } from "node:path";
import type { AgentAdapter } from "../core";

export interface ClaudeCodeOptions {
  /** Claude Code's own folder, normally `~/.claude`. */
  configDir: string;
  /** The folders open in the workspace. */
  projectDirs: string[];
}

interface PluginInstall {
  installPath: string;
  /** Only for a plugin installed for a single project. */
  projectPath?: string;
}

export function createClaudeCodeAdapter({ configDir, projectDirs }: ClaudeCodeOptions): AgentAdapter {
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

  const pluginSkills = async (): Promise<string[]> => {
    const [installed, enabled] = await Promise.all([
      readJson<{ plugins?: Record<string, PluginInstall[]> }>(join(configDir, "plugins", "installed_plugins.json")),
      enabledPlugins(),
    ]);
    const installs = Object.entries(installed?.plugins ?? {})
      .filter(([id]) => enabled[id] !== false)
      .flatMap(([id, entries]) => entries.map((entry) => ({ id, ...entry })))
      .filter(({ projectPath }) => !projectPath || projectDirs.some((dir) => relative(dir, projectPath) === ""));

    const skills = await Promise.all(
      installs.map(async ({ id, installPath }) => {
        const manifest = await readJson<{ name?: string; skills?: string | string[] }>(
          join(installPath, ".claude-plugin", "plugin.json"),
        );
        const plugin = manifest?.name ?? id.split("@")[0];
        const places = ["skills", ...[manifest?.skills ?? []].flat()].map((place) => resolve(installPath, place));
        return (await Promise.all(places.map(skillsIn))).flat().map((skill) => `${plugin}:${skill}`);
      }),
    );
    return skills.flat();
  };

  return {
    name: "Claude Code",
    async listSkills() {
      const ownPlaces = [configDir, ...projectDirs.map((dir) => join(dir, ".claude"))].map((dir) => join(dir, "skills"));
      const skills = await Promise.all([...ownPlaces.map(skillsIn), pluginSkills()]);
      return [...new Set(skills.flat())];
    },
  };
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

async function readJson<T>(file: string): Promise<T | undefined> {
  const text = await ifExists(readFile(file, "utf8"));
  return text === undefined ? undefined : (JSON.parse(text) as T);
}

/** Undefined when there is no such file. Any other failure is a real error. */
async function ifExists<T>(reading: Promise<T>): Promise<T | undefined> {
  try {
    return await reading;
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw error;
  }
}
