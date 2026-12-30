/** Reads what the user typed as a Ticket: a number, with or without `#`, or a web address. Undefined for anything else. */
export function readTicket(text: string): string | undefined {
  const number = /^#?(\d+)$/.exec(text)?.[1];
  return number ? `#${number}` : ticketUrl(text);
}

/** What a web address may call the Ticket in its query. */
const TICKET_KEY = /^(selectedIssue|issue|ticket|bug|id)$/i;

/**
 * Short enough for a title: `#52` stays as it is. A web address is told by the Ticket that its query names, or by the end of its
 * path, which may come after a `#/`, or by its site when it has none.
 */
export function ticketName(ticket: string): string {
  const url = ticketUrl(ticket);
  if (!url) return ticket;
  const { host, pathname, hash, searchParams } = new URL(url);
  const endOf = (path: string) => path.split("/").filter(Boolean).at(-1);
  const named = [...searchParams].find(([key, value]) => TICKET_KEY.test(key) && /\d/.test(value))?.[1];
  const end = named ?? endOf(hash.startsWith("#/") ? hash.slice(1) : pathname) ?? host;
  return /^\d+$/.test(end) ? `#${end}` : end;
}

/** The Ticket's web address, when that is how it was given. */
export function ticketUrl(ticket: string): string | undefined {
  return /^https?:\/\/\S+$/i.test(ticket) && URL.canParse(ticket) ? ticket : undefined;
}
