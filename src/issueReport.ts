/** What helps to look into a problem. Nothing here may tell about the user's work: the issue is public. */
export interface Environment {
  extensionVersion: string;
  editor: string;
  agent: { name: string; version?: string };
  system: string;
  /** The kind of remote machine VS Code works on, such as `wsl`, if any. Never its name. */
  remote: string | undefined;
  language: string;
  settings: Record<string, boolean>;
}

/** The web page where the user completes a new issue for this GitHub repo and submits it, or not. */
export function issueUrl(repository: string, environment: Environment): string {
  const { extensionVersion, editor, agent, system, remote, language, settings } = environment;
  const body = `<!-- This issue will be public. Leave out anything private, such as code, paths and names. -->

### What happened?



### What did you expect?



### How can it be reproduced?

1. 

### Error messages, if any

<!-- Some only show in Help > Toggle Developer Tools > Console. -->

### Environment

- Skill Relay: ${extensionVersion}
- Editor: ${editor}
- ${agent.name}: ${agent.version ?? "(not found, please add it)"}
- System: ${system}
- Remote: ${remote ?? "no"}
- Display language: ${language}
- Settings: ${Object.entries(settings).map(([name, value]) => `${name} = ${value}`).join(", ")}
`;
  return `${repository.replace(/\.git$/, "")}/issues/new?body=${encodeURIComponent(body)}`;
}
