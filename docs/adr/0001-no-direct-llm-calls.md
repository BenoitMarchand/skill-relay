# 0001 — The extension never calls an LLM directly

- Status: Accepted
- Date: 2026-11-30

## Context

The extension needs intelligence in a few places, most visibly the **Workflow Recommendation** (picking the best Workflow for a user's request). The obvious way is for the extension to call an LLM API itself.

Users run very different **Agents** (Claude Code first, others later) on very different billing: per-token API keys, or fixed monthly subscriptions. An extension that calls an API itself forces every user onto per-token billing, makes them hand over an API key, and ties the product to one provider.

## Decision

The extension never calls an LLM. All reasoning runs inside the user's own Agent, reached through an **Agent Adapter**. The Workflow Recommendation is a Skill (or an instruction file, for Agents without Skills) that the Adapter installs in the Agent. The extension only shows what the Agent produces and passes the user's choices back.

## Consequences

- Works unchanged with subscription plans and per-token plans; no API keys to store or secure.
- Adding a new Agent means writing an Adapter, not adding a new LLM integration.
- The extension can only be as responsive as the Agent session: there is no recommendation without an Agent running.
- Getting structured output (a recommendation, a Question Round) means parsing what the Agent writes, which is less reliable than a typed API response.
