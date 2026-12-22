import { parseDocument } from "yaml";

/** A way out of a Step. A Step with several is a branch, where the user chooses the path. */
export interface NextStep {
  step: string;
  /** When to take this path. Always present at a branch. */
  when?: string;
}

export interface Step {
  id: string;
  skill: string;
  next: NextStep[];
}

/** The first Step is where the Workflow starts. Every Step can be reached from it, and Steps never loop. */
export interface Workflow {
  id: string;
  title: string;
  steps: Step[];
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
  /** Names of Skills installed in the Agent. */
  skills: string[];
  workflows: Workflow[];
  setupChecks: SetupCheck[];
  questionRound: QuestionRoundPattern;
}

export type LoadedSkillPack = { ok: true; pack: SkillPack } | { ok: false; errors: string[] };

type Translate = (message: string, ...args: (string | number)[]) => string;
type Mapping = Record<string, unknown>;

/** Reads a Skill Pack's YAML manifest. An invalid one yields every error found, ready to show to the user. */
export function loadSkillPack(manifest: string, translate: Translate): LoadedSkillPack {
  let root: unknown;
  try {
    const document = parseDocument(manifest);
    if (document.errors.length > 0) throw document.errors[0];
    root = document.toJS();
  } catch (error) {
    return { ok: false, errors: [translate("Invalid YAML: {0}", messageOf(error))] };
  }
  if (!isMapping(root)) return { ok: false, errors: [translate("The manifest must be a mapping")] };

  const reader = new ManifestReader(translate);
  const pack = reader.skillPack(root);
  return reader.errors.length > 0 ? { ok: false, errors: reader.errors } : { ok: true, pack };
}

/**
 * Collects errors instead of stopping at the first one. After an error, reading goes on with a stand-in value, so what
 * it returns is only usable when `errors` is empty.
 */
class ManifestReader {
  readonly errors: string[] = [];

  constructor(private readonly translate: Translate) {}

  skillPack(root: Mapping): SkillPack {
    const skills = this.list(root.skills, "skills").map((skill, i) => this.text(skill, `skills[${i}]`));
    return {
      skills,
      workflows: this.workflows(root.workflows, skills),
      setupChecks: this.setupChecks(root.setupChecks),
      questionRound: this.questionRound(root.questionRound),
    };
  }

  private workflows(value: unknown, skills: string[]): Workflow[] {
    const ids = new Set<string>();
    return this.list(value, "workflows").map((item, i) => {
      const path = `workflows[${i}]`;
      const workflow = this.mapping(item, path);
      return {
        id: this.uniqueText(workflow.id, `${path}.id`, ids),
        title: this.text(workflow.title, `${path}.title`),
        steps: this.steps(workflow.steps, `${path}.steps`, skills),
      };
    });
  }

  private steps(value: unknown, path: string, skills: string[]): Step[] {
    const errorsBefore = this.errors.length;
    const ids = new Set<string>();
    const targets: { id: string; path: string }[] = [];

    const steps = this.list(value, path).map((item, i): Step => {
      const stepPath = `${path}[${i}]`;
      const step = this.mapping(item, stepPath);
      const id = this.uniqueText(step.id, `${stepPath}.id`, ids);
      const skill = this.text(step.skill, `${stepPath}.skill`);
      if (skill && !skills.includes(skill)) {
        this.error('"{0}": the Skill "{1}" is not listed in "skills"', `${stepPath}.skill`, skill);
      }
      return { id, skill, next: this.next(step.next, `${stepPath}.next`, targets) };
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

  private next(value: unknown, path: string, targets: { id: string; path: string }[]): NextStep[] {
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
      const next = this.mapping(item, itemPath);
      const step = this.uniqueText(next.step, `${itemPath}.step`, seen);
      targets.push({ id: step, path: `${itemPath}.step` });
      const isBranch = value.length > 1;
      return isBranch || next.when !== undefined ? { step, when: this.text(next.when, `${itemPath}.when`) } : { step };
    });
  }

  /** Every Step must be reachable from the first one, without loops. */
  private checkShape(steps: Step[], path: string): void {
    const byId = new Map(steps.map((step) => [step.id, step]));
    const visited = new Set<string>();
    const trail: string[] = [];
    const visit = (id: string): void => {
      if (trail.includes(id)) {
        const loop = [...trail.slice(trail.indexOf(id)), id];
        this.error('"{0}": the Steps must not loop: {1}', path, loop.join(" → "));
        return;
      }
      if (visited.has(id)) return;
      visited.add(id);
      trail.push(id);
      for (const next of byId.get(id)!.next) visit(next.step);
      trail.pop();
    };
    visit(steps[0].id);

    steps.forEach(({ id }, i) => {
      if (!visited.has(id)) this.error('"{0}": no path leads to the Step "{1}"', `${path}[${i}]`, id);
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
      const check = this.mapping(item, path);
      const id = this.uniqueText(check.id, `${path}.id`, ids);
      const title = this.text(check.title, `${path}.title`);
      if ((check.fileExists === undefined) === (check.heading === undefined)) {
        this.error('"{0}" must have either "fileExists" or "heading" with "inAnyOf"', path);
      }
      if (check.heading === undefined) {
        // Already reported above when missing.
        const fileExists = check.fileExists === undefined ? "" : this.text(check.fileExists, `${path}.fileExists`);
        return { id, title, fileExists };
      }
      if (check.fileExists !== undefined) return { id, title, fileExists: "" };
      const files = this.list(check.inAnyOf, `${path}.inAnyOf`);
      return {
        id,
        title,
        heading: this.text(check.heading, `${path}.heading`),
        inAnyOf: files.map((file, j) => this.text(file, `${path}.inAnyOf[${j}]`)),
      };
    });
  }

  private questionRound(value: unknown): QuestionRoundPattern {
    if (!isMapping(value)) {
      this.error('"{0}" must be a mapping', "questionRound");
      return { question: /(?:)/, recommendation: /(?:)/ };
    }
    return {
      question: this.pattern(value.question, "questionRound.question", ["number", "title"]),
      recommendation: this.pattern(value.recommendation, "questionRound.recommendation"),
    };
  }

  private pattern(value: unknown, path: string, groups: string[] = []): RegExp {
    const source = this.text(value, path);
    if (!source) return /(?:)/;
    let pattern: RegExp;
    try {
      pattern = new RegExp(source, "mu");
    } catch (error) {
      this.error('"{0}" is not a valid regular expression: {1}', path, messageOf(error));
      return /(?:)/;
    }
    // With an empty alternative the pattern matches anything, and a match lists every named group.
    const found = new RegExp(`${source}|`, "mu").exec("")?.groups ?? {};
    for (const group of groups) {
      if (!(group in found)) this.error('"{0}" must have a named group "{1}"', path, group);
    }
    return pattern;
  }

  private mapping(value: unknown, path: string): Mapping {
    if (isMapping(value)) return value;
    this.error('"{0}" must be a mapping', path);
    return {};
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

function isMapping(value: unknown): value is Mapping {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function messageOf(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).trim();
}
