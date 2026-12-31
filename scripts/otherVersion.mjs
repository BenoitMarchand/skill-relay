// Lets a script use the code of another version, such as `origin/develop` or the last release.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();

/** The tag of the last release. */
export const lastRelease = () => git("tag", "--list", "v*", "--sort=-v:refname").split("\n")[0];

/**
 * Checks out the version, which any name that Git knows will do for, while `work` runs on its folder. The folder is inside this
 * repo, where Git and ESLint ignore it, so that its code finds this repo's `node_modules` without a link that deleting it could follow.
 * @template T
 * @param {string} ref
 * @param {(folder: string) => Promise<T>} work
 * @returns {Promise<T>}
 */
export async function withVersion(ref, work) {
  const folder = join(process.cwd(), ".scratch", `version-${process.pid}`);
  git("worktree", "add", "--quiet", "--detach", folder, `${ref}^{commit}`);
  const remove = () => {
    if (existsSync(folder)) git("worktree", "remove", "--force", folder);
  };
  const stop = () => {
    remove();
    process.exit(1);
  };
  process.once("SIGINT", stop);
  try {
    return await work(folder);
  } finally {
    process.off("SIGINT", stop);
    remove();
  }
}
