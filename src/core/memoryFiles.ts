import type { RepoFiles } from "./index";

/** For tests: a folder held in memory, on file contents by path. It changes the object it is given, so a test can look there. */
export const memoryFiles = (files: Record<string, string>): RepoFiles => ({
  list: async (folder) =>
    Object.keys(files)
      .filter((path) => path.startsWith(`${folder}/`))
      .map((path) => path.slice(folder.length + 1)),
  read: async (path) => files[path],
  write: async (path, text) => void (files[path] = text),
  delete: async (path) => void delete files[path],
});
