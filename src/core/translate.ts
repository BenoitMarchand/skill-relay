/** Translates a user-facing English string, filling `{0}`-style placeholders; the shell plugs in VS Code's l10n. */
export type Translate = (message: string, ...args: (string | number)[]) => string;
