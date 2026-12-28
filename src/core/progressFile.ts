import type { RepoFiles } from "./runStore";
import type { Translate } from "./translate";

const FOLDER = ".skill-relay/local";
export const PROGRESS_FILE = `${FOLDER}/progress.md`;

/** The file that the Agent shows the user's progress from. Git ignores its folder, since it is about this machine only. */
export class ProgressFile {
  private last?: string;
  private lastTask: Promise<void> = Promise.resolve();
  private closed = false;
  /** Whether the file shows a Run. */
  private showsRun = false;

  constructor(
    private readonly repo: RepoFiles,
    private readonly translate: Translate,
  ) {}

  /** Settles once the file holds the text, along with the time. */
  show(text: string): Promise<void> {
    if (!this.closed) this.showsRun = true;
    return this.update(text, false);
  }

  /** Like `show`, but makes no file when there is none. */
  replace(text: string): Promise<void> {
    if (!this.closed) this.showsRun = false;
    return this.update(text, true);
  }

  /** Puts this warning above the Run that the file shows, if any. Nothing changes the file any more. */
  close(warning: string): Promise<void> {
    if (this.showsRun && !this.closed) void this.update(`⚠️ ${warning}\n\n${this.last}`, false);
    this.closed = true;
    return this.lastTask;
  }

  private update(text: string, onlyExisting: boolean): Promise<void> {
    if (this.closed || text === this.last) return this.lastTask;
    this.last = text;
    this.lastTask = this.lastTask.then(async () => {
      try {
        if (onlyExisting && (await this.repo.read(PROGRESS_FILE)) === undefined) return;
        await this.write(text);
      } catch (error) {
        // The next change tries again.
        this.last = undefined;
        console.error("Skill Relay could not save the progress for the Agent:", error);
      }
    });
    return this.lastTask;
  }

  private async write(text: string): Promise<void> {
    await this.repo.write(`${FOLDER}/.gitignore`, "*\n");
    // Swedish dates read the same everywhere: 2026-12-28 14:05.
    const time = new Date().toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" });
    await this.repo.write(PROGRESS_FILE, `${text}\n\n${this.translate("Last updated: {0}", time)}\n`);
  }
}
