# Reel Talk — Movie Reviews

A lightweight movie review website built with plain HTML, CSS and JavaScript. No build step, no dependencies.

## Features

- Browse review cards with star ratings, genre tags and short write-ups
- Search by title or director
- Filter by genre and sort by rating, year or title
- Write your own reviews (saved in your browser via `localStorage`) and delete them

## Running locally

Open `index.html` in a browser, or serve the folder:

```bash
python3 -m http.server 8000
```

Then visit http://localhost:8000.

## Project structure

```
index.html     Page markup
css/style.css  Styles
js/app.js      Sample reviews, rendering, search/filter/sort, add/delete
```

## Ideas for next steps

- Movie posters (e.g. via a movie database API)
- A backend so reviews are shared between visitors
- Individual review pages and user accounts
