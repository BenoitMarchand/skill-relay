// Run by `npm run install-local`: builds the current code and installs it in VS Code, under a version number of its own.
import { execSync } from "node:child_process";
import console from "node:console";
import { readFileSync } from "node:fs";
import process from "node:process";

const file = "skill-relay-local.vsix";
const { publisher, name, version } = JSON.parse(readFileSync("package.json", "utf8"));
const id = `${publisher}.${name}`;
const run = (command) => execSync(command, { stdio: "inherit" });
const findInstalled = () => {
  const extensions = execSync("code --list-extensions --show-versions", { encoding: "utf8" }).split(/\r?\n/);
  return extensions.find((line) => line.toLowerCase().startsWith(`${id.toLowerCase()}@`))?.split("@")[1];
};

// One more than the newer of the last release and what is installed. VS Code allows no fourth number.
const [newest] = [version, findInstalled() ?? version].sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
const [major, minor, patch] = newest.split(".").map(Number);
const next = `${major}.${minor}.${patch + 1}`;

// package.json keeps the last release's version.
run(`npx vsce package ${next} --no-update-package-json --no-git-tag-version --no-dependencies --out ${file}`);
run(`code --install-extension ${file} --force`);
if (findInstalled() !== next) {
  console.error(`VS Code does not list ${id} ${next} after installing it.`);
  process.exit(1);
}
const commit = execSync("git describe --always --dirty", { encoding: "utf8" }).trim();
console.log(`Installed ${id} ${next}, built from ${commit}.`);
