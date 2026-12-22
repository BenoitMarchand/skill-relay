/** Adds or removes one entry of a .gitignore file, leaving everything else as it is. */
export function setIgnored(gitignore: string, entry: string, ignored: boolean): string {
  // Each line with its line break, so that putting them back together changes nothing else.
  const lines = gitignore.match(/.*(?:\r?\n|$)/g) ?? [];
  const isEntry = (line: string) => line.trim() === entry;
  if (!ignored) return lines.filter((line) => !isEntry(line)).join("");
  if (lines.some(isEntry)) return gitignore;
  const lineBreak = gitignore.includes("\r\n") ? "\r\n" : "\n";
  const separator = gitignore === "" || gitignore.endsWith("\n") ? "" : lineBreak;
  return `${gitignore}${separator}${entry}${lineBreak}`;
}
