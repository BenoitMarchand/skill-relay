/** Reads what the user typed as a Ticket: a number, with or without `#`, or a web address. Undefined for anything else. */
export function readTicket(text: string): string | undefined {
  const number = /^#?(\d+)$/.exec(text)?.[1];
  return number ? `#${number}` : ticketUrl(text);
}

/** The Ticket's web address, when that is how it was given. */
export function ticketUrl(ticket: string): string | undefined {
  return /^https?:\/\/\S+$/i.test(ticket) && URL.canParse(ticket) ? ticket : undefined;
}
