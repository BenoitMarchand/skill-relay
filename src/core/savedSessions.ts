import { LOCAL_FOLDER, writeLocal } from "./localFiles";
import type { RunSessions } from "./runSessions";
import type { RepoFiles } from "./runStore";

const FILE = `${LOCAL_FOLDER}/sessions.json`;

/** Keeps which session belongs to which Workflow Run while VS Code is closed. Not in the Runs' files, which are shared. */
export class SavedSessions {
  private loading: Promise<void> | undefined;
  private lastTask: Promise<void> = Promise.resolve();

  constructor(
    private readonly repo: RepoFiles,
    private readonly sessions: RunSessions,
  ) {}

  /** Reads the links, the first time only: from then on, the ones in memory are newer. */
  load(): Promise<void> {
    return (this.loading ??= this.read().then((links) => this.sessions.restore(links)));
  }

  save(): Promise<void> {
    this.lastTask = this.lastTask
      // Those not read yet would be lost.
      .then(() => this.load())
      .then(() => writeLocal(this.repo, FILE, `${JSON.stringify(Object.fromEntries(this.sessions.links()), null, 2)}\n`))
      .catch((error) => console.error("Skill Relay could not save which session belongs to which Workflow Run:", error));
    return this.lastTask;
  }

  /** A link that can't be read counts as missing. */
  private async read(): Promise<[runId: string, session: string][]> {
    try {
      const links: unknown = JSON.parse((await this.repo.read(FILE)) ?? "{}");
      if (typeof links !== "object" || links === null || Array.isArray(links)) return [];
      return Object.entries(links).filter((link): link is [string, string] => typeof link[1] === "string" && link[1] !== "");
    } catch (error) {
      console.error("Skill Relay could not read which session belongs to which Workflow Run:", error);
      return [];
    }
  }
}
