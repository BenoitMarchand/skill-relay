/** What a reply holds in the fenced block of this name. Undefined without one, null when the block never ends. */
export function findBlock(message: string, name: string): string | null | undefined {
  const content = new RegExp(`^ {0,3}\`\`\`${name}[ \\t]*\\r?\\n([^]*?)^ {0,3}\`\`\``, "m").exec(message)?.[1];
  return content ?? (message.includes(`\`\`\`${name}`) ? null : undefined);
}
