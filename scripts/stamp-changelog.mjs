// Run by `npm version`: turns the changelog's "Unreleased" section into the new version's section.
import { readFileSync, writeFileSync } from "node:fs";
import process from "node:process";

const file = "CHANGELOG.md";
const heading = "## [Unreleased]";
const version = process.env.npm_package_version;
if (!version) throw new Error("Run this through `npm version`, not directly.");

const [before, after, ...extra] = readFileSync(file, "utf8").replaceAll("\r\n", "\n").split(`${heading}\n`);
if (after === undefined || extra.length > 0) throw new Error(`${file} must contain exactly one "${heading}" heading.`);
if (!/^- /m.test(after.split("\n## ")[0])) throw new Error(`Nothing to release: "${heading}" has no entries.`);

const date = new Date().toISOString().slice(0, 10);
writeFileSync(file, `${before}${heading}\n\n## [${version}] - ${date}\n${after}`);
