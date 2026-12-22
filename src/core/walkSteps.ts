import type { Step } from "./skillPack";

/** Follows every path from the first Step. */
export function walkSteps(steps: Step[]): {
  reached: Set<string>;
  /** One per path that leads back to an earlier Step: the Step ids along the loop, starting and ending with that Step. */
  loops: string[][];
} {
  const byId = new Map(steps.map((step) => [step.id, step]));
  const reached = new Set<string>();
  const loops: string[][] = [];
  const trail: string[] = [];

  const visit = (id: string): void => {
    if (trail.includes(id)) {
      loops.push([...trail.slice(trail.indexOf(id)), id]);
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
