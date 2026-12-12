#!/usr/bin/env node
// Writes the short "about this album" texts shown when a chart card is
// flipped. For each charted album that has an English Wikipedia article, the
// article text is sent to Claude, which writes 2–3 sentences on the album's
// sound and influence using only that article.
//
//   ANTHROPIC_API_KEY=… node scripts/describe-albums.js
//
// Environment (all optional):
//   MODEL     Claude model id (default claude-opus-5-5)
//   TOP       describe the top N albums of each year's main list (default 10)
//   SCOPE     "main" = only the main (all-genre) list (default),
//             "all"  = also the top N of every genre list
//   YEARS     e.g. "1960-1969" or "1965,1975"; default every year
//   LIMIT     describe at most this many albums in this run
//
// Requests go through the Message Batches API (half price, no rate-limit
// juggling). Albums that already have a description are skipped, so the
// script can be rerun to fill gaps. If the job stops before the batch is
// finished, the batch ids are kept in data/descriptions/pending-batch.json and
// the next run collects their results first.

const fs = require("fs");
const path = require("path");
const Anthropic = require("@anthropic-ai/sdk").default;

const MODEL = process.env.MODEL || "claude-opus-5-5";
const SCOPE = process.env.SCOPE || "main";
const TOP = Number(process.env.TOP) || 10;
const LIMIT = Number(process.env.LIMIT) || Infinity;
const MAX_WAIT_MS = (Number(process.env.MAX_WAIT_MINUTES) || 300) * 60000;
const UA = "listenography-descriptions/0.1 (personal music site; GitHub Actions)";

const root = path.join(__dirname, "..");
const chartsDir = path.join(root, "data", "charts", "years");
const outDir = path.join(root, "data", "descriptions");
const pendingPath = path.join(outDir, "pending-batch.json");
const BATCH_SIZE = 1000;
const writePending = list => (list.length ? fs.writeFileSync(pendingPath, JSON.stringify(list)) : fs.rmSync(pendingPath, { force: true }));
const sleep = ms => new Promise(r => setTimeout(r, ms));

const SYSTEM = `You write short notes for a personal website that traces how popular music developed over time.
You are given the English Wikipedia article about one album. Using only facts stated in that article, write 2 or 3 sentences (at most 75 words) about the album's sound and its influence or significance: what it sounds like, what was new about it, and what it led to or how it was received.
Rules:
- Use only the article. Do not add facts, dates, sales figures or quotes from your own knowledge.
- If the article says little about sound or influence, describe what it does say (style, how it was made, reception) and keep it short.
- Plain prose only: no heading, no bullet points, no markdown, no preamble. Do not start with the album's title followed by "is".`;

function yearFilter() {
  const spec = process.env.YEARS;
  if (!spec) return () => true;
  const m = spec.match(/^(\d{4})-(\d{4})$/);
  if (m) return y => y >= Number(m[1]) && y <= Number(m[2]);
  const set = new Set(spec.split(",").map(s => Number(s.trim())));
  return y => set.has(y);
}

const readJson = (file, fallback) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : fallback);
const descFile = year => path.join(outDir, `${year}.json`);

// Every charted album that has an English Wikipedia article and no description yet.
function albumsToDescribe() {
  const wanted = yearFilter();
  const todo = [];
  const seen = new Set();
  for (const file of fs.readdirSync(chartsDir).sort()) {
    const chart = readJson(path.join(chartsDir, file));
    if (!wanted(chart.year)) continue;
    const done = readJson(descFile(chart.year), {});
    const lists = SCOPE === "all" ? Object.values(chart.lists) : [chart.lists.all];
    const ids = lists.flatMap(list => list.slice(0, TOP));
    for (const id of ids) {
      const a = chart.albums[id];
      if (!a || !a.wikipedia || done[id] || seen.has(id)) continue;
      seen.add(id);
      todo.push({ ...a, year: chart.year });
    }
  }
  return todo;
}

async function articleText(url) {
  const title = decodeURIComponent(url.split("/wiki/")[1] || "");
  if (!title) return null;
  const api = "https://en.wikipedia.org/w/api.php?" + new URLSearchParams({
    action: "query", prop: "extracts", explaintext: "1", redirects: "1", format: "json", formatversion: "2", titles: title,
  });
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(api, { headers: { "User-Agent": UA } }).catch(() => null);
    if (res && res.ok) {
      const page = (await res.json()).query?.pages?.[0];
      let text = page?.extract || "";
      // Drop reference-style sections at the end; they are lists, not prose.
      text = text.replace(/\n==+ ?(References|Notes|Sources|Further reading|External links|Footnotes|Citations|Bibliography)[\s\S]*$/i, "");
      return text.trim() || null;
    }
    await sleep(3000 * (attempt + 1));
  }
  return null;
}

function saveResults(results) {
  const byYear = new Map();
  for (const r of results) {
    if (!byYear.has(r.year)) byYear.set(r.year, []);
    byYear.get(r.year).push(r);
  }
  fs.mkdirSync(outDir, { recursive: true });
  for (const [year, list] of byYear) {
    const data = readJson(descFile(year), {});
    for (const r of list) data[r.id] = { text: r.text, source: r.source, model: r.model, createdAt: new Date().toISOString() };
    const sorted = Object.fromEntries(Object.keys(data).sort().map(k => [k, data[k]]));
    fs.writeFileSync(descFile(year), JSON.stringify(sorted, null, 1) + "\n");
  }
}

// Waits for a batch to finish, then saves its results. Returns false if it
// ran out of time (the batch keeps running; the next run picks it up).
async function collect(client, pending) {
  const started = Date.now();
  let batch;
  while (true) {
    batch = await client.messages.batches.retrieve(pending.batchId);
    if (batch.processing_status === "ended") break;
    if (Date.now() - started > MAX_WAIT_MS) {
      console.log(`Batch ${pending.batchId} is still running; the next run will collect it.`);
      return false;
    }
    console.log(`Batch ${pending.batchId}: ${batch.request_counts.processing} still processing…`);
    await sleep(60000);
  }
  const results = [];
  let failed = 0;
  for await (const item of await client.messages.batches.results(pending.batchId)) {
    const meta = pending.albums[item.custom_id];
    if (!meta) continue;
    const r = item.result;
    if (r.type !== "succeeded" || r.message.stop_reason === "refusal") { failed++; continue; }
    const text = r.message.content.filter(b => b.type === "text").map(b => b.text).join(" ").replace(/\s+/g, " ").trim();
    if (!text) { failed++; continue; }
    results.push({ id: meta.id, year: meta.year, source: meta.source, model: r.message.model, text });
  }
  saveResults(results);
  console.log(`Saved ${results.length} descriptions${failed ? `; ${failed} failed and will be retried next run` : ""}.`);
  return true;
}

async function main() {
  const client = new Anthropic();
  fs.mkdirSync(outDir, { recursive: true });

  // Batches left over from an earlier run that stopped before they finished.
  let pending = readJson(pendingPath, []);
  while (pending.length) {
    console.log(`Collecting earlier batch ${pending[0].batchId}…`);
    if (!(await collect(client, pending[0]))) return;
    pending = pending.slice(1);
    writePending(pending);
  }

  const todo = albumsToDescribe().slice(0, LIMIT);
  console.log(`${todo.length} albums need a description (top ${TOP}, scope: ${SCOPE}, model: ${MODEL}).`);
  if (!todo.length) return;

  const requests = [];
  const albums = {};
  let noText = 0;
  for (const [i, a] of todo.entries()) {
    const text = await articleText(a.wikipedia);
    if (!text) { noText++; continue; }
    const customId = `a${i}`;
    albums[customId] = { id: a.id, year: a.year, source: a.wikipedia };
    requests.push({
      custom_id: customId,
      params: {
        model: MODEL,
        max_tokens: 4000,
        output_config: { effort: "low" },
        system: SYSTEM,
        messages: [{
          role: "user",
          content: `Album: ${a.title}\nArtist: ${a.artist}\nReleased: ${a.date || a.year}\n\n<article>\n${text}\n</article>`,
        }],
      },
    });
    if ((i + 1) % 200 === 0) console.log(`…fetched ${i + 1} of ${todo.length} Wikipedia articles`);
    await sleep(100);
  }
  console.log(`${requests.length} articles fetched${noText ? `, ${noText} could not be read` : ""}.`);
  if (!requests.length) return;

  // Several smaller batches keep each request body well under the size limit.
  const records = [];
  for (let i = 0; i < requests.length; i += BATCH_SIZE) {
    const chunk = requests.slice(i, i + BATCH_SIZE);
    const batch = await client.messages.batches.create({ requests: chunk });
    records.push({ batchId: batch.id, createdAt: new Date().toISOString(),
      albums: Object.fromEntries(chunk.map(r => [r.custom_id, albums[r.custom_id]])) });
    writePending(records);
    console.log(`Created batch ${batch.id} with ${chunk.length} requests.`);
  }
  while (records.length) {
    if (!(await collect(client, records[0]))) return;
    records.shift();
    writePending(records);
  }
}

main().catch(err => { console.error(err.stack || err.message); process.exit(1); });
