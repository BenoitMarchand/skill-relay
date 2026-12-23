import type { RepoFiles } from "./runStore";
import type { SetupCheck } from "./skillPack";
import type { Translate } from "./translate";
import { messageOf } from "./yamlText";

/** One thing that must be in place before a Skill Pack's Skills work properly. Ready to show to the user. */
export interface SetupItem {
  id: string;
  label: string;
  passed: boolean;
  /** Why it failed. */
  detail?: string;
  /** The web page that explains how to put it right. */
  installUrl?: string;
}

/** Whether the repo and the Agent are ready for one Skill Pack. */
export interface SetupStatus {
  packId: string;
  title: string;
  items: SetupItem[];
  /** Present when running the Skill Pack's setup may help. */
  run?: { label: string };
}

/** The files whose content decides about this check. */
export const filesOf = (check: SetupCheck): string[] => ("fileExists" in check ? [check.fileExists] : check.inAnyOf);

export async function runCheck(check: SetupCheck, repo: RepoFiles, translate: Translate): Promise<SetupItem> {
  const item = { id: `check:${check.id}`, label: translate(check.title) };
  try {
    const texts = await Promise.all(filesOf(check).map((file) => repo.read(file)));
    if ("fileExists" in check) {
      return texts[0] !== undefined
        ? { ...item, passed: true }
        : { ...item, passed: false, detail: translate("{0} is missing", check.fileExists) };
    }
    const { heading, inAnyOf } = check;
    if (texts.some((text) => text?.split("\n").some((line) => line.trimEnd() === heading.trimEnd()))) {
      return { ...item, passed: true };
    }
    const files = inAnyOf.reduce((list, file) => translate("{0} or {1}", list, file));
    return { ...item, passed: false, detail: translate('No "{0}" heading in {1}', heading, files) };
  } catch (error) {
    return { ...item, passed: false, detail: translate("Can't be read: {0}", messageOf(error)) };
  }
}
