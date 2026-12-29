import type { RepoFiles } from "./runStore";

/** For what is about this machine only. Git ignores it. */
export const LOCAL_FOLDER = ".skill-relay/local";

export async function writeLocal(repo: RepoFiles, path: string, text: string): Promise<void> {
  await repo.write(`${LOCAL_FOLDER}/.gitignore`, "*\n");
  await repo.write(path, text);
}
