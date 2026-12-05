const STORAGE_KEY = "reel-talk-user-reviews";

// Sample reviews shipped with the site (original placeholder content).
const SEED_REVIEWS = [
  {
    id: "seed-1", title: "Arrival", year: 2016, director: "Denis Villeneuve", genre: "Sci-Fi", rating: 5,
    body: "A quiet, cerebral first-contact story that cares more about language and grief than lasers. Amy Adams anchors it beautifully."
  },
  {
    id: "seed-2", title: "Parasite", year: 2019, director: "Bong Joon-ho", genre: "Thriller", rating: 5,
    body: "Shifts genres with total control — comedy, heist, horror — while saying something sharp about class. Go in knowing as little as possible."
  },
  {
    id: "seed-3", title: "Paddington 2", year: 2017, director: "Paul King", genre: "Family", rating: 5,
    body: "Relentlessly kind and genuinely funny. The production design is a storybook come to life."
  },
  {
    id: "seed-4", title: "Tenet", year: 2020, director: "Christopher Nolan", genre: "Action", rating: 3,
    body: "Spectacular set pieces and a great score, but the dialogue mix and exposition-heavy plotting keep you at arm's length."
  },
  {
    id: "seed-5", title: "Spirited Away", year: 2001, director: "Hayao Miyazaki", genre: "Animation", rating: 5,
    body: "Endlessly inventive and strange, with a heroine who grows through courage and work rather than magic powers."
  },
  {
    id: "seed-6", title: "Mad Max: Fury Road", year: 2015, director: "George Miller", genre: "Action", rating: 4,
    body: "Two hours of practical-effects mayhem with surprisingly clear storytelling. Exhausting in the best way."
  }
];

const els = {
  grid: document.getElementById("reviews"),
  empty: document.getElementById("empty"),
  search: document.getElementById("search"),
  genre: document.getElementById("genre"),
  sort: document.getElementById("sort"),
  addBtn: document.getElementById("add-btn"),
  dialog: document.getElementById("review-dialog"),
  form: document.getElementById("review-form"),
  cancelBtn: document.getElementById("cancel-btn"),
};

function loadUserReviews() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY)) || [];
  } catch {
    return [];
  }
}

function saveUserReviews(reviews) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(reviews));
}

let userReviews = loadUserReviews();

function allReviews() {
  return [...userReviews, ...SEED_REVIEWS];
}

function stars(n) {
  return "★".repeat(n) + "☆".repeat(5 - n);
}

function populateGenres() {
  const current = els.genre.value;
  const genres = [...new Set(allReviews().map(r => r.genre))].sort();
  els.genre.innerHTML = '<option value="">All genres</option>';
  for (const g of genres) {
    const opt = document.createElement("option");
    opt.value = g;
    opt.textContent = g;
    els.genre.appendChild(opt);
  }
  if (genres.includes(current)) els.genre.value = current;
}

function sortReviews(list, mode) {
  const sorted = [...list];
  switch (mode) {
    case "rating-asc": return sorted.sort((a, b) => a.rating - b.rating);
    case "year-desc": return sorted.sort((a, b) => b.year - a.year);
    case "year-asc": return sorted.sort((a, b) => a.year - b.year);
    case "title": return sorted.sort((a, b) => a.title.localeCompare(b.title));
    default: return sorted.sort((a, b) => b.rating - a.rating);
  }
}

function render() {
  const q = els.search.value.trim().toLowerCase();
  const genre = els.genre.value;

  const filtered = allReviews().filter(r =>
    (!genre || r.genre === genre) &&
    (!q || r.title.toLowerCase().includes(q) || r.director.toLowerCase().includes(q))
  );

  els.grid.replaceChildren(...sortReviews(filtered, els.sort.value).map(renderCard));
  els.empty.hidden = filtered.length > 0;
}

function renderCard(r) {
  const card = document.createElement("article");
  card.className = "card";

  const h = document.createElement("h2");
  h.textContent = r.title;

  const meta = document.createElement("div");
  meta.className = "meta";
  meta.textContent = `${r.year} · ${r.director}`;

  const s = document.createElement("div");
  s.className = "stars";
  s.textContent = stars(r.rating);
  s.setAttribute("aria-label", `${r.rating} out of 5 stars`);

  const g = document.createElement("span");
  g.className = "genre";
  g.textContent = r.genre;

  const body = document.createElement("p");
  body.textContent = r.body;

  card.append(h, meta, s, g, body);

  if (!r.id.startsWith("seed-")) {
    const del = document.createElement("button");
    del.className = "delete";
    del.textContent = "Delete";
    del.addEventListener("click", () => {
      userReviews = userReviews.filter(x => x.id !== r.id);
      saveUserReviews(userReviews);
      populateGenres();
      render();
    });
    card.append(del);
  }

  return card;
}

els.search.addEventListener("input", render);
els.genre.addEventListener("change", render);
els.sort.addEventListener("change", render);
els.addBtn.addEventListener("click", () => els.dialog.showModal());
els.cancelBtn.addEventListener("click", () => { els.form.reset(); els.dialog.close(); });

els.form.addEventListener("submit", () => {
  const data = new FormData(els.form);
  const review = {
    id: `user-${Date.now()}`,
    title: data.get("title").trim(),
    year: Number(data.get("year")),
    director: data.get("director").trim(),
    genre: data.get("genre").trim(),
    rating: Number(data.get("rating")),
    body: data.get("body").trim(),
  };
  userReviews.unshift(review);
  saveUserReviews(userReviews);
  els.form.reset();
  populateGenres();
  render();
});

populateGenres();
render();
