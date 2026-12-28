import { readFile, realpath } from "node:fs/promises";

/** Undefined when there is no such file. Any other failure is a real error. */
export async function ifExists<T>(reading: Promise<T>): Promise<T | undefined> {
  try {
    return await reading;
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw error;
  }
}

/** Undefined when there is no such file. */
export async function readJson<T>(file: string): Promise<T | undefined> {
  const text = await ifExists(readFile(file, "utf8"));
  return text === undefined ? undefined : (JSON.parse(text) as T);
}

/** Each folder as given, and behind any link: Claude Code normally notes down the real path. */
export async function withRealPaths(folders: string[]): Promise<string[]> {
  return (await Promise.all(folders.map(async (folder) => [folder, (await ifExists(realpath(folder))) ?? folder]))).flat();
}
