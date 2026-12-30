import { LOCAL_FOLDER as FOLDER, writeLocal } from "./localFiles";
import type { RepoFiles } from "./runStore";
import type { Translate } from "./translate";

const EXTENSION = ".md";
/** The active Run's progress. */
export const PROGRESS_FILE = `${FOLDER}/progress${EXTENSION}`;
/** The numbered list of the unfinished Runs. */
export const RUNS_FILE = `${FOLDER}/runs${EXTENSION}`;
/** The progress of the unfinished Run with this number. */
export const numberedFile = (number: number | string) => `${FOLDER}/run-${number}${EXTENSION}`;

/** What became of the commands that were to end a Step, by session, until the Agent has shown it there. */
export const ANSWER_FILE = `${FOLDER}/answer${EXTENSION}`;

/** The files that the Agent shows the user's progress from. Git ignores their folder, since it is about this machine only. */
export class ProgressFiles {
  /** By path: what the files are to say, without the time. */
  private texts = new Map<string, string>();
  /** By path: what the files do say. Those for which that isn't certain are missing. */
  private readonly written = new Map<string, string>();
  private closed = false;
  private lastTask: Promise<void> = Promise.resolve();

  constructor(
    private readonly repo: RepoFiles,
    private readonly translate: Translate,
  ) {}

  /** Writes these files, by path. Any other file of an earlier time gets what `leftover` says for its path. */
  show(texts: Map<string, string>, leftover: (path: string) => string): void {
    if (this.closed) return;
    this.texts = texts;
    void this.inTurn(async () => {
      for (const [path, text] of texts) if (text !== this.written.get(path)) await this.write(path, text);
      const names = (await this.repo.list(FOLDER)).filter((name) => name.endsWith(EXTENSION));
      for (const path of names.map((name) => `${FOLDER}/${name}`)) {
        const text = leftover(path);
        if (!texts.has(path) && text !== this.written.get(path)) await this.write(path, text);
      }
    });
  }

  /** Writes the files again with the time of now, so that an old time tells that nobody does any more. */
  renew(): Promise<void> {
    return this.closed ? this.lastTask : this.rewrite((text) => text);
  }

  /** Puts this warning above what the files say. Nothing changes them any more. */
  close(warning: string): Promise<void> {
    if (this.closed) return this.lastTask;
    this.closed = true;
    return this.rewrite((text) => `⚠️ ${warning}\n\n${text}`);
  }

  private rewrite(change: (text: string) => string): Promise<void> {
    const { texts } = this;
    return this.inTurn(async () => {
      for (const [path, text] of texts) await this.write(path, change(text));
    });
  }

  private async write(path: string, text: string): Promise<void> {
    this.written.delete(path);
    // Swedish dates read the same everywhere: 2026-12-28 14:05.
    const time = new Date().toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" });
    await writeLocal(this.repo, path, `${text}\n\n${this.translate("Last updated: {0}", time)}\n`);
    this.written.set(path, text);
  }

  /** One write at a time. A failure is often temporary, and the next renewal tries again. */
  private inTurn(task: () => Promise<void>): Promise<void> {
    this.lastTask = this.lastTask
      .then(task)
      .catch((error) => console.error("Skill Relay could not save the progress for the Agent:", error));
    return this.lastTask;
  }
}
