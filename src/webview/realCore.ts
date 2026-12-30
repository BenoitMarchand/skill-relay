import { readFileSync } from "node:fs";
import { createCore, type AgentEvent, type RepoFiles, type ViewPort } from "../core";
import { fakeAdapter } from "../core/fakeAdapter";
import { memoryFiles } from "../core/memoryFiles";

const defaultSkillPack = readFileSync("skill-packs/default.yaml", "utf8");

/** For tests: a view on a real Core, in an empty repo. What matters is which states that posts, and when. */
export async function viewOnRealCore(port: ViewPort) {
  const repo = memoryFiles({});
  let emit!: (event: AgentEvent) => void;
  const core = createCore({
    adapter: fakeAdapter({ followSession: (listener) => ((emit = listener), () => {}) }),
    translate: (message) => message,
    defaultSkillPack,
    allowLoops: false,
    repo,
    keepRunsOutOfGit: false,
  });
  await core.loadRuns();
  core.followAgent((error) => {
    throw error;
  });
  return { repo, emit: (event: AgentEvent) => emit(event), view: core.attachView(port) };
}

/** Holds up the saving of the next Run. `reached` settles once it is being saved, and it goes on after `save`. */
export function holdSaving(repo: RepoFiles) {
  const { write } = repo;
  let save!: () => void;
  const held = new Promise<void>((resolve) => (save = resolve));
  const reached = new Promise<void>((resolve) => {
    repo.write = async (path, text) => {
      if (path.startsWith(".skill-relay/runs/")) {
        resolve();
        await held;
      }
      await write(path, text);
    };
  });
  return { reached, save };
}
