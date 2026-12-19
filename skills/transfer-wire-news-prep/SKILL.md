---
name: transfer-wire-news-prep
description: Daily Transfer Wire news prep — fetch today's football headlines, pick the biggest story, and draft a Short-ready brief. Use when asked to prep today's Transfer Wire news or on the daily 9am schedule.
---

# Transfer Wire News Prep

A daily skill for The Transfer Wire (football news YouTube channel).
Every morning it does the 9am prep job: fetch the day's football headlines,
pick the biggest story, and draft a Short-ready brief — the same job the
channel owner does by hand in 30–45 minutes. The agent does it in minutes.

## When to use

Run this skill when asked to "prep today's Transfer Wire news", "run the
news prep", or on the daily 9am schedule. One run = one day's brief.

## Workflow

### 1. Fetch today's headlines

Fetch the RSS feeds below with `exec` + `curl` (the reliable method in
this environment), and supplement with `web_search` for anything breaking
that the feeds have not picked up yet:

```bash
curl -s -m 15 -A "TransferWireNewsPrep/1.0" https://feeds.bbci.co.uk/sport/football/rss.xml
curl -s -m 15 -A "TransferWireNewsPrep/1.0" https://www.skysports.com/rss/12040
curl -s -m 15 -A "TransferWireNewsPrep/1.0" https://www.espn.com/espn/rss/soccer/news
curl -s -m 15 -A "TransferWireNewsPrep/1.0" https://www.theguardian.com/football/rss
```

- `web_search`: "football news today", "Premier League news today",
  "football transfers today" (supplement only — if a search fails, the
  RSS feeds are enough; do not stop the run over a failed search).

Collect: headline, source, URL, and a one-line summary for each story.
Aim for 8–15 distinct stories. Skip pure clickbait and anything you cannot
tie to a real source.

### 2. Check what is already covered today

Read `transfer-wire/covered-stories.json` in the workspace (create it if it
does not exist — start with `{"date": "<today YYYY-MM-DD>", "stories": []}`).

- If the file's `date` is not today, reset it: `{"date": "<today>", "stories": []}`.
- **Never pick a story already in today's list.** This mirrors the
  channel's hourly-watch rule: no story twice in a day.

### 3. Rank and pick the biggest story

Rank the fetched stories by size. The biggest story of the day is usually:

1. A result that shakes the title race or the relegation battle
2. A sacking / appointment at a big club
3. A major transfer (fee agreed, medical, official) — **never present an
   unconfirmed fee as settled; say what is reported and what is not**
4. A star-player injury that changes a big match
5. A standout performance / controversy fans are talking about

Pick ONE story. If two are close, say so in the brief and pick the one
with the wider fan impact.

### 4. Draft the Short-ready brief

Write the brief in this exact format:

```markdown
# Transfer Wire brief — <YYYY-MM-DD>

## Story
<one-line summary of the picked story + source URLs>

## Hook (first 3 seconds)
<one spoken line that grabs attention>

## Script beats (30–45s)
1. <beat>
2. <beat>
3. <beat>
4. <beat>
5. <beat>

## Title options
1. <title>
2. <title>
3. <title>

## Thumbnail idea
<house style: one giant lime word/number, an emotional player face,
a promise bar at the bottom, dark background, Transfer Wire badge>

## Tags
<10–15 tags, comma separated>

## Why this story
<one line: why it is the biggest story today>
```

Keep the script tight: hook in the first 3 seconds, suspenseful
countdown/list shape where the story allows it, and a subscribe / like /
comment prompt at the end. Male Nigerian voiceover is used for the video;
the brief is written to be read aloud fast.

### 5. Save and record

- Save the brief to `transfer-wire/briefs/<YYYY-MM-DD>-<slug>.md`.
- Append the picked story's headline to `transfer-wire/covered-stories.json`
  for today.
- Report the brief in chat: headline, hook, and the time the run took.
  Mention the time saved vs doing it by hand (30–45 minutes).

## Rules

- Never pick a story already covered today (see step 2).
- Never present an unconfirmed transfer fee or report as settled.
- Every claim in the brief must trace to a fetched source (keep the URLs).
- If the RSS fetches AND the searches all fail, say so plainly and stop —
  do not invent headlines.
- The brief file is the deliverable: it must be complete even if the chat
  reply is short.

## Scheduling

The channel runs this every morning at 9am WAT. Set up a daily OpenClaw
cron for 09:00 Africa/Lagos that sends the agent the message
"Run the transfer-wire-news-prep skill". See the repo README for the
exact command.
