import type { AgentAdapter } from "./index";

/** For tests: an Agent without Skills, where everything succeeds and nothing happens, except for what is given. */
export const fakeAdapter = (given: Partial<AgentAdapter> = {}): AgentAdapter => ({
  name: "Fake Agent",
  ownSession: "<session>",
  findVersion: async () => undefined,
  listSkills: async () => [],
  followSession: () => () => {},
  sendAnswers: async () => "session",
  startSkill: async () => ({ session: "s1" }),
  launch: async () => ({ session: "s1" }),
  continueSession: async (session) => ({ session }),
  startNew: async () => ({ session: "new" }),
  openedFor: async () => undefined,
  ask: async () => "session",
  install: async () => {},
  commandOf: ({ name }) => `/${name}`,
  ...given,
});
