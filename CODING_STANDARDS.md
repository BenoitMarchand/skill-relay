# Coding standards

For reviews. What lint, types and tests already enforce is left out.

- **A silent `catch` handles one failure, which its code or comment names.** Any other failure is reported or rethrown.
- **A check proves its own setup.** It fails when the state it is meant to test was never reached, such as a session that was to be ended but still runs. In a table of tests, each row asserts its state before the call. A regression test has been seen red without its fix.
- **A check that scores is tested on what it must reject.** Its tests hold a wrong case for each verdict, a run where nothing started, and one that broke off halfway.
- **A changed domain rule changes its source.** When a diff changes what belongs to what, or when a Session, Workflow Run or Step begins or ends, it updates `GLOSSARY.md` and the ADR that states the rule.
- **A fake Agent's event has a real source.** A Core test that emits an `AgentEvent` for something the user or Claude Code does relies on an Adapter test with an entry of the form found in a real transcript.
- **A changed link is tested during a start.** When a diff changes which Session belongs to which Workflow Run, a test makes that change while `continueSession` is still under way, and another while `startNew` is.
- **Whose session it is gets tested past `/clear`.** When a diff changes how code decides which Workflow Run a Session or its terminal belongs to, tests cover a Session that was cleared without anyone being told, one in that chain that another Run has taken, and the Run's own being open elsewhere.
