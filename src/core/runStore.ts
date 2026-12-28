import { stringify } from "yaml";
import { setIgnored } from "./gitignore";
import type { Translate } from "./translate";
import { readRun, type LoadedRun, type WorkflowRun } from "./workflowRun";

/** The files of the user's repo. Paths are relative to its root and use `/`. */
export interface RepoFiles {
  /** The names of the files directly inside the folder; none when it doesn't exist. */
  list(folder: string): Promise<string[]>;
  /** Undefined when there is no such file. */
  read(path: string): Promise<string | undefined>;
  /** Creates the file, and its folders, when needed. */
  write(path: string, text: string): Promise<void>;
  /** Where possible, the user can still get the file back from the trash. */
  delete(path: string): Promise<void>;
}

export const RUNS_FOLDER = ".skill-relay/runs";
const GITIGNORE = ".gitignore";
const EXTENSION = ".yaml";
const pathOf = (id: string) => `${RUNS_FOLDER}/${id}${EXTENSION}`;

/**
 * Keeps each Workflow Run in a file of the repo, named after the Run's id. The files are the truth, since teammates and
 * Agents may change them too: `runs` only mirrors what was last read or written.
 */
export class RunStore {
  readonly runs = new Map<string, LoadedRun>();
  private lastTask: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly repo: RepoFiles,
    private readonly translate: Translate,
    /** Called whenever `runs` may have changed. */
    private readonly onChange: () => void,
    private keepOutOfGit: boolean,
  ) {}

  /** Adds the Runs folder to .gitignore, or removes it. */
  setKeepOutOfGit(keep: boolean): Promise<void> {
    this.keepOutOfGit = keep;
    return this.inTurn(() => this.updateGitignore());
  }

  /** Mirrors the files as they are now. */
  load(): Promise<void> {
    return this.inTurn(async () => {
      const names = await this.repo.list(RUNS_FOLDER);
      const ids = names.filter((name) => name.endsWith(EXTENSION)).map((name) => name.slice(0, -EXTENSION.length));
      for (const id of this.runs.keys()) if (!ids.includes(id)) this.runs.delete(id);
      await Promise.all(ids.map((id) => this.reload(id)));
      if (ids.length > 0) await this.ignoreRunsIfAsked();
    });
  }

  /** Saves a new Run and returns its id. */
  add(run: WorkflowRun): Promise<string> {
    return this.inTurn(async () => {
      const time = run.startedAt.slice(0, 19).replace("T", "-").replaceAll(":", "");
      const workflow = run.workflow.replace(/[^\p{L}\p{N}_-]+/gu, "-").replace(/^-+/, "");
      const base = `${time}-${workflow}`;
      let id = base;
      for (let i = 2; (await this.repo.read(pathOf(id))) !== undefined; i++) id = `${base}-${i}`;
      await this.save(id, run);
      return id;
    });
  }

  /** Changes a Run, starting from what its file says now. A Run that has gone or can't be read is left alone. */
  update(id: string, change: (run: WorkflowRun) => WorkflowRun): Promise<void> {
    return this.inTurn(async () => {
      await this.reload(id);
      const loaded = this.runs.get(id);
      if (!loaded?.ok) return;
      const changed = change(loaded.run);
      if (changed !== loaded.run) await this.save(id, changed);
    });
  }

  /** Deletes the Run's file, unless it has already gone. */
  delete(id: string): Promise<void> {
    return this.inTurn(async () => {
      if ((await this.repo.read(pathOf(id))) !== undefined) await this.repo.delete(pathOf(id));
      this.runs.delete(id);
    });
  }

  private async save(id: string, run: WorkflowRun): Promise<void> {
    await this.ignoreRunsIfAsked();
    await this.repo.write(pathOf(id), stringify(run));
    this.runs.set(id, { ok: true, run });
  }

  /** The setting may have been turned on while this repo was closed. When it is off, the entry may be a teammate's. */
  private async ignoreRunsIfAsked(): Promise<void> {
    if (this.keepOutOfGit) await this.updateGitignore();
  }

  private async updateGitignore(): Promise<void> {
    const before = (await this.repo.read(GITIGNORE)) ?? "";
    const after = setIgnored(before, `${RUNS_FOLDER}/`, this.keepOutOfGit);
    if (after !== before) await this.repo.write(GITIGNORE, after);
  }

  private async reload(id: string): Promise<void> {
    const text = await this.repo.read(pathOf(id));
    if (text === undefined) this.runs.delete(id);
    else this.runs.set(id, readRun(text, this.translate));
  }

  /** One task at a time, so that none works from files another is about to change. */
  private inTurn<T>(task: () => Promise<T>): Promise<T> {
    const result = this.lastTask.then(task).finally(this.onChange);
    this.lastTask = result.catch(() => {});
    return result;
  }
}
