import type { RepoFiles } from "./runStore";
import type { Translate } from "./translate";

const FOLDER = ".skill-relay/local";
export const PROGRESS_FILE = `${FOLDER}/progress.md`;

/** The file that the Agent shows the user's progress from. Git ignores its folder, since it is about this machine only. */
export class ProgressFile {
  /** The active Run's list, if there is one. */
  private list?: string;
  /** What the file says, without the time. Undefined when that isn't certain. */
  private written?: string;
  private closed = false;
  private lastTask: Promise<void> = Promise.resolve();

  constructor(
    private readonly repo: RepoFiles,
    private readonly translate: Translate,
  ) {}

  showRun(list: string): void {
    if (this.closed) return;
    this.list = list;
    void this.inTurn(async () => {
      if (list !== this.written) await this.write(list);
    });
  }

  /** Replaces the list of an earlier Run. Makes no file when there is none. */
  showNoRun(text: string): void {
    if (this.closed) return;
    this.list = undefined;
    void this.inTurn(async () => {
      if (text !== this.written && (await this.repo.read(PROGRESS_FILE)) !== undefined) await this.write(text);
    });
  }

  /** Writes the active Run's list again with the time of now, so that an old time tells that nobody does any more. */
  renew(): Promise<void> {
    const { list } = this;
    return list === undefined || this.closed ? this.lastTask : this.inTurn(() => this.write(list));
  }

  /** Puts this warning above the active Run's list, if there is one. Nothing changes the file any more. */
  close(warning: string): Promise<void> {
    const { list } = this;
    if (list === undefined || this.closed) return this.lastTask;
    this.closed = true;
    return this.inTurn(() => this.write(`⚠️ ${warning}\n\n${list}`));
  }

  private async write(text: string): Promise<void> {
    this.written = undefined;
    await this.repo.write(`${FOLDER}/.gitignore`, "*\n");
    // Swedish dates read the same everywhere: 2026-12-28 14:05.
    const time = new Date().toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" });
    await this.repo.write(PROGRESS_FILE, `${text}\n\n${this.translate("Last updated: {0}", time)}\n`);
    this.written = text;
  }

  /** One write at a time. A failure is often temporary, and the next renewal tries again. */
  private inTurn(task: () => Promise<void>): Promise<void> {
    this.lastTask = this.lastTask
      .then(task)
      .catch((error) => console.error("Skill Relay could not save the progress for the Agent:", error));
    return this.lastTask;
  }
}
