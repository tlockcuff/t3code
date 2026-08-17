# Grok

This guide is for people using Grok Build through T3 Code. For first-time setup, see
[Install T3 Code](./install.md). For permission modes, see [Permission Modes](./permission-modes.md).

T3 Code drives the Grok Build CLI you already installed. Install it, then log in on the machine
running the T3 Code server:

```bash
grok login
```

In Settings, the Grok provider can stay like this:

```text
Display name: Grok
Binary path: grok
```

An empty or default binary path means T3 Code looks for `grok` on `PATH`.

## What You Get

Grok threads use the same Grok Build agent as the Grok CLI. You can:

- switch models in the current thread
- set effort and Fast Mode
- enter **Plan** from the composer, then switch back to normal build mode
- approve or auto-run tools according to the thread permission mode
- see context window usage as the session reports it
- pick Grok slash commands from `/` when the agent advertises them

Skills, MCP servers, and project rules you already configured for Grok Build still apply. Those
live in the Grok CLI, not in T3 Code settings.

## I Only Use One Grok Account

Use the default Grok provider. Log in with `grok login` and leave the binary path empty unless
`grok` is not on `PATH`.

## Switching Models

You can change the Grok model on an existing thread. Effort and Fast Mode follow the model
the Grok CLI advertises.
