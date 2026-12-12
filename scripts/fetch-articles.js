#!/usr/bin/env node
// Saves the useful parts of each top album's English Wikipedia article
// (opening section, plus sections about the music, recording, reception and
// legacy) to sources/wikipedia/YYYY.json, so the short card descriptions can
// be written from them without fetching Wikipedia again.
//
//   node scripts/fetch-articles.js
//
// Environment (optional):
//   TOP     top N albums of each year's main list (default 10)
//   YEARS   e.g. "1960-1969" or "1965,1975"; default every year
//
// Albums already saved are skipped. The text is Wikipedia's, under CC BY-SA.

const fs = require("fs");
const path = require("path");

const TOP = Number(process.env.TOP) || 10;
const MAX_CHARS = 6000; // per album; enough for sound and influence, keeps files small
const UA = "listenography-articles/0.1 (personal music site; GitHub Actions)";
const KEEP = /background|music|style|composition|sound|recording|production|lyric|theme|reception|critical|legacy|influence|impact|accolade|release|artwork/i;
const SKIP = /track listing|personnel|charts|certifications|release history|references|notes|sources|external links|further reading|see also|footnotes|citations|bibliography/i;

const root = path.join(__dirname, "..");
const chartsDir = path.join(root, "data", "charts", "years");
const outDir = path.join(root, "sources", "wikipedia");
const sleep = ms => new Promise(r => setTimeout(r, ms));
const readJson = (file, fallback) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : fallback);

function yearFilter() {
  const spec = process.env.YEARS;
  if (!spec) return () => true;
  const m = spec.match(/^(\d{4})-(\d{4})$/);
  if (m) return y => y >= Number(m[1]) && y <= Number(m[2]);
  const set = new Set(spec.split(",").map(s => Number(s.trim())));
  return y => set.has(y);
}

async function fetchText(url) {
  const title = decodeURIComponent(url.split("/wiki/")[1] || "");
  if (!title) return null;
  const api = "https://en.wikipedia.org/w/api.php?" + new URLSearchParams({
    action: "query", prop: "extracts", explaintext: "1", redirects: "1", format: "json", formatversion: "2", titles: title,
  });
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(api, { headers: { "User-Agent": UA } }).catch(() => null);
    if (res && res.ok) return (await res.json()).query?.pages?.[0]?.extract || null;
    await sleep(3000 * (attempt + 1));
  }
  return null;
}

// Opening section plus the sections worth reading, cut to MAX_CHARS.
function relevantParts(text) {
  // Split on top-level "== Heading ==" only, so subsections stay with their section.
  const parts = text.split(/\n(?=== [^=\n]+ ==\n)/);
  const lead = parts.shift().trim();
  const kept = [lead];
  for (const part of parts) {
    const heading = (part.match(/^== ([^=\n]+) ==/) || [])[1] || "";
    if (SKIP.test(heading) || !KEEP.test(heading)) continue;
    kept.push(part.replace(/^(==+) ([^=\n]+) \1/gm, "[$2]").replace(/\n{2,}/g, "\n").trim());
  }
  let out = kept.join("\n\n");
  if (out.length > MAX_CHARS) out = out.slice(0, MAX_CHARS).replace(/\s+\S*$/, "") + " …";
  return out;
}

async function main() {
  const wanted = yearFilter();
  fs.mkdirSync(outDir, { recursive: true });
  let saved = 0, missing = 0;
  for (const file of fs.readdirSync(chartsDir).sort()) {
    const chart = readJson(path.join(chartsDir, file));
    if (!wanted(chart.year)) continue;
    const outFile = path.join(outDir, `${chart.year}.json`);
    const data = readJson(outFile, {});
    for (const [i, id] of chart.lists.all.slice(0, TOP).entries()) {
      const a = chart.albums[id];
      if (data[id]) continue;
      if (!a.wikipedia) { missing++; continue; }
      const text = await fetchText(a.wikipedia);
      if (!text) { missing++; continue; }
      data[id] = { rank: i + 1, title: a.title, artist: a.artist, date: a.date, source: a.wikipedia, text: relevantParts(text) };
      saved++;
      await sleep(200);
    }
    fs.writeFileSync(outFile, JSON.stringify(data, null, 1) + "\n");
  }
  console.log(`Saved ${saved} articles${missing ? `; ${missing} albums have no English Wikipedia article we could read` : ""}.`);
}

main().catch(err => { console.error(err.stack || err.message); process.exit(1); });
