import type { InstalledSkill } from "./index";
import type { RepoFiles } from "./runStore";
import { loadSkillPack, type SkillPack, type Workflow } from "./skillPack";
import type { Translate } from "./translate";
import { messageOf } from "./yamlText";

/** Where users put Skill Packs, both in a repo and in their home folder: one YAML manifest per pack. */
export const SKILL_PACKS_FOLDER = ".skill-relay/packs";
const EXTENSION = /\.ya?ml$/i;

export type PackFiles = Pick<RepoFiles, "list" | "read">;

/** A Skill Pack that can be used. Its Workflows' ids are unique among all packs. */
export interface UsablePack extends SkillPack {
  id: string;
  title: string;
}

/** Why a Skill Pack, or a folder of them, is left out. Ready to show to the user. */
export interface PackProblem {
  title: string;
  details: string[];
}

/** A user's Skill Pack as found: its manifest, or why there is none. */
interface FoundPack {
  /** Its file's name, without the extension. */
  name: string;
  path: string;
  content: { manifest: string } | { error: string };
}

const DEFAULT_ID = "default";

/** The Default Skill Pack and those the user added, in the repo or for all their repos. */
export class SkillPacks {
  usable: UsablePack[] = [];
  problems: PackProblem[] = [];
  private found: FoundPack[] = [];
  private folderProblems: PackProblem[] = [];
  private lastLoad = 0;

  constructor(
    private readonly defaultManifest: string,
    private readonly translate: Translate,
    private allowLoops: boolean,
    private readonly repo: PackFiles | undefined,
    private readonly home: PackFiles | undefined,
  ) {
    this.readManifests();
  }

  /** Looks for the user's Skill Packs again. Yields whether anything has changed. */
  async load(): Promise<boolean> {
    const load = ++this.lastLoad;
    const folders = await Promise.all([this.findIn(this.repo, SKILL_PACKS_FOLDER), this.findIn(this.home, `~/${SKILL_PACKS_FOLDER}`)]);
    // A later load has seen newer files.
    if (load !== this.lastLoad) return false;
    const found = folders.flatMap((folder) => folder.found);
    const folderProblems = folders.flatMap((folder) => folder.problems);
    if (JSON.stringify([found, folderProblems]) === JSON.stringify([this.found, this.folderProblems])) return false;
    this.found = found;
    this.folderProblems = folderProblems;
    this.readManifests();
    return true;
  }

  setAllowLoops(allow: boolean): void {
    this.allowLoops = allow;
    this.readManifests();
  }

  get default(): UsablePack | undefined {
    return this.usable.find(({ id }) => id === DEFAULT_ID);
  }

  get workflows(): Workflow[] {
    return this.usable.flatMap(({ workflows }) => workflows);
  }

  /** The pack this Workflow belongs to. */
  withWorkflow(workflowId: string): UsablePack | undefined {
    return this.usable.find(({ workflows }) => workflows.some(({ id }) => id === workflowId));
  }

  private async findIn(files: PackFiles | undefined, folder: string): Promise<{ found: FoundPack[]; problems: PackProblem[] }> {
    if (!files) return { found: [], problems: [] };
    let names: string[];
    try {
      names = await files.list(SKILL_PACKS_FOLDER);
    } catch (error) {
      const title = this.translate("The Skill Packs in {0} can't be read", folder);
      return { found: [], problems: [{ title, details: [messageOf(error)] }] };
    }
    const manifests = names.filter((name) => EXTENSION.test(name)).sort();
    const found = manifests.map(async (file): Promise<FoundPack[]> => {
      const pack = { name: file.replace(EXTENSION, ""), path: `${folder}/${file}` };
      try {
        const manifest = await files.read(`${SKILL_PACKS_FOLDER}/${file}`);
        // Deleted since it was listed.
        return manifest === undefined ? [] : [{ ...pack, content: { manifest } }];
      } catch (error) {
        return [{ ...pack, content: { error: messageOf(error) } }];
      }
    });
    return { found: (await Promise.all(found)).flat(), problems: [] };
  }

  private readManifests(): void {
    this.usable = [];
    this.problems = [];
    const loaded = loadSkillPack(this.defaultManifest, this.translate, this.allowLoops);
    if (loaded.ok) this.usable.push({ ...loaded.pack, id: DEFAULT_ID, title: this.translate("Default Skill Pack") });
    else this.problems.push({ title: this.translate("The Default Skill Pack can't be loaded"), details: loaded.errors });

    const pathOf = new Map<string, string>();
    for (const { name, path, content } of this.found) {
      const errors = this.addPack(name, path, content, pathOf.get(name));
      if (errors) this.problems.push({ title: this.translate("The Skill Pack {0} can't be loaded", path), details: errors });
      // Even an invalid pack keeps its name: its Workflow Runs must not end up following another pack.
      if (!pathOf.has(name)) pathOf.set(name, path);
    }
    this.problems.push(...this.folderProblems);
  }

  /** Yields what is wrong with the pack, if anything. */
  private addPack(name: string, path: string, content: FoundPack["content"], sameName: string | undefined): string[] | undefined {
    if (sameName) return [this.translate("{0} has the same name and is used instead", sameName)];
    if ("error" in content) return [content.error];
    const loaded = loadSkillPack(content.manifest, this.translate, this.allowLoops);
    if (!loaded.ok) return loaded.errors;
    const { pack } = loaded;
    this.usable.push({
      ...pack,
      id: path,
      title: pack.title ? this.translate(pack.title) : name,
      // Saved in Workflow Runs, so it must stay the same on a teammate's machine.
      workflows: pack.workflows.map((workflow) => ({ ...workflow, id: `${name}/${workflow.id}` })),
    });
    return undefined;
  }
}

/** A pack names a Skill as `name`, or as `namespace:name` when it comes from elsewhere than the pack's own namespace. */
function readName(listed: string, pack: SkillPack): InstalledSkill {
  const colon = listed.indexOf(":");
  return colon < 0
    ? { name: listed, namespace: pack.namespace }
    : { name: listed.slice(colon + 1), namespace: listed.slice(0, colon) };
}

/** Whether an installed Skill is the one the pack lists. Without a namespace, it is one the user installed directly, which may be a copy. */
export function isListedAs(listed: string, skill: InstalledSkill, pack: SkillPack): boolean {
  const { name, namespace } = readName(listed, pack);
  return skill.name === name && (skill.namespace === undefined || skill.namespace === namespace);
}

/** The installed Skill that the pack lists under this name, rather its plugin's than one of the same name. */
export function findInstalled(listed: string, pack: SkillPack, installed: InstalledSkill[]): InstalledSkill | undefined {
  const candidates = installed.filter((skill) => isListedAs(listed, skill, pack));
  return candidates.find(({ namespace }) => namespace !== undefined) ?? candidates[0];
}

/** How the pack lists this Skill. Undefined when it isn't one of the pack's. */
export function listedName(skill: InstalledSkill, pack: SkillPack): string | undefined {
  const names = pack.skills.filter((listed) => isListedAs(listed, skill, pack));
  return names.find((listed) => readName(listed, pack).namespace === skill.namespace) ?? names[0];
}
