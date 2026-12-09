// Town Square web preview.
// A browser port of the original Python app: database.py becomes a small store kept in
// localStorage, utils.py's validation and human-check rules are carried over unchanged,
// and ui.py's screens become the sections in index.html.
(function () {
  'use strict';

  const STORAGE_KEY = 'townsquare-demo-v1';
  const CATEGORIES = ['Food', 'Retail', 'Services'];
  const STARTER = [
    ['Sunrise Café', 'Food', 'Buy 1 breakfast, get 2nd 50% off'],
    ['Corner Book Nook', 'Retail', '10% off local authors'],
    ['Sparkle Cleaners', 'Services', 'First shirt pressed for free'],
    ['Green Leaf Market', 'Food', 'Free fruit sample with purchase'],
    ['TechFix Repair', 'Services', 'Free diagnostics for laptops'],
    ['Tiny Treasures Gifts', 'Retail', 'Free gift wrapping this week'],
  ];

  // ---------- database.py ----------
  function freshDb() {
    return {
      nextId: STARTER.length + 1,
      businesses: STARTER.map(([name, category, deal], i) => ({
        id: i + 1, name, category, deal_text: deal, average_rating: 0, review_count: 0, is_favorite: false,
      })),
      reviews: [],
    };
  }
  let db;
  try { db = JSON.parse(localStorage.getItem(STORAGE_KEY)) || freshDb(); } catch (e) { db = freshDb(); }
  function save() { try { localStorage.setItem(STORAGE_KEY, JSON.stringify(db)); } catch (e) { /* private mode */ } }

  const byName = (a, b) => a.name.localeCompare(b.name);
  const byRating = (a, b) => b.average_rating - a.average_rating || b.review_count - a.review_count || byName(a, b);

  function getBusinesses(category, sortByRating, favoritesOnly) {
    let list = db.businesses.filter(b =>
      (!category || category === 'All' || b.category === category) && (!favoritesOnly || b.is_favorite));
    return list.sort(sortByRating ? byRating : byName);
  }
  function getBusiness(id) { return db.businesses.find(b => b.id === id); }
  function toggleFavorite(id, on) { getBusiness(id).is_favorite = on; save(); }
  function addBusiness(name, category, deal) {
    const b = { id: db.nextId++, name: name.trim(), category, deal_text: deal.trim(), average_rating: 0, review_count: 0, is_favorite: false };
    db.businesses.push(b); save(); return b;
  }
  function addReview(id, rating, text) {
    db.reviews.push({ business_id: id, rating, text, created_at: new Date().toISOString().slice(0, 19) });
    const mine = db.reviews.filter(r => r.business_id === id);
    const b = getBusiness(id);
    b.review_count = mine.length;
    b.average_rating = mine.reduce((s, r) => s + r.rating, 0) / mine.length;
    save();
  }
  function getRecommended(category) {
    const rank = (a, b) => (b.is_favorite - a.is_favorite) || byRating(a, b);
    let list = db.businesses.filter(b => !category || category === 'All' || b.category === category);
    if (!list.length) list = db.businesses.slice();   // fall back to everything
    return list.sort(rank);
  }
  function getReport() {
    const rated = db.businesses.filter(b => b.review_count > 0);
    return {
      total: db.businesses.length,
      average: rated.length ? rated.reduce((s, b) => s + b.average_rating, 0) / rated.length : 0,
      favorites: db.businesses.filter(b => b.is_favorite).length,
      top: rated.sort(byRating).slice(0, 3),
    };
  }

  // ---------- utils.py ----------
  const MIN_REVIEW = 10, MAX_REVIEW = 500, MIN_NAME = 3, MAX_NAME = 80, MIN_DEAL = 5, MAX_DEAL = 200;
  function validateRating(v) {
    v = v.trim();
    if (!v) return 'Please enter a rating from 1 to 5.';
    if (!/^-?\d+$/.test(v)) return 'Rating must be a whole number between 1 and 5.';
    const n = parseInt(v, 10);
    if (n < 1 || n > 5) return 'Rating must be between 1 (lowest) and 5 (highest).';
    return '';
  }
  function validateLength(v, min, max, what, short, long) {
    const s = v.trim();
    if (s.length < min) return short || `${what} is too short. Please use at least ${min} characters.`;
    if (s.length > max) return long || `${what} is quite long. Please stay under ${max} characters.`;
    return '';
  }
  const validateReview = v => validateLength(v, MIN_REVIEW, MAX_REVIEW, 'Review');
  const validateName = v => validateLength(v, MIN_NAME, MAX_NAME, 'Business name');
  const validateDeal = v => validateLength(v, MIN_DEAL, MAX_DEAL, 'Deal text');
  function newChallenge() {
    const a = 1 + Math.floor(Math.random() * 9), b = 1 + Math.floor(Math.random() * 9);
    if (Math.random() < 0.5) return { prompt: `What is ${a} + ${b}?`, answer: a + b };
    const hi = Math.max(a, b), lo = Math.min(a, b);
    return { prompt: `What is ${hi} - ${lo}?`, answer: hi - lo };
  }
  const checkAnswer = (c, input) => /^\d+$/.test(input.trim()) && parseInt(input, 10) === c.answer;

  // ---------- message box ----------
  const msgDialog = document.getElementById('msgDialog');
  function message(title, text) {
    document.getElementById('msgTitle').textContent = title;
    document.getElementById('msgText').textContent = text;
    msgDialog.showModal();
  }

  const ratingText = b => b.review_count > 0 ? `${b.average_rating.toFixed(1)} (${b.review_count})` : 'No reviews yet';
  function cell(tr, text, cls) { const td = tr.insertCell(); td.textContent = text; if (cls) td.className = cls; return td; }
  function emptyRow(body, cols, text) {
    const tr = body.insertRow(); tr.className = 'empty';
    const td = tr.insertCell(); td.colSpan = cols; td.textContent = text;
  }

  // ---------- Directory / Favorites ----------
  function DirectoryScreen(section) {
    const favoritesOnly = section.dataset.favorites === '1';
    section.appendChild(document.getElementById('directoryTemplate').content.cloneNode(true));
    const $ = {};
    section.querySelectorAll('[data-ref]').forEach(el => { $[el.dataset.ref] = el; });
    $.title.textContent = favoritesOnly ? 'Your Favorite Businesses' : 'Local Business Directory';
    $.subtitle.textContent = favoritesOnly
      ? 'Quick access to the places you have starred.'
      : 'Browse local businesses, see their deals, and share your experience.';
    if (favoritesOnly) $.add.hidden = true;

    let selected = null, challenge = null;

    function clearForm() {
      $.rating.value = ''; $.review.value = ''; $.answer.value = ''; $.question.textContent = ''; challenge = null;
    }
    function showDetail(b) {
      selected = b;
      $.dTitle.textContent = b.name;
      const r = b.review_count > 0
        ? `Average rating: ${b.average_rating.toFixed(1)} from ${b.review_count} review(s)`
        : 'This business has not been rated yet.';
      $.dInfo.textContent = `Category: ${b.category}\n${r}\n\nSpecial deal or coupon:\n${b.deal_text}`;
      $.fav.textContent = b.is_favorite ? '★ Favorited – click to remove' : 'Mark as Favorite';
      $.body.querySelectorAll('tr').forEach(tr => tr.classList.toggle('selected', +tr.dataset.id === b.id));
    }
    function refresh(keepId) {
      $.body.textContent = '';
      const list = getBusinesses($.category.value, $.sort.checked, favoritesOnly);
      list.forEach(b => {
        const tr = $.body.insertRow(); tr.dataset.id = b.id; tr.tabIndex = 0;
        cell(tr, b.name); cell(tr, b.category, 'c'); cell(tr, ratingText(b), 'c'); cell(tr, b.deal_text);
        cell(tr, b.is_favorite ? '★' : '', 'c star');
        const pick = () => showDetail(getBusiness(b.id));
        tr.addEventListener('click', pick);
        tr.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
      });
      selected = null;
      $.fav.textContent = 'Mark as Favorite';
      if (favoritesOnly && !list.length) {
        emptyRow($.body, 5, 'No favorites yet');
        $.dTitle.textContent = 'No favorites yet';
        $.dInfo.textContent = 'You have not marked any businesses as favorites.\n\nTip: Go to the Directory screen and look for the gold “Mark as Favorite” button under a business you love.';
      } else {
        $.dTitle.textContent = 'Select a business to see details';
        $.dInfo.textContent = '';
      }
      clearForm();
      if (keepId && list.some(b => b.id === keepId)) showDetail(getBusiness(keepId));
    }

    $.apply.addEventListener('click', () => refresh());
    $.fav.addEventListener('click', () => {
      if (!selected) return message('No business selected', 'Please select a business from the list first.');
      const id = selected.id;
      toggleFavorite(id, !selected.is_favorite);
      refreshAll(); refresh(id);
    });
    $.challenge.addEventListener('click', () => {
      challenge = newChallenge(); $.question.textContent = challenge.prompt; $.answer.value = ''; $.answer.focus();
    });
    $.submit.addEventListener('click', () => {
      if (!selected) return message('No business selected', 'Please select a business before submitting a review.');
      let err = validateRating($.rating.value);
      if (err) return message('Check your rating', err);
      err = validateReview($.review.value);
      if (err) return message('Review needs attention', err);
      if (!challenge) return message('Verification required', 'Please click “New Challenge” and answer the human‑check question before submitting your review.');
      if (!checkAnswer(challenge, $.answer.value)) {
        message('Verification failed', 'The answer to the human‑check question was not correct.\n\nThis step helps prevent bots from spamming fake reviews.\nPlease try again with a new challenge.');
        challenge = newChallenge(); $.question.textContent = challenge.prompt; $.answer.value = '';
        return;
      }
      const id = selected.id;
      addReview(id, parseInt($.rating.value, 10), $.review.value.trim());
      message('Thank you!', 'Your review has been saved and will help others discover this business.');
      refreshAll(); refresh(id);
    });
    $.add.addEventListener('click', () => openAddDialog(b => { refreshAll(); refresh(b.id); }));

    refresh();
    return { refresh };
  }

  // ---------- Recommendations ----------
  const recCategory = document.getElementById('recCategory');
  function refreshRecs() {
    const body = document.getElementById('recBody');
    body.textContent = '';
    getRecommended(recCategory.value).forEach(b => {
      const tr = body.insertRow();
      cell(tr, b.name); cell(tr, b.category, 'c'); cell(tr, ratingText(b), 'c'); cell(tr, b.deal_text);
      cell(tr, b.is_favorite ? '★' : '', 'c star');
    });
  }
  document.getElementById('recShow').addEventListener('click', refreshRecs);

  // ---------- Reports ----------
  function refreshReports() {
    const r = getReport();
    document.getElementById('repTotal').textContent = `Total businesses: ${r.total}`;
    document.getElementById('repAvg').textContent = `Average rating (businesses with reviews): ${r.average.toFixed(2)}`;
    document.getElementById('repFav').textContent = `Number of favorited businesses: ${r.favorites}`;
    const body = document.getElementById('repTop');
    body.textContent = '';
    if (!r.top.length) return emptyRow(body, 4, 'No reviews yet. Add one from the Directory.');
    r.top.forEach((b, i) => {
      const tr = body.insertRow();
      cell(tr, String(i + 1), 'c'); cell(tr, b.name); cell(tr, b.category, 'c');
      cell(tr, `${b.average_rating.toFixed(2)} (${b.review_count})`, 'c');
    });
  }

  // ---------- Add business dialog (two-step human check) ----------
  const addDialog = document.getElementById('addDialog');
  const f = id => document.getElementById(id);
  let c1, c2, onAdded;
  function newQuestions() {
    c1 = newChallenge(); c2 = newChallenge();
    f('q1').textContent = `Step 1: ${c1.prompt}`; f('q2').textContent = `Step 2: ${c2.prompt}`;
    f('a1').value = ''; f('a2').value = '';
  }
  function openAddDialog(cb) {
    onAdded = cb;
    f('addName').value = ''; f('addCategory').value = 'Food'; f('addDeal').value = '';
    newQuestions();
    addDialog.showModal();
  }
  f('addNewQ').addEventListener('click', newQuestions);
  f('addCancel').addEventListener('click', () => addDialog.close());
  f('addSave').addEventListener('click', () => {
    let err = validateName(f('addName').value);
    if (err) return message('Check business name', err);
    if (!CATEGORIES.includes(f('addCategory').value)) return message('Check category', 'Please choose a valid category: Food, Retail, or Services.');
    err = validateDeal(f('addDeal').value);
    if (err) return message('Check deal text', err);
    const fail = n => {
      message(`Step ${n} failed`, `The answer to the ${n === 1 ? 'first' : 'second'} verification question was not correct.\n\nBoth steps must be solved correctly to add a new business.`);
      newQuestions();
    };
    if (!checkAnswer(c1, f('a1').value)) return fail(1);
    if (!checkAnswer(c2, f('a2').value)) return fail(2);
    const b = addBusiness(f('addName').value, f('addCategory').value, f('addDeal').value);
    addDialog.close();
    message('Business added', 'Your new business has been added to Town Square.');
    onAdded && onAdded(b);
  });

  // ---------- navigation ----------
  const directory = DirectoryScreen(document.getElementById('screen-directory'));
  const favorites = DirectoryScreen(document.getElementById('screen-favorites'));
  const refreshers = { directory: directory.refresh, favorites: favorites.refresh, recommendations: refreshRecs, reports: refreshReports };
  function refreshAll() { favorites.refresh(); refreshRecs(); refreshReports(); }

  function show(name) {
    document.querySelectorAll('.screen').forEach(s => { s.hidden = s.id !== 'screen-' + name; });
    document.querySelectorAll('.nav-btn').forEach(b => b.classList.toggle('active', b.dataset.screen === name));
    if (refreshers[name]) refreshers[name]();
  }
  document.querySelectorAll('.nav-btn').forEach(b => b.addEventListener('click', () => show(b.dataset.screen)));

  document.getElementById('resetData').addEventListener('click', () => {
    db = freshDb(); save(); show('directory');
  });

  refreshRecs(); refreshReports();
})();
