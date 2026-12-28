import { expect, test } from "vitest";
import { issueUrl, type Environment } from "./issueReport";

const environment: Environment = {
  extensionVersion: "0.1.0",
  editor: "Visual Studio Code 1.151.1",
  agent: { name: "Claude Code", version: "2.1.358" },
  system: "Windows_NT 10.0.26300 (x64)",
  remote: undefined,
  language: "fr",
  settings: { allowLoops: true, remoteControl: false },
};
const bodyOf = (url: string) => new URL(url).searchParams.get("body")!;

test("the link opens a new issue of the repo, with the environment filled in", () => {
  const url = issueUrl("https://github.com/someone/skill-relay.git", environment);
  expect(url).toMatch(/^https:\/\/github\.com\/someone\/skill-relay\/issues\/new\?/);
  expect(bodyOf(url)).toContain(`- Skill Relay: 0.1.0
- Editor: Visual Studio Code 1.151.1
- Claude Code: 2.1.358
- System: Windows_NT 10.0.26300 (x64)
- Remote: no
- Display language: fr
- Settings: allowLoops = true, remoteControl = false
`);
});

test("it asks for what only the user knows, and warns that the issue is public", () => {
  const body = bodyOf(issueUrl("https://github.com/someone/skill-relay", environment));
  expect(body.match(/^### .+$/gm)).toEqual([
    "### What happened?",
    "### What did you expect?",
    "### How can it be reproduced?",
    "### Error messages, if any",
    "### Environment",
  ]);
  expect(body).toMatch(/^<!-- This issue will be public/);
});

test("it asks for the Agent's version when that isn't known, and names the kind of remote", () => {
  const body = bodyOf(
    issueUrl("https://github.com/someone/skill-relay", { ...environment, agent: { name: "Claude Code" }, remote: "ssh-remote" }),
  );
  expect(body).toContain("- Claude Code: (not found, please add it)\n");
  expect(body).toContain("- Remote: ssh-remote\n");
});
