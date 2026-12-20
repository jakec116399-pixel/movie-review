# Chart data format

Written by `scripts/build-charts.js` and `scripts/describe-albums.js`; read by `js/charts.js`.
All files live in `data/` and are plain JSON served by GitHub Pages.

## Chart size per year

| Years        | Albums per year |
|--------------|-----------------|
| up to 1969   | 40              |
| 1970–1979    | 60              |
| 1980–1989    | 80              |
| 1990 onward  | 100             |

The same size applies to each genre list (a genre list may be shorter if fewer albums qualify).
An album appears in every genre it belongs to.

## `data/charts/timeline.json`

```json
{
  "generatedAt": "2026-12-12T10:00:00Z",
  "dump": "20261209-001001",
  "method": "fusion",
  "topN": { "1950": 40, "1970": 60, "1980": 80, "1990": 100 },
  "genres": ["rock", "pop", "jazz", "..."],
  "years": { "1967": { "all": "<album id>", "rock": "<album id>", "...": "..." } },
  "albums": { "<album id>": { "...album object, see below..." } }
}
```

`years[Y][genre]` is the #1 album of that year overall (`all`) or in that genre.
`topN` maps the first year of each band to its chart size (look up the largest key <= year).

## `data/charts/years/YYYY.json`

```json
{
  "year": 1967,
  "topN": 40,
  "lists": { "all": ["<id>", "..."], "rock": ["<id>", "..."] },
  "albums": { "<id>": { "...album object..." } }
}
```

Each list is in **rank order** (index 0 = #1). The site shows them in release-date order with
the rank as a badge.

## Album object

```json
{
  "id": "MusicBrainz release-group id",
  "title": "Sgt. Pepper's Lonely Hearts Club Band",
  "artist": "The Beatles",
  "artistId": "MusicBrainz artist id or null",
  "date": "1967-05-26",
  "genres": ["psychedelic pop", "rock", "pop rock"],
  "broad": ["rock", "pop"],
  "score": 97.4,
  "wikipedia": "https://en.wikipedia.org/wiki/Sgt._Pepper%27s_Lonely_Hearts_Club_Band",
  "honors": [
    { "label": "Grammy Award for Album of the Year", "kind": "award" },
    { "label": "Grammy Award for Best Engineered Album", "kind": "nomination" },
    { "label": "National Recording Registry", "kind": "registry" },
    { "label": "Grammy Hall of Fame", "kind": "hall-of-fame" },
    { "label": "Rolling Stone's 500 Greatest Albums of All Time", "kind": "list" },
    { "label": "Diamond (RIAA)", "kind": "certification" }
  ],
  "metrics": {
    "charts":   { "peaks": { "US": 1, "UK": 1, "Australia": 2 }, "rank": 1 },
    "critics":  { "value": 9.4, "count": 6, "rank": 2 },
    "lists":    { "value": 21, "rank": 1 },
    "sales":    { "value": 32000000, "rank": 1 },
    "awards":   { "bonus": 5 },
    "deezer":   { "fans": 56381, "rank": 4 },
    "listenbrainz": { "listeners": 41000, "rank": 1 },
    "parts":    { "popularity": 100, "critics": 97, "longevity": 100, "lists": 100 }
  }
}
```

- `score` is 0–100, the album's combined chart score; lists are sorted by it.
- Every `metrics` entry is optional (missing = no data). `rank` is the album's rank for that metric
  among that year's candidates. `critics` is out of 10. `charts.peaks` are peak positions in the
  big markets; `sales` is roughly how many units the album's certifications stand for. `parts` are
  the album's percentiles (0–100) in each dimension; the score is built from all but `lists`, which
  only breaks near-ties. `longevity` combines Deezer fans, ListenBrainz listeners and certified `sales`; it is missing when
  neither is known. `charts.yearEnd` (when present) is `{ market: { year: position } }` from year-end charts.
- `honors` may be empty. `kind` is one of `award`, `nomination`, `registry`, `hall-of-fame`, `list`,
  `certification`.

## `data/descriptions/YYYY.json`

Written separately by `scripts/describe-albums.js` (AI summaries of Wikipedia articles), so the
site loads it only when a card is flipped:

```json
{
  "<album id>": {
    "text": "Two or three sentences on the album's sound and influence.",
    "source": "https://en.wikipedia.org/wiki/...",
    "model": "claude-...",
    "createdAt": "2026-12-12T10:00:00Z"
  }
}
```

A missing file or missing id means no description yet.
