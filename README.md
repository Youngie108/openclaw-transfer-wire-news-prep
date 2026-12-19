# Transfer Wire News Prep

An OpenClaw skill + agent that does the daily 9am prep job for
[The Transfer Wire](https://www.youtube.com/@TheTransferWire), a football
news YouTube channel: fetch the day's football headlines, pick the biggest
story, and draft a Short-ready brief — the job the channel owner used to do
by hand in 30–45 minutes every morning. The agent does it in about a minute
of work (plus model latency).

Built for the [OpenClaw Challenge: Round 2](https://dev.to/challenges/openclaw-2026-12-16)
(track: 🎁 All I Want for Clawmas) and the
[Sentry Agent Tracing Challenge](https://dev.to/challenges/sentry-2026-12-02).
One agent, two entries: the OpenClaw skill runs the workflow, and the
Sentry-traced Node version of the same agent shows how it performs.

## What it does

1. Fetches the day's football headlines (web search + news sites / RSS).
2. Reads a state file of stories already covered today — and **never picks
   the same story twice in a day** (the channel's hourly-watch rule).
3. Ranks stories by size and picks the biggest one.
4. Drafts a Short-ready brief: hook (first 3 seconds), 30–45s script beats,
   title options, thumbnail idea (channel house style), tags.
5. Saves the brief to a dated file and reports it in chat.

## Layout

```
skills/transfer-wire-news-prep/SKILL.md   # the OpenClaw skill (the workflow)
agent/agent.mjs                            # the same agent as a Node script,
                                           # instrumented with Sentry tracing
agent/package.json                         # @sentry/node
```

## Use the skill (OpenClaw)

Prerequisites: [OpenClaw](https://openclaw.ai) installed, with a model
configured (this was built with Google Gemini `gemini-3.5-flash-lite`).

```bash
# copy the skill into your OpenClaw workspace
cp -r skills/transfer-wire-news-prep ~/.openclaw/workspace/skills/

# run it (non-interactive)
openclaw agent --local --agent <your-agent> -m "Run the transfer-wire-news-prep skill"
```

Or schedule it daily at 9am (Africa/Lagos) with an OpenClaw cron that sends
the agent the message `Run the transfer-wire-news-prep skill`.

Briefs land in `<workspace>/transfer-wire/briefs/YYYY-MM-DD-<slug>.md` and
covered stories are tracked in `<workspace>/transfer-wire/covered-stories.json`.

## Run the traced agent (Node + Sentry)

```bash
cd agent
npm install
# The Gemini API key is read at runtime from your MoneyPrinterTurbo config
# (~/workspace/tools/moneyprinter/config.toml) — never put a key in this repo.
node agent.mjs --mode v2
```

- `--mode v1`: the straightforward version (sequential feed fetches, full
  feed text sent to the model).
- `--mode v2`: the fixed version (parallel fetches, headlines trimmed before
  the model call).

Set `SENTRY_DSN` to send traces to a real Sentry project (free Developer
plan includes Agent Tracing). Without a DSN the agent runs in local-capture
mode and writes trace envelopes to `agent/traces/<run-id>/` — same spans,
nothing leaves the machine.

Measured on Dec 19, 2026 (5 runs, Gemini `gemini-3.5-flash-lite`):

| Run | Fetch | Rank input tokens | Total time | Result |
| --- | --- | --- | --- | --- |
| v1 | 3,206 ms (sequential) | 4,078 | 49.5 s | ok |
| v1 | — | 4,077 | — | **failed**: 2nd model call died with `UND_ERR_SOCKET` |
| v2 | 1,216 ms (parallel) | 3,526 | 57.6 s | ok |
| v2 | 1,399 ms (parallel) | 3,528 | 56.0 s | ok |

Cost per run: under $0.001. Model-call latency (21–35 s each through this
network) dominates the run; the fetch parallelisation cut the fetch step
by ~60% and the trimming cut rank input tokens by ~13%.

The real bug the traces caught: the second model call of a run failed
with `UND_ERR_SOCKET` — the egress proxy closes the keep-alive socket
after the first response, and the next request reuses the dead socket.
Fix: send `Connection: close` on every API call (verified: 2/2 failures
before, 3/3 successes after). Full write-up in the Sentry challenge post.

## Disclosures

- Model provider: Google Gemini (`gemini-3.5-flash-lite`). No paid service
  is required to run the skill beyond a Gemini API key (free tier works).
- No third-party code is vendored; the only dependency is `@sentry/node`.
- The skill and agent were built for these two contests during their entry
  periods (Dec 2026). Headlines come from public RSS feeds (BBC Sport,
  Sky Sports, ESPN, The Guardian) and web search.
- No private data, credentials, or keys are in this repo.

## License

MIT — see [LICENSE](LICENSE).
