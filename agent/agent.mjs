// Transfer Wire News Prep — Node agent (Sentry-traced version)
//
// Same workflow as the OpenClaw skill `transfer-wire-news-prep`:
// fetch the day's football headlines -> rank -> pick the biggest story ->
// draft a Short-ready brief -> save it -> remember the story so it is never
// picked twice in one day.
//
// Instrumented with @sentry/node Agent Tracing: every agent run, model call
// and tool call becomes a span (gen_ai.invoke_agent / gen_ai.chat /
// gen_ai.tool) with token usage attached.
//
// Usage:
//   node agent.mjs [--mode v1|v2] [--date YYYY-MM-DD]
//   --mode v1 (default): straightforward implementation — feeds fetched
//     sequentially, full raw feed text sent to the model.
//   --mode v2 (fixed): feeds fetched in parallel, headlines trimmed to
//     title + link + first 120 chars before the model call.
//
// The Gemini API key is read at runtime from the MoneyPrinterTurbo config
// (~/workspace/tools/moneyprinter/config.toml, `gemini_api_key`) — it is
// never stored in this repo and never printed.
//
// Sentry: set SENTRY_DSN to send traces to a real Sentry project. Without
// a DSN the SDK runs in local-capture mode: envelopes are written to
// ./traces/<run-id>/ so the trace data can be inspected and measured
// without an account. No trace data leaves this machine in local mode.

import * as Sentry from '@sentry/node';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

// ---------------------------------------------------------------- config
const MODEL = 'gemini-3.5-flash-lite';
const GEMINI_URL = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`;
const STATE_PATH = join(process.env.HOME, '.openclaw/workspace/transfer-wire/covered-stories.json');
const BRIEFS_DIR = join(process.env.HOME, '.openclaw/workspace/transfer-wire/briefs');
const TRACES_DIR = join(__dirname, 'traces');

// Published Gemini Flash-Lite list rates, used only to estimate cost.
// Token counts are the hard numbers; cost is an estimate at these rates.
const COST_PER_1M_INPUT = 0.10;
const COST_PER_1M_OUTPUT = 0.40;

const FEEDS = [
  { name: 'bbc', url: 'https://feeds.bbci.co.uk/sport/football/rss.xml' },
  { name: 'skysports', url: 'https://www.skysports.com/rss/12040' },
  { name: 'espn', url: 'https://www.espn.com/espn/rss/soccer/news' },
  { name: 'guardian', url: 'https://www.theguardian.com/football/rss' },
];

const args = process.argv.slice(2);
const mode = (args.find((a) => a.startsWith('--mode=')) || '--mode=v1').split('=')[1];
const dateArg = (args.find((a) => a.startsWith('--date=')) || '').split('=')[1];
const today = dateArg || new Date().toISOString().slice(0, 10);
const runId = `${today}-${mode}-${Date.now().toString(36)}`;

// ---------------------------------------------------------------- sentry
function fileTransport() {
  const dir = join(TRACES_DIR, runId);
  mkdirSync(dir, { recursive: true });
  let n = 0;
  return () => ({
    send: async (envelope) => {
      n += 1;
      const text = JSON.stringify(envelope, (_k, v) =>
        v instanceof Uint8Array ? new TextDecoder().decode(v) : v, 2);
      writeFileSync(join(dir, `envelope-${String(n).padStart(2, '0')}.json`), text);
    },
    flush: async () => true,
  });
}

const dsn = process.env.SENTRY_DSN;
Sentry.init({
  // Dummy DSN in local-capture mode: the SDK still builds spans and hands
  // envelopes to our file transport; nothing is sent anywhere.
  dsn: dsn || 'https://public@localhost/1',
  tracesSampleRate: 1.0,
  ...(dsn ? {} : { transport: fileTransport() }),
});

// ---------------------------------------------------------------- helpers
function readGeminiKey() {
  const cfg = readFileSync(join(process.env.HOME, 'workspace/tools/moneyprinter/config.toml'), 'utf8');
  const m = cfg.match(/^gemini_api_key\s*=\s*"([^"]+)"/m);
  if (!m) throw new Error('gemini_api_key not found in moneyprinter config');
  return m[1];
}

function stripCdata(s) {
  return s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim();
}

function parseRss(xml) {
  const items = [];
  for (const block of xml.match(/<item>[\s\S]*?<\/item>/g) || []) {
    const get = (tag) => {
      const m = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`));
      return m ? stripCdata(m[1]) : '';
    };
    const title = get('title');
    if (!title) continue;
    items.push({ title, link: get('link'), pubDate: get('pubDate'), description: get('description') });
  }
  return items;
}

async function gemini(prompt, label) {
  const key = readGeminiKey();
  const started = performance.now();
  const res = await fetch(`${GEMINI_URL}?key=${encodeURIComponent(key)}`, {
    method: 'POST',
    // FIX (found in traces, see below): the egress proxy closes the
    // keep-alive socket after the first response, so a second call that
    // reuses the socket fails instantly with UND_ERR_SOCKET. Forcing a
    // fresh connection per call fixes it. Verified: call 2 failed in
    // 28ms without this header, succeeded with it.
    headers: { 'Content-Type': 'application/json', Connection: 'close' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.7, maxOutputTokens: 2048 },
    }),
  });
  if (!res.ok) throw new Error(`Gemini ${label} failed: ${res.status} ${await res.text().then((t) => t.slice(0, 200))}`);
  const data = await res.json();
  const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
  const usage = data.usageMetadata || {};
  return {
    text,
    inputTokens: usage.promptTokenCount || 0,
    outputTokens: usage.candidatesTokenCount || 0,
    latencyMs: Math.round(performance.now() - started),
  };
}

function loadState() {
  if (!existsSync(STATE_PATH)) return { date: today, stories: [] };
  const s = JSON.parse(readFileSync(STATE_PATH, 'utf8'));
  return s.date === today ? s : { date: today, stories: [] };
}

function saveState(state) {
  mkdirSync(dirname(STATE_PATH), { recursive: true });
  writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
}

function slug(s) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '');
}

// ---------------------------------------------------------------- the run
const summary = { runId, mode, date: today, steps: {}, inputTokens: 0, outputTokens: 0 };

async function fetchFeed(feed) {
  const started = performance.now();
  try {
    const res = await fetch(feed.url, {
      headers: { 'User-Agent': 'TransferWireNewsPrep/1.0', Connection: 'close' },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const xml = await res.text();
    const items = parseRss(xml);
    return { ...feed, ok: true, items, bytes: xml.length, latencyMs: Math.round(performance.now() - started) };
  } catch (err) {
    return { ...feed, ok: false, items: [], bytes: 0, latencyMs: Math.round(performance.now() - started), error: String(err) };
  }
}

async function main() {
  const runStarted = performance.now();
  await Sentry.startSpan(
    { name: 'news-prep.run', op: 'gen_ai.invoke_agent', attributes: { 'gen_ai.agent.name': 'transfer-wire-news-prep', 'gen_ai.agent.mode': mode } },
    async () => {
      // --- step 1: fetch headlines (tool calls)
      const fetchStarted = performance.now();
      let feeds;
      if (mode === 'v2') {
        // FIXED: fetch all feeds in parallel.
        feeds = await Promise.all(FEEDS.map((f) =>
          Sentry.startSpan({ name: `fetch_rss:${f.name}`, op: 'gen_ai.tool', attributes: { 'gen_ai.tool.name': 'fetch_rss', 'http.url': f.url } }, () => fetchFeed(f))));
      } else {
        // v1: fetch feeds one after another.
        feeds = [];
        for (const f of FEEDS) {
          feeds.push(await Sentry.startSpan({ name: `fetch_rss:${f.name}`, op: 'gen_ai.tool', attributes: { 'gen_ai.tool.name': 'fetch_rss', 'http.url': f.url } }, () => fetchFeed(f)));
        }
      }
      const allItems = feeds.flatMap((f) => f.items.map((i) => ({ ...i, source: f.name })));
      summary.steps.fetch = { latencyMs: Math.round(performance.now() - fetchStarted), feeds: feeds.map((f) => ({ name: f.name, ok: f.ok, items: f.items.length, bytes: f.bytes, latencyMs: f.latencyMs, error: f.error || null })) };
      console.log(`Fetched ${allItems.length} headlines from ${feeds.filter((f) => f.ok).length}/${feeds.length} feeds`);

      // --- step 2: de-duplicate against today's covered stories
      const state = loadState();
      const fresh = allItems.filter((i) => !state.stories.includes(i.title));
      console.log(`${fresh.length} fresh stories (${allItems.length - fresh.length} already covered today)`);

      // --- step 3: rank with Gemini (model call)
      const rankInput = mode === 'v2'
        // FIXED: send only title + link + first 120 chars of description.
        ? fresh.slice(0, 40).map((i, n) => `${n + 1}. [${i.source}] ${i.title} — ${i.link} — ${(i.description || '').slice(0, 120)}`).join('\n')
        // v1: send the FULL raw text of every item.
        : fresh.slice(0, 40).map((i, n) => `${n + 1}. [${i.source}] ${i.title}\n   link: ${i.link}\n   ${i.description || ''}`).join('\n\n');
      const rank = await Sentry.startSpan(
        { name: 'gemini.rank', op: 'gen_ai.chat', attributes: { 'gen_ai.system': 'google', 'gen_ai.request.model': MODEL } },
        async (span) => {
          const r = await gemini(
            `You cover football news for The Transfer Wire YouTube channel. Rank these ${fresh.length} headlines from biggest story to smallest. Biggest = title race / relegation shake-up, sacking or appointment at a big club, major confirmed transfer, star injury affecting a big match, or a huge talking point. Reply with ONLY a numbered list of the top 5, each as: rank. headline — one line why it is that big.\n\n${rankInput}`,
            'rank',
          );
          span.setAttribute('gen_ai.response.model', MODEL);
          span.setAttribute('gen_ai.usage.input_tokens', r.inputTokens);
          span.setAttribute('gen_ai.usage.output_tokens', r.outputTokens);
          return r;
        },
      );
      summary.steps.rank = { latencyMs: rank.latencyMs, inputTokens: rank.inputTokens, outputTokens: rank.outputTokens };
      summary.inputTokens += rank.inputTokens;
      summary.outputTokens += rank.outputTokens;
      console.log(`Rank call: ${rank.inputTokens} in / ${rank.outputTokens} out tokens, ${rank.latencyMs}ms`);

      // Pick the top story: first line of the ranked list, matched back to a headline.
      const topLine = rank.text.split('\n').find((l) => /^\s*1[.)]/.test(l)) || rank.text.split('\n')[0];
      const picked = fresh.find((i) => topLine.toLowerCase().includes(i.title.toLowerCase().slice(0, 40))) || fresh[0];
      if (!picked) throw new Error('No story to pick — no fresh headlines');
      console.log(`Picked: ${picked.title}`);

      // --- step 4: draft the brief with Gemini (model call)
      const draft = await Sentry.startSpan(
        { name: 'gemini.draft', op: 'gen_ai.chat', attributes: { 'gen_ai.system': 'google', 'gen_ai.request.model': MODEL } },
        async (span) => {
          const r = await gemini(
            `Write a Short-ready brief for The Transfer Wire (football news YouTube channel) about this story:\n\nHeadline: ${picked.title}\nSource: ${picked.source} — ${picked.link}\nSummary: ${(picked.description || '').slice(0, 500)}\n\nFormat exactly:\n# Transfer Wire brief — ${today}\n\n## Story\n<one-line summary + source URL>\n\n## Hook (first 3 seconds)\n<one spoken line that grabs attention>\n\n## Script beats (30–45s)\n1. <beat>\n2. <beat>\n3. <beat>\n4. <beat>\n5. <beat>\n\n## Title options\n1. <title>\n2. <title>\n3. <title>\n\n## Thumbnail idea\n<house style: one giant lime word/number, an emotional player face, a promise bar at the bottom, dark background, Transfer Wire badge>\n\n## Tags\n<10-15 tags, comma separated>\n\n## Why this story\n<one line: why it is the biggest story today>\n\nKeep it tight. Hook in the first 3 seconds. End beats with a subscribe/like/comment prompt. Never present an unconfirmed fee as settled.`,
            'draft',
          );
          span.setAttribute('gen_ai.response.model', MODEL);
          span.setAttribute('gen_ai.usage.input_tokens', r.inputTokens);
          span.setAttribute('gen_ai.usage.output_tokens', r.outputTokens);
          return r;
        },
      );
      summary.steps.draft = { latencyMs: draft.latencyMs, inputTokens: draft.inputTokens, outputTokens: draft.outputTokens };
      summary.inputTokens += draft.inputTokens;
      summary.outputTokens += draft.outputTokens;
      console.log(`Draft call: ${draft.inputTokens} in / ${draft.outputTokens} out tokens, ${draft.latencyMs}ms`);

      // --- step 5: save the brief + record the story (tool calls)
      await Sentry.startSpan({ name: 'save_brief', op: 'gen_ai.tool', attributes: { 'gen_ai.tool.name': 'save_brief' } }, async () => {
        mkdirSync(BRIEFS_DIR, { recursive: true });
        const path = join(BRIEFS_DIR, `${today}-${slug(picked.title)}.md`);
        writeFileSync(path, draft.text.trim() + '\n');
        summary.briefPath = path;
      });
      await Sentry.startSpan({ name: 'update_state', op: 'gen_ai.tool', attributes: { 'gen_ai.tool.name': 'update_state' } }, async () => {
        state.stories.push(picked.title);
        saveState(state);
      });
      summary.picked = picked.title;
      console.log(`Brief saved: ${summary.briefPath}`);
    },
  );

  await Sentry.flush(2000);
  summary.totalLatencyMs = Math.round(performance.now() - runStarted);
  summary.costUsd = +(((summary.inputTokens / 1e6) * COST_PER_1M_INPUT + (summary.outputTokens / 1e6) * COST_PER_1M_OUTPUT).toFixed(4));
  console.log('\n=== RUN SUMMARY ===');
  console.log(JSON.stringify(summary, null, 2));
}

main().catch(async (err) => {
  console.error('RUN FAILED:', err.message);
  await Sentry.flush(2000);
  process.exit(1);
});
