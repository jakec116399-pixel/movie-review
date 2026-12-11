# Listenography

A personal music log. Search for an artist to see their discography, log the albums you've listened to, and rate each one out of 10.

Plain HTML, CSS and JavaScript — no build step, no accounts, no API keys.

## Features

- **Search** artists or albums (data from [MusicBrainz](https://musicbrainz.org), covers from [Cover Art Archive](https://coverartarchive.org))
- **Artist pages** with the full discography, a progress bar showing how many of their albums you've heard, and your average rating for them. Toggle between studio albums and everything (live, compilations, EPs…)
- **Log an album** with a rating from 1–10 (or no rating), the date you listened, and an optional review
- **Album pages** with cover, release date, tracklist and your rating/review
- **My listenography**: everything you've logged, with filter and sort (recent, highest/lowest rated, artist, year), plus album/artist counts and your average rating
- **Export / Import** your log as a JSON file
- **Best albums by decade**: pick a decade (or all decades) to see the top-rated album of every year, with its cover. Filter by genre, open any year's top 10 (shown in release order), and click a cover to find the album on Spotify

Your log is stored in your browser's `localStorage`, so it stays on the device and browser you use. Export it now and then as a backup.

## Running it

Serve the folder with any static server:

```bash
python3 -m http.server 8000
```

Then open http://localhost:8000. (Opening `index.html` directly works too, except the decade charts, which need a server.)

To host it free, enable **GitHub Pages** in the repo settings (Settings → Pages → deploy from `main`, root folder).

## How the decade charts are made

MusicBrainz can't be asked "what were the top-rated albums of 1994?" directly, so a GitHub Action
(`.github/workflows/build-charts.yml`) builds the charts every Monday:

1. It downloads the latest MusicBrainz release-group data dump from data.metabrainz.org (the full
   catalog with community ratings, published twice a week).
2. `scripts/build-charts.js` keeps studio albums from 1950 onward with at least 6 ratings and at
   least one genre tag, ranks them by a weighted average (so an album with a few 5-star votes doesn't
   beat one with 90 votes at 4.6), and works out the top 10 per year, overall and per genre. The
   genre requirement filters out albums rated by small groups of accounts that never tag anything.
3. The results are committed to `data/charts/`, and the site reads those files. No MusicBrainz
   requests are made in your browser for these pages.

Run it by hand from the repo's **Actions** tab → *Build album charts* → **Run workflow**.
To build locally from a downloaded dump: `node scripts/build-charts.js path/to/mbdump/release-group`.

MusicBrainz ratings come from its (fairly small) community and are on a 5-star scale; the site shows
them doubled, out of 10. Spotify links open a Spotify search for the album and artist.

## Project structure

```
index.html      Page shell, search bar, log dialog
css/style.css   Styles
js/api.js       MusicBrainz / Cover Art Archive client (rate-limited to ~1 req/sec, cached)
js/store.js     Your log in localStorage, plus export/import
js/charts.js    Decade timeline and year top-10 pages
js/app.js       Routing (#/search, #/artist, #/album, #/charts, #/year, #/me), pages, and the log dialog
scripts/        build-charts.js: turns a MusicBrainz dump into data/charts/
.github/        Weekly GitHub Action that rebuilds the charts
```

## Ideas for later

- Accounts and a shared database (e.g. Supabase) so the log syncs across devices and friends can see each other's ratings
- Real play counts via Last.fm
- Listening stats over time
