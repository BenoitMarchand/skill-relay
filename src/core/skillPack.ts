import type { Translate } from "./translate";
import { walkSteps } from "./walkSteps";
import { isMapping, messageOf, parseYaml, type Mapping } from "./yamlText";

/** A way out of a Step. A Step with several is a branch, where the user chooses the path. */
export interface NextStep {
  step: string;
  /** When to take this path. Always present at a branch. */
  when?: string;
}

export interface Step {
  id: string;
  skill: string;
  /** What the Step is for, in plain words. The Skill's name stands in when missing. */
  title?: string;
  /** What happens in this Step. */
  description?: string;
  /**
   * How the user can go on once the Workflow has ended here. Only at a Step without `next`. The user also finishes the Run
   * there by starting a Skill of another path (`moveToSkill`).
   */
  afterwards?: string;
  next: NextStep[];
}

/** What to call a Step when talking to the user. */
export function stepName({ title, skill }: Step, translate: Translate): string {
  return title ? translate(title) : skill;
}

/** What the Agent is told of a Workflow. */
export interface WorkflowOutline {
  id: string;
  title: string;
  /** The first Step is where the Workflow starts. Every Step can be reached from it. */
  steps: Step[];
}

export interface Workflow extends WorkflowOutline {
  /** By Skill: how the Skill Pack's Steps present it, those of this Workflow first. For a Step added to a Run. */
  skillTexts: Map<string, Pick<Step, "title" | "description">>;
}

/** Passes when the file exists, or when at least one of the files contains the heading. */
export type SetupCheck = { id: string; title: string } & (
  | { fileExists: string }
  | { heading: string; inAnyOf: string[] }
);

/** Finds where each question of a Question Round, and its recommended answer, start. */
export interface QuestionRoundPattern {
  /** Captures the named groups `number` and `title`. */
  question: RegExp;
  recommendation: RegExp;
}

export interface SkillPack {
  title?: string;
  /** Where the Skills come from, such as a plugin's name, to tell them apart from others of the same name. */
  namespace?: string;
  /** The web page that explains how to install the Skills. */
  installUrl?: string;
  /** Names of Skills installed in the Agent, as `name` or `namespace:name`. */
  skills: string[];
  workflows: Workflow[];
  setupChecks: SetupCheck[];
  /** The Skill that prepares a repo so that the checks pass. */
  setupSkill?: string;
  /** Missing when its Skills write their Question Rounds like those of the Default Skill Pack. */
  questionRound?: QuestionRoundPattern;
}

export type LoadedSkillPack = { ok: true; pack: SkillPack } | { ok: false; errors: string[] };

/** A mention of a Step's id, and where it is in the manifest. */
interface StepReference {
  id: string;
  path: string;
}

/** Stands in for a pattern that couldn't be read. */
const ANY_TEXT = /(?:)/;

/** Reads a Skill Pack's YAML manifest. An invalid one yields every error found, ready to show to the user. */
export function loadSkillPack(manifest: string, translate: Translate, allowLoops: boolean): LoadedSkillPack {
  let root: unknown;
  try {
    root = parseYaml(manifest);
  } catch (error) {
    return { ok: false, errors: [translate("Invalid YAML: {0}", messageOf(error))] };
  }
  if (!isMapping(root)) return { ok: false, errors: [translate("The manifest must be a mapping")] };

  const reader = new ManifestReader(translate, allowLoops);
  const pack = reader.skillPack(root);
  return reader.errors.length > 0 ? { ok: false, errors: reader.errors } : { ok: true, pack };
}

/**
 * Collects errors instead of stopping at the first one. After an error, reading goes on with a stand-in value, so what
 * it returns is only usable when `errors` is empty.
 */
class ManifestReader {
  readonly errors: string[] = [];

  constructor(
    private readonly translate: Translate,
    private readonly allowLoops: boolean,
  ) {}

  skillPack(root: Mapping): SkillPack {
    this.checkKeys(root, "manifest", ["title", "namespace", "installUrl", "skills", "workflows", "setupChecks", "setupSkill", "questionRound"]);
    const skills = this.list(root.skills, "skills").map((skill, i) => this.text(skill, `skills[${i}]`));
    return {
      title: root.title === undefined ? undefined : this.text(root.title, "title"),
      namespace: root.namespace === undefined ? undefined : this.text(root.namespace, "namespace"),
      installUrl: this.installUrl(root.installUrl),
      skills,
      workflows: this.workflows(root.workflows, skills),
      setupChecks: root.setupChecks === undefined ? [] : this.setupChecks(root.setupChecks),
      setupSkill: root.setupSkill === undefined ? undefined : this.skill(root.setupSkill, "setupSkill", skills),
      questionRound: root.questionRound === undefined ? undefined : this.questionRound(root.questionRound),
    };
  }

  /** Opened in the browser, so only a web page will do. */
  private installUrl(value: unknown): string | undefined {
    if (value === undefined) return undefined;
    if (typeof value === "string" && URL.canParse(value) && new URL(value).protocol === "https:") return value;
    this.error('"{0}" must be an https address', "installUrl");
    return undefined;
  }

  private workflows(value: unknown, skills: string[]): Workflow[] {
    const ids = new Set<string>();
    const workflows = this.list(value, "workflows").map((item, i) => {
      const path = `workflows[${i}]`;
      const workflow = this.mapping(item, path, ["id", "title", "steps"]);
      return {
        id: this.uniqueText(workflow.id, `${path}.id`, ids),
        title: this.text(workflow.title, `${path}.title`),
        steps: this.steps(workflow.steps, `${path}.steps`, skills),
      };
    });
    const allSteps = workflows.flatMap(({ steps }) => steps);
    return workflows.map((workflow) => {
      const skillTexts: Workflow["skillTexts"] = new Map();
      for (const { skill, title, description } of [...workflow.steps, ...allSteps]) {
        if (title && !skillTexts.has(skill)) skillTexts.set(skill, { title, ...(description && { description }) });
      }
      return { ...workflow, skillTexts };
    });
  }

  private steps(value: unknown, path: string, skills: string[]): Step[] {
    const errorsBefore = this.errors.length;
    const ids = new Set<string>();
    const targets: StepReference[] = [];

    const steps = this.list(value, path).map((item, i): Step => {
      const stepPath = `${path}[${i}]`;
      const step = this.mapping(item, stepPath, ["id", "skill", "title", "description", "afterwards", "next"]);
      const id = this.uniqueText(step.id, `${stepPath}.id`, ids);
      const skill = this.skill(step.skill, `${stepPath}.skill`, skills);
      if (step.afterwards !== undefined && step.next !== undefined) {
        this.error('"{0}" is only for a Step without "next"', `${stepPath}.afterwards`);
      }
      return {
        id,
        skill,
        ...(step.title !== undefined && { title: this.text(step.title, `${stepPath}.title`) }),
        ...(step.description !== undefined && { description: this.text(step.description, `${stepPath}.description`) }),
        ...(step.afterwards !== undefined && { afterwards: this.text(step.afterwards, `${stepPath}.afterwards`) }),
        next: this.next(step.next, `${stepPath}.next`, targets),
      };
    });

    for (const target of targets) {
      if (target.id && !ids.has(target.id)) {
        this.error('"{0}": there is no Step "{1}" in this Workflow', target.path, target.id);
      }
    }
    // The shape of the graph only makes sense once every Step and path is sound.
    if (this.errors.length === errorsBefore) this.checkShape(steps, path);
    return steps;
  }

  private skill(value: unknown, path: string, skills: string[]): string {
    const skill = this.text(value, path);
    if (skill && !skills.includes(skill)) this.error('"{0}": the Skill "{1}" is not listed in "skills"', path, skill);
    return skill;
  }

  private next(value: unknown, path: string, targets: StepReference[]): NextStep[] {
    if (value === undefined) return [];
    if (typeof value === "string" && value) {
      targets.push({ id: value, path });
      return [{ step: value }];
    }
    if (!Array.isArray(value) || value.length === 0) {
      this.error('"{0}" must be a Step id or a list of paths', path);
      return [];
    }
    const seen = new Set<string>();
    return value.map((item, i) => {
      const itemPath = `${path}[${i}]`;
      const next = this.mapping(item, itemPath, ["step", "when"]);
      const step = this.uniqueText(next.step, `${itemPath}.step`, seen);
      targets.push({ id: step, path: `${itemPath}.step` });
      const isBranch = value.length > 1;
      return isBranch || next.when !== undefined ? { step, when: this.text(next.when, `${itemPath}.when`) } : { step };
    });
  }

  /** Every Step must be reachable from the first one, and loops must be allowed. */
  private checkShape(steps: Step[], path: string): void {
    const { reached, loops } = walkSteps(steps);
    if (!this.allowLoops) {
      for (const loop of loops) {
        this.error('"{0}": the Steps loop: {1}. The "Allow Loops" setting permits this.', path, loop.trail.join(" → "));
      }
    }
    steps.forEach(({ id }, i) => {
      if (!reached.has(id)) this.error('"{0}": no path leads to the Step "{1}"', `${path}[${i}]`, id);
    });
  }

  private setupChecks(value: unknown): SetupCheck[] {
    if (!Array.isArray(value)) {
      this.error('"{0}" must be a list', "setupChecks");
      return [];
    }
    const ids = new Set<string>();
    return value.map((item, i): SetupCheck => {
      const path = `setupChecks[${i}]`;
      const check = this.mapping(item, path, ["id", "title", "fileExists", "heading", "inAnyOf"]);
      const id = this.uniqueText(check.id, `${path}.id`, ids);
      const title = this.text(check.title, `${path}.title`);
      const checksFile = check.fileExists !== undefined;
      const checksHeading = check.heading !== undefined;
      if (checksFile === checksHeading) {
        this.error('"{0}" must have either "fileExists" or "heading" with "inAnyOf"', path);
        return { id, title, fileExists: "" };
      }
      if (checksFile) return { id, title, fileExists: this.text(check.fileExists, `${path}.fileExists`) };
      return {
        id,
        title,
        heading: this.text(check.heading, `${path}.heading`),
        inAnyOf: this.list(check.inAnyOf, `${path}.inAnyOf`).map((file, j) => this.text(file, `${path}.inAnyOf[${j}]`)),
      };
    });
  }

  private questionRound(value: unknown): QuestionRoundPattern {
    if (!isMapping(value)) {
      this.error('"{0}" must be a mapping', "questionRound");
      return { question: ANY_TEXT, recommendation: ANY_TEXT };
    }
    this.checkKeys(value, "questionRound", ["question", "recommendation"]);
    return {
      question: this.pattern(value.question, "questionRound.question", ["number", "title"]),
      recommendation: this.pattern(value.recommendation, "questionRound.recommendation"),
    };
  }

  private pattern(value: unknown, path: string, groups: string[] = []): RegExp {
    const source = this.text(value, path);
    if (!source) return ANY_TEXT;
    let pattern: RegExp;
    try {
      pattern = new RegExp(source, "mu");
    } catch (error) {
      this.error('"{0}" is not a valid regular expression: {1}', path, messageOf(error));
      return ANY_TEXT;
    }
    // With an empty alternative the pattern matches anything, and a match lists every named group.
    const found = new RegExp(`${source}|`, "mu").exec("")?.groups ?? {};
    for (const group of groups) {
      if (!(group in found)) this.error('"{0}" must have a named group "{1}"', path, group);
    }
    return pattern;
  }

  private mapping(value: unknown, path: string, keys: string[]): Mapping {
    if (!isMapping(value)) {
      this.error('"{0}" must be a mapping', path);
      return {};
    }
    this.checkKeys(value, path, keys);
    return value;
  }

  /** Catches misspelt keys, which would otherwise be ignored silently. */
  private checkKeys(mapping: Mapping, path: string, known: string[]): void {
    for (const key of Object.keys(mapping)) {
      if (!known.includes(key)) this.error('"{0}": unknown key "{1}"', path, key);
    }
  }

  private list(value: unknown, path: string): unknown[] {
    if (Array.isArray(value) && value.length > 0) return value;
    this.error('"{0}" must be a non-empty list', path);
    return [];
  }

  private text(value: unknown, path: string): string {
    if (typeof value === "string" && value.trim()) return value;
    this.error('"{0}" must be non-empty text', path);
    return "";
  }

  private uniqueText(value: unknown, path: string, seen: Set<string>): string {
    const text = this.text(value, path);
    if (text && seen.has(text)) this.error('"{0}": "{1}" is already used', path, text);
    seen.add(text);
    return text;
  }

  private error(message: string, ...args: string[]): void {
    this.errors.push(this.translate(message, ...args));
  }
}
