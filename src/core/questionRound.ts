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

/**
 * Splits a message into its questions, the way the Skill Pack says they are written. Undefined when it has none. When some
 * are written in another way, the whole message becomes one question, rather than hiding them inside the others.
 */
export function readRound(message: string, { question, recommendation }: QuestionRoundPattern): QuestionRound | undefined {
  const starts = [...message.matchAll(new RegExp(question.source, "gmu"))].filter(([matched]) => matched);
  if (starts.length === 0) return undefined;

  const intro = message.slice(0, starts[0].index).replace(RULE_AT_END, "").trim();
  const blocks = starts.map((start, i) => message.slice(start.index + start[0].length, starts[i + 1]?.index));
  const recommendationsIn = (text: string) =>
    [...text.matchAll(new RegExp(recommendation.source, "gmu"))].filter(([matched]) => matched).length;
  const numbers = starts.map(({ groups }) => Number(groups!.number));
  const missesSome =
    recommendationsIn(intro) > 0 ||
    blocks.some((block) => recommendationsIn(block) > 1) ||
    numbers.some((number, i) => i > 0 && number !== numbers[i - 1] + 1);
  if (missesSome) return { questions: [{ text: message.trim() }] };

  let outro = "";
  const questions = starts.map((start, i): Question => {
    const block = blocks[i].replace(RULE_AT_END, "");
    const { number, title } = start.groups!;
    const recommended = recommendation.exec(block);
    if (!recommended) return { number, title, text: block.trim() };
    let advice = block.slice(recommended.index + recommended[0].length);
    const rule = i === starts.length - 1 && RULE.exec(advice);
    if (rule) {
      outro = advice.slice(rule.index + rule[0].length).trim();
      advice = advice.slice(0, rule.index);
    }
    return { number, title, text: block.slice(0, recommended.index).trim(), recommendation: advice.trim() };
  });
  return { questions, ...(intro && { intro }), ...(outro && { outro }) };
}

/** The fallback for a round written in an unknown way: a single question holding the whole message. */
export function rawRound(message: string): QuestionRound | undefined {
  return QUESTION_MARK.test(message.replace(CODE, "")) ? { questions: [{ text: message.trim() }] } : undefined;
}

export const isRecognised = ({ questions }: QuestionRound): boolean => questions[0].number !== undefined;

/** Such as `Q1`. Undefined when the round wasn't recognised. */
export const labelOf = ({ number }: Question): string | undefined => (number === undefined ? undefined : `Q${number}`);

/** The reply to the Agent. A blank Answer is left out; undefined when all are. */
export function formatAnswers({ questions }: QuestionRound, answers: string[]): string | undefined {
  const lines = answered(questions, answers).map(([question, answer]) => {
    const label = labelOf(question);
    return label ? `${label}) ${answer}` : answer;
  });
  return lines.length > 0 ? lines.join("\n") : undefined;
}

/** What a Workflow Run keeps of the Answers. */
export function toSavedAnswers({ questions }: QuestionRound, answers: string[], step: string | undefined, now: Date): SavedAnswer[] {
  return answered(questions, answers).map(([question, answer]) => {
    const { title, text, recommendation } = question;
    const label = labelOf(question);
    return {
      ...(step && { step }),
      answeredAt: now.toISOString(),
      question: label ? `${label} - ${title}\n\n${text}`.trim() : text,
      ...(recommendation && { recommendation }),
      answer,
    };
  });
}

function answered(questions: Question[], answers: string[]): [Question, string][] {
  return questions.flatMap((question, i): [Question, string][] => {
    const answer = answers[i]?.trim();
    return answer ? [[question, answer]] : [];
  });
}
