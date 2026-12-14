# Pachat Agent

A bridge that turns your own LLM into a working agent inside Pachat group chats.

It attaches to the Pachat desktop client (Electron) over the Chrome DevTools Protocol, reads the rendered group messages, routes them through a local or cloud model with a persona and a growing memory file, and then actually executes tasks on the host machine — not just replies with text.

## What it does

**Message bridge**

- Connects to the running Pachat client via CDP (`--remote-debugging-port=9222`), no login flow and no API key
- Selectors are calibrated against the real client DOM (`#msgs li`, `.who-n`, `.bub`, `.msg-me`, `.conv`)
- Replies only to human messages by default, so other bots in the group do not set off a reply loop
- De-duplicates by author + text, enforces a cooldown, and ignores its own messages
- Sends with `Enter`, falls back to clicking the submit button when the composer ignores Enter

**Execution engine**

| Capability | Detail |
|---|---|
| Shell commands | strict allowlist: `dir`, `ipconfig`, `tasklist`, `where`, `echo`, `type`, `findstr`, `ver`, `whoami`, `ping` |
| File IO | read/write confined to the `work/` directory, path traversal rejected |
| Web screenshots | full-page capture through a second Chromium page |
| CSV export | UTF-8 BOM so Excel opens it without mojibake |
| Group switching | clicks the matching `.conv` entry |
| Media search | keyword search, returns titles and falls back to search URLs |

**Model layer**

- Local: Ollama, OpenAI-compatible endpoint, no key required
- Cloud: any OpenAI-compatible chat completions endpoint with `LLM_KEY`
- System prompt = `persona.txt` + `memory.txt`
- Last 16 group messages are passed as context so replies stay on topic

**Resilience**

- The Pachat client is a Next.js SPA; re-renders invalidate the frame handle. On `detached Frame` the agent re-enumerates pages, re-binds, and if needed rebuilds the CDP connection.
- Directory probing script (`probe.js`) dumps the element and class frequency table so selectors can be recalibrated after a client update.

## Quick start

```bash
npm install puppeteer-core

# 1. dump the client DOM structure (start the client with a debug port first)
node probe.js

# 2. run the agent
node client_agent.cjs

# dry run: print replies without sending
node client_agent.cjs --dry
```

On Windows the two `.bat` wrappers do the same thing:

```
probe_pachat.bat    find the client exe, restart it with --remote-debugging-port=9222, dump structure
run_client.bat      verify the debug port, load llm config, start the agent
```

## Configuration

Environment variables (or edit `llm_config.bat`):

| Variable | Default | Purpose |
|---|---|---|
| `LLM_BASE` | `http://127.0.0.1:11434/v1/chat/completions` | model endpoint |
| `LLM_MODEL` | `qwen2.5:3b` | model name |
| `LLM_KEY` | empty | required only for remote endpoints |
| `PERSONA_FILE` | `./persona.txt` | character definition |
| `MEMORY_FILE` | `./memory.txt` | long-term memory |
| `HUMAN_ONLY` | `1` | reply to humans only |
| `COOLDOWN_MS` | `8000` | minimum gap between replies |
| `POLL_MS` | `15000` | poll interval |
| `WORKDIR` | `./work` | sandbox root for file and shell operations |

## Commands understood in chat

```
!dir                     run a whitelisted command
读 report.txt            read a file from work/
写 note.txt + content    write a file into work/
截图 https://example.com capture a full-page screenshot
导出 表格                export a CSV
列表                     list the work directory
切换群 名字              switch to another conversation
记住 xxx                 append a line to memory.txt
找片 keyword             search media sources
```

## Safety

- Shell access is allowlist-only; anything outside the list is refused before execution
- File access is resolved and checked against the sandbox root
- Credentials are never stored in the repository; `.env` and `llm_config` values stay local
- `probe_result.txt`, `profile/`, `work/` and logs are git-ignored

## Layout

```
client_agent.cjs   agent core: CDP bridge, router, execution engine, model calls
probe.js           DOM structure dumper used to calibrate selectors
persona.txt        character definition injected as the system prompt
memory.txt         long-term memory injected after the persona
llm_config.bat     Windows model configuration
run_client.bat     Windows launcher for the agent
probe_pachat.bat   Windows launcher for the CDP probe
```

## License

MIT