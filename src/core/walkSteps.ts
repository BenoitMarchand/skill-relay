import type { Step } from "./skillPack";

/** A path that leads back to an earlier Step. */
export interface Loop {
  from: string;
  to: string;
  /** The Step ids along the loop, starting and ending with `to`. */
  trail: string[];
}

/** The ids of the Steps that can come after this one, and its own. */
export const reachableFrom = (step: Step, steps: Step[]): Set<string> => walkSteps([step, ...steps]).reached;

/** Follows every path from the first Step. */
export function walkSteps(steps: Step[]): {
  reached: Set<string>;
  loops: Loop[];
} {
  const byId = new Map(steps.map((step) => [step.id, step]));
  const reached = new Set<string>();
  const loops: Loop[] = [];
  const trail: string[] = [];

  const visit = (id: string): void => {
    if (trail.includes(id)) {
      loops.push({ from: trail[trail.length - 1], to: id, trail: [...trail.slice(trail.indexOf(id)), id] });
      return;
    }
    if (reached.has(id)) return;
    reached.add(id);
    trail.push(id);
    for (const next of byId.get(id)!.next) visit(next.step);
    trail.pop();
  };
  visit(steps[0].id);

  return { reached, loops };
}
