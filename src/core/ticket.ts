/** Reads what the user typed as a Ticket: a number, with or without `#`, or a web address. Undefined for anything else. */
export function readTicket(text: string): string | undefined {
  const number = /^#?(\d+)$/.exec(text)?.[1];
  return number ? `#${number}` : ticketUrl(text);
}

/** Short enough for a title: `#52` stays as it is, and a web address is told by its end, or its site when it has no path. */
export function ticketName(ticket: string): string {
  const url = ticketUrl(ticket);
  if (!url) return ticket;
  const { host, pathname } = new URL(url);
  const end = pathname.split("/").filter(Boolean).at(-1) ?? host;
  return /^\d+$/.test(end) ? `#${end}` : end;
}

/** The Ticket's web address, when that is how it was given. */
export function ticketUrl(ticket: string): string | undefined {
  return /^https?:\/\/\S+$/i.test(ticket) && URL.canParse(ticket) ? ticket : undefined;
}
