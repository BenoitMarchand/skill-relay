# Skill Relay

> **Not an official product.** Skill Relay ships with default workflows based on the open-source [mattpocock-skills](https://github.com/mattpocock/skills). It is not affiliated with or endorsed by Matt Pocock. His skills are only the default Skill Pack; you can add your own.

Workflows for your AI agent's skills, inside VS Code.

Skill Relay shows the Workflow you're following as a graph (clarify the idea → write the spec → split into tickets → write the code…), recommends the right Workflow for what you want to do, tracks which Step you're on, and turns your Agent's question rounds into cards you can answer from the GUI.

- Works with **Claude Code** first; other Agents are planned.
- **Bring your own Workflows**: add [your own Skill Packs](docs/skill-packs.md), for one repo or for all of them.
- **Where was I?** Type `/skill-relay` in the Agent to list your progress there, for example from your phone. `/skill-relay list` shows your unfinished Workflow Runs, `/skill-relay 2` switches to number 2, `/skill-relay done` and `/skill-relay skip` finish or skip the current Step while VS Code is open, `/skill-relay start` starts its Skill, and `/skill-relay help` lists the commands.
- **Never calls an LLM itself**: all reasoning runs in your own Agent, so it works with subscription plans as well as per-token API keys.
- **No telemetry. None.**

## Status

Early design. See the spec and tickets in [Issues](https://github.com/BenoitMarchand/skill-relay/issues), the domain language in [`GLOSSARY.md`](GLOSSARY.md), and decisions in [`docs/adr/`](docs/adr/).

## License

[MIT](LICENSE). Made by Orlika Labs.
