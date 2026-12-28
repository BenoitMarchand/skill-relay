import * as vscode from "vscode";
import type { RepoFiles } from "./core";

/** The files of the folder open in VS Code, wherever it is: on this machine or a remote one. */
export function createRepoFiles(root: vscode.Uri): RepoFiles {
  const at = (path: string) => vscode.Uri.joinPath(root, path);
  return {
    async list(folder) {
      const entries = (await ifExists(vscode.workspace.fs.readDirectory(at(folder)))) ?? [];
      return entries.filter(([, type]) => type & vscode.FileType.File).map(([name]) => name);
    },
    async read(path) {
      const bytes = await ifExists(vscode.workspace.fs.readFile(at(path)));
      return bytes && new TextDecoder().decode(bytes);
    },
    async write(path, text) {
      await vscode.workspace.fs.writeFile(at(path), new TextEncoder().encode(text));
    },
    async delete(path) {
      try {
        await vscode.workspace.fs.delete(at(path), { useTrash: true });
      } catch {
        // Not every file system has a trash, for example on a remote machine.
        await vscode.workspace.fs.delete(at(path));
      }
    },
  };
}

/** Undefined when there is no such file or folder. Any other failure is a real error. */
async function ifExists<T>(reading: Thenable<T>): Promise<T | undefined> {
  try {
    return await reading;
  } catch (error) {
    if (error instanceof vscode.FileSystemError && error.code === "FileNotFound") return undefined;
    throw error;
  }
}
