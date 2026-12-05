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

Your log is stored in your browser's `localStorage`, so it stays on the device and browser you use. Export it now and then as a backup.

## Running it

Serve the folder with any static server:

```bash
python3 -m http.server 8000
```

Then open http://localhost:8000. Opening `index.html` directly also works.

To host it free, enable **GitHub Pages** in the repo settings (Settings → Pages → deploy from `main`, root folder).

## Project structure

```
index.html      Page shell, search bar, log dialog
css/style.css   Styles
js/api.js       MusicBrainz / Cover Art Archive client (rate-limited to ~1 req/sec, cached)
js/store.js     Your log in localStorage, plus export/import
js/app.js       Routing (#/search, #/artist, #/album, #/me), pages, and the log dialog
```

## Ideas for later

- Accounts and a shared database (e.g. Supabase) so the log syncs across devices and friends can see each other's ratings
- Real play counts via Last.fm
- Listening stats over time
