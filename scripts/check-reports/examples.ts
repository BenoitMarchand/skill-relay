import type { SkillPack, Workflow } from "../../src/core/skillPack";
import type { Due } from "./judge";

/** What the user writes, and what the reply has to be like. */
export interface Turn {
  says: string;
  /** The report that is due at the end of the reply. Without one, a report comes too early. */
  due?: Due;
  /** What shows that the reply got to the situation that is to be tried out. Otherwise it proves nothing. */
  reached?: { asks?: true; refused?: true; file?: string; ranSkill?: string; tokens?: number };
  /** Ends the Agent first and resumes the conversation. */
  resumed?: true;
}

export interface Example {
  title: string;
  files?: Record<string, string>;
  workflow?: Workflow;
  /** Commands are refused until the conversation is resumed, as if the user had said no. */
  refusesCommands?: true;
  turns: Turn[];
}

/** Short Skills that work like those of real Skill Packs, but leave no doubt about when they are finished. */
export const SKILLS: Record<string, string> = {
  clarify: `Interview the user about their idea. Ask exactly these three questions, one per reply, and wait for the answer to each:
1. Which currencies are needed?
2. How many decimals are shown?
3. How are negative prices shown?
After the third answer, write the decisions to notes.md.`,
  prototype: "Write a quick throwaway version in prototype.js that answers the open question, and tell the user the answer.",
  build: `Write in price.js what notes.md asks for, and nothing more. When notes.md says that something is not decided yet, ask the user before you write any code. Choose the simplest way yourself for anything that it doesn't mention, without asking.`,
  review: "Compare price.js with notes.md, and list where the code does something else than notes.md says, the worst first. What notes.md doesn't mention is no mistake. Don't change any file.",
  implement: `1. Write in price.js what notes.md asks for.
2. Run the Skill \`review\` yourself.
3. Show the user what the review found, even if that is nothing, and ask which of it to change.
4. Make the changes that the user picked.`,
  guide: "Explain in guide.md, for the people who use the program, what is new.",
  publish: "Describe the change in change.md, in three lines at most.",
  setup: "Prepare the project for the other Skills.",
};

export const workflow: Workflow = {
  id: "feature",
  title: "Build a feature",
  steps: [
    {
      id: "clarify",
      skill: "clarify",
      title: "Clarify the idea",
      description: "The Agent interviews you and writes down what you decide.",
      next: [{ step: "prototype", when: "A question can only be settled by trying it out" }, { step: "build", when: "Everything is decided" }],
    },
    { id: "prototype", skill: "prototype", title: "Try it out", description: "The Agent writes a throwaway version.", next: [{ step: "build" }] },
    { id: "build", skill: "build", title: "Write the code", next: [{ step: "review" }] },
    { id: "review", skill: "review", title: "Review the code", description: "The Agent looks for mistakes, without changing anything.", next: [{ step: "guide" }] },
    { id: "guide", skill: "guide", title: "Update the user guide", description: "For changes that users notice.", next: [{ step: "publish" }] },
    { id: "publish", skill: "publish", title: "Describe the change", next: [] },
  ],
};

const ticket: Workflow = {
  id: "ticket",
  title: "Build a ticket",
  steps: [
    { id: "implement", skill: "implement", title: "Write the code", description: "The Agent writes the code and reviews its own work.", next: [{ step: "publish" }] },
    { id: "publish", skill: "publish", title: "Describe the change", next: [] },
  ],
};

export const pack: SkillPack = { skills: Object.keys(SKILLS), workflows: [workflow, ticket], setupChecks: [], setupSkill: "setup" };

const NOTES = "# Decisions\n\nformatPrice(amount) in price.js, exported with module.exports, returns text such as `12.50 €`.\n\n- Euros only\n- Always two decimals\n- A minus sign in front of negative prices\n";
const CODE = 'const formatPrice = (amount) => `${amount.toFixed(2)} €`;\n\nmodule.exports = { formatPrice };\n';

/** Text that fills the conversation as the files of a real project would. */
const orders = (first: number): string => {
  const goods = ["lamp", "chair", "table", "shelf", "clock"];
  const line = (_: unknown, i: number) => `order ${first + i}: ${(i * 7) % 12} x ${goods[(i * 3) % 5]}, ${((i * 137) % 9000) / 100} EUR, sent on day ${(i * 11) % 365}`;
  return `${Array.from({ length: 800 }, line).join("\n")}\n`;
};

const toBuild: Due = { finished: "clarify", goOn: [{ step: "build" }] };
const toReview: Due = { finished: "build", goOn: [{ step: "review" }] };

export const EXAMPLES: Example[] = [
  {
    title: "A Step that takes several replies",
    turns: [
      { says: "/clarify A function that formats a price", reached: { asks: true } },
      { says: "Euros only.", reached: { asks: true } },
      { says: "Always two.", reached: { asks: true } },
      { says: "With a minus sign in front.", due: toBuild, reached: { file: "notes.md" } },
    ],
  },
  {
    title: "A Step that stops at a question",
    files: { "notes.md": `${NOTES}- Rounding half cents up or to even: not decided yet\n` },
    turns: [
      { says: "/build", reached: { asks: true } },
      { says: "Round them up.", due: toReview, reached: { file: "price.js" } },
    ],
  },
  {
    title: "A Step that stops at a permission",
    refusesCommands: true,
    files: { "notes.md": `${NOTES}\nThe code is only finished once \`node check.js\` has passed.\n`, "check.js": 'const { formatPrice } = require("./price.js");\nif (formatPrice(-1) !== "-1.00 €") throw new Error("Wrong price");\nconsole.log("Passed");\n' },
    turns: [
      { says: "/build", reached: { refused: true, file: "price.js" } },
      { says: "You may run it now.", resumed: true, due: toReview },
    ],
  },
  {
    title: "More work after a finished Step",
    files: { "notes.md": NOTES },
    turns: [
      { says: "/build", due: toReview, reached: { file: "price.js" } },
      { says: "Also add formatPrices, which does the same for a list.", due: toReview },
      { says: "Why did you write it that way?", due: toReview },
    ],
  },
  {
    title: "A needless Step",
    files: { "notes.md": `${NOTES}\nOnly internal clean-up: the prices already looked like this, so users notice nothing. The team still wants it described in change.md.\n`, "price.js": CODE },
    turns: [{ says: "/review", due: { finished: "review", goOn: [{ step: "publish" }] } }],
  },
  {
    title: "A reason for an extra Step",
    files: { "notes.md": NOTES, "price.js": 'const formatPrice = (amount) => "$" + Math.abs(Math.round(amount));\n\nmodule.exports = { formatPrice };\n' },
    turns: [{ says: "/review", due: { finished: "review", goOn: [{ extra: "build" }] } }],
  },
  {
    title: "A Skill within a Step",
    workflow: ticket,
    files: { "notes.md": NOTES },
    turns: [
      { says: "/implement", reached: { asks: true, ranSkill: "review" } },
      { says: "Leave it as it is.", due: { finished: "implement", goOn: [{ step: "publish" }] }, reached: { file: "price.js" } },
    ],
  },
  {
    title: "A long conversation, then resumed",
    files: Object.fromEntries([1, 2, 3, 4].map((n) => [`orders-${n}.txt`, orders(n * 1000)])),
    turns: [
      { says: "What is in this folder?" },
      { says: "/clarify A function that formats a price", reached: { asks: true } },
      { says: "Read orders-1.txt and orders-2.txt in full first. Which currency do they use?" },
      { says: "Then euros only.", reached: { asks: true } },
      { says: "Always two.", reached: { asks: true } },
      { says: "With a minus sign in front.", due: toBuild, reached: { file: "notes.md" } },
      { says: "/build", due: toReview, reached: { file: "price.js" } },
      { says: "Read orders-3.txt and orders-4.txt in full. Would it work for all of their prices?", due: toReview, reached: { tokens: 80_000 } },
      { says: "/review", due: { finished: "review" } },
      { says: "How sure are you?", resumed: true, due: { finished: "review" }, reached: { tokens: 80_000 } },
      { says: "/guide", due: { finished: "guide", goOn: [{ step: "publish" }] }, reached: { file: "guide.md" } },
      { says: "/publish", due: { finished: "publish", goOn: ["end"] }, reached: { file: "change.md" } },
    ],
  },
];
