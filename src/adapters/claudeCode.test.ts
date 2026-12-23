import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createClaudeCodeAdapter } from "./claudeCode";

let root: string;
beforeEach(() => (root = mkdtempSync(join(tmpdir(), "skill-relay-"))));
afterEach(() => rmSync(root, { recursive: true, force: true }));

const write = (file: string, content: unknown = "") => {
  const path = join(root, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content));
};
/** The installed Skills, written the way Claude Code shows them. */
const listSkills = async (projectDir = "project") => {
  const adapter = createClaudeCodeAdapter({
    configDir: join(root, "config"),
    projectDirs: [join(root, projectDir)],
    terminals: () => [],
    openTerminal: () => expect.unreachable(),
    clipboard: { writeText: async () => {} },
  });
  const skills = await adapter.listSkills();
  return skills.map(({ namespace, name }) => (namespace ? `${namespace}:${name}` : name)).sort();
};
/** Installs and enables a plugin with the Skill "tdd" at its default place and "pr" at a place its manifest declares. */
const installPlugin = (entry: object = { scope: "user" }) => {
  write("plugin/.claude-plugin/plugin.json", { name: "pack", skills: ["./extra/pr"] });
  write("plugin/skills/tdd/SKILL.md");
  write("plugin/extra/pr/SKILL.md");
  write("config/plugins/installed_plugins.json", {
    version: 2,
    plugins: { "pack@market": [{ installPath: join(root, "plugin"), ...entry }] },
  });
  write("config/settings.json", { enabledPlugins: { "pack@market": true } });
};

describe("Installed Skills in Claude Code", () => {
  test("nothing is installed when Claude Code has no files", async () => {
    expect(await listSkills()).toEqual([]);
  });

  test("the user's and the project's own Skills are listed by name", async () => {
    write("config/skills/mine/SKILL.md");
    write("config/skills/not-a-skill/notes.txt");
    write("project/.claude/skills/ours/SKILL.md");
    expect(await listSkills()).toEqual(["mine", "ours"]);
  });

  test("a plugin's Skills are listed with the plugin's name", async () => {
    installPlugin();
    expect(await listSkills()).toEqual(["pack:pr", "pack:tdd"]);
  });

  test("a disabled plugin's Skills are not listed", async () => {
    installPlugin();
    write("config/settings.json", { enabledPlugins: { "pack@market": false } });
    expect(await listSkills()).toEqual([]);
  });

  test("a plugin that was never enabled is not listed", async () => {
    installPlugin();
    write("config/settings.json", {});
    expect(await listSkills()).toEqual([]);
  });

  test("opening a subfolder of a repo also lists the Skills of its parent folders, up to the repo's root", async () => {
    write("skills-above/.claude/skills/outside/SKILL.md");
    write("skills-above/repo/.git/HEAD");
    write("skills-above/repo/.claude/skills/shared/SKILL.md");
    write("skills-above/repo/packages/.claude/skills/packages/SKILL.md");
    write("skills-above/repo/packages/app/.claude/skills/app/SKILL.md");
    expect(await listSkills("skills-above/repo/packages/app")).toEqual(["app", "packages", "shared"]);
  });

  test("outside a repo, parent folders are left alone", async () => {
    write("folder/.claude/skills/outside/SKILL.md");
    write("folder/app/.claude/skills/app/SKILL.md");
    expect(await listSkills("folder/app")).toEqual(["app"]);
  });

  test("the project's settings win over the user's", async () => {
    installPlugin();
    write("config/settings.json", { enabledPlugins: { "pack@market": false } });
    write("project/.claude/settings.json", { enabledPlugins: { "pack@market": true } });
    expect(await listSkills()).toEqual(["pack:pr", "pack:tdd"]);
  });

  test("a plugin installed for another project is not listed", async () => {
    installPlugin({ scope: "project", projectPath: join(root, "elsewhere") });
    expect(await listSkills()).toEqual([]);
  });

  test("a plugin installed for this project is listed", async () => {
    installPlugin({ scope: "project", projectPath: join(root, "project") });
    expect(await listSkills()).toEqual(["pack:pr", "pack:tdd"]);
  });

  test("an unreadable plugin list is an error, not an empty list", async () => {
    write("config/plugins/installed_plugins.json", "{ broken");
    await expect(listSkills()).rejects.toThrow();
  });
});
