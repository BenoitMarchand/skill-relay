import type { QuestionRoundPattern } from "./skillPack";
import type { SavedAnswer } from "./workflowRun";

export interface Question {
  /** Such as `1`. Missing when the round wasn't recognised. */
  number?: string;
  title?: string;
  text: string;
  recommendation?: string;
}

export interface QuestionRound {
  questions: Question[];
  /** What the Agent wrote before the first question and after the last one. */
  intro?: string;
  outro?: string;
}

const RULE = /^ {0,3}(?:-{3,}|\*{3,}|_{3,})[ \t]*$/mu;
const RULE_AT_END = new RegExp(`${RULE.source}\\s*(?![^])`, "mu");
const CODE = /^ {0,3}(```|~~~)[^]*?(?:^ {0,3}\1|(?![^]))|`[^`\n]+`/gmu;
/** At the end of a word, unlike in a web address. */
const QUESTION_MARK = /\?(?![\p{L}\p{N}/=&%#.])|[？؟]/u;

/** Splits a message into its questions, the way the Skill Pack says they are written. Undefined when it has none. */
export function readRound(message: string, { question, recommendation }: QuestionRoundPattern): QuestionRound | undefined {
  const starts = [...message.matchAll(new RegExp(question.source, "gmu"))].filter(([matched]) => matched);
  if (starts.length === 0) return undefined;

  let outro = "";
  const questions = starts.map((start, i): Question => {
    let block = message.slice(start.index + start[0].length, starts[i + 1]?.index);
    if (i === starts.length - 1) {
      const rule = RULE.exec(block);
      if (rule) {
        outro = block.slice(rule.index + rule[0].length).trim();
        block = block.slice(0, rule.index);
      }
    }
    block = block.replace(RULE_AT_END, "");
    const { number, title } = start.groups!;
    const recommended = recommendation.exec(block);
    if (!recommended) return { number, title, text: block.trim() };
    return {
      number,
      title,
      text: block.slice(0, recommended.index).trim(),
      recommendation: block.slice(recommended.index + recommended[0].length).trim(),
    };
  });
  const intro = message.slice(0, starts[0].index).replace(RULE_AT_END, "").trim();
  return { questions, ...(intro && { intro }), ...(outro && { outro }) };
}

/** The fallback for a round written in an unknown way: a single question holding the whole message. */
export function rawRound(message: string): QuestionRound | undefined {
  return QUESTION_MARK.test(message.replace(CODE, "")) ? { questions: [{ text: message.trim() }] } : undefined;
}

export const isRecognised = ({ questions }: QuestionRound): boolean => questions[0].number !== undefined;

/** The reply to the Agent. A blank Answer is left out; undefined when all are. */
export function formatAnswers({ questions }: QuestionRound, answers: string[]): string | undefined {
  const lines = answered(questions, answers).map(([{ number }, answer]) => (number === undefined ? answer : `Q${number}) ${answer}`));
  return lines.length > 0 ? lines.join("\n") : undefined;
}

/** What a Workflow Run keeps of the Answers. */
export function toSavedAnswers({ questions }: QuestionRound, answers: string[], step: string | undefined, now: Date): SavedAnswer[] {
  return answered(questions, answers).map(([{ number, title, text, recommendation }, answer]) => ({
    ...(step && { step }),
    answeredAt: now.toISOString(),
    question: number === undefined ? text : `Q${number} - ${title}\n\n${text}`.trim(),
    ...(recommendation && { recommendation }),
    answer,
  }));
}

function answered(questions: Question[], answers: string[]): [Question, string][] {
  return questions.flatMap((question, i): [Question, string][] => {
    const answer = answers[i]?.trim();
    return answer ? [[question, answer]] : [];
  });
}
