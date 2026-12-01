/* Family Photo Map: frontend.
 * Reads the trip JSON from the Apps Script web app and renders the map,
 * gallery and photo viewer. No build step, no framework. */
(function () {
  'use strict';

  const CFG = window.PHOTO_MAP_CONFIG || {};
  const params = new URLSearchParams(location.search);
  const DEMO = params.has('demo');
  const TRIP = params.get('trip') || CFG.defaultTrip || (DEMO ? 'demo' : '');

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } },
    del(k) { try { localStorage.removeItem(k); } catch (e) { /* ignore */ } },
  };

  const state = {
    trip: null,
    photos: [],      // everything, chronological
    list: [],        // current day filter
    day: null,       // null until the first load picks Day 1
    mode: store.get('pm_mode') || 'split',
    viewerIndex: -1,
    viewerPushed: false,
    activeId: null,
    lastMapTouch: 0,
    dataSig: '',
  };
  if (!['split', 'photos', 'map'].includes(state.mode)) state.mode = 'split';

  // ------------------------------------------------------------------
  // Image URLs. Built here, not in the script, so the endpoint can be
  // swapped in one place if Google changes it.
  // ------------------------------------------------------------------

  const SIZES = [400, 600, 900, 1200, 1600, 2000];
  const dpr = Math.min(window.devicePixelRatio || 1, 3);

  function sizeFor(cssWidth) {
    const want = cssWidth * dpr;
    return SIZES.find(s => s >= want) || SIZES[SIZES.length - 1];
  }

  function imgUrl(p, w) {
    if (p.src) return p.src; // demo data
    return 'https://drive.google.com/thumbnail?id=' + encodeURIComponent(p.id) + '&sz=w' + w;
  }

  function imgUrlAlt(p, w) {
    if (p.src) return p.src;
    return 'https://lh3.googleusercontent.com/d/' + encodeURIComponent(p.id) + '=w' + w;
  }

  function downloadUrl(p) {
    if (p.src) return p.src;
    return 'https://drive.google.com/uc?export=download&id=' + encodeURIComponent(p.id);
  }

  /** Sets src with a fallback endpoint and one delayed retry. */
  function loadImg(img, p, w, onFail) {
    let attempt = 0;
    img.onload = () => img.classList.add('loaded');
    img.onerror = () => {
      attempt++;
      if (attempt === 1) img.src = imgUrlAlt(p, w);
      else if (attempt === 2) setTimeout(() => { img.src = imgUrl(p, w) + '&r=1'; }, 1500);
      else if (onFail) onFail();
    };
    img.src = imgUrl(p, w);
  }

  // ------------------------------------------------------------------
  // Formatting
  // ------------------------------------------------------------------

  /** For "English 日本語" names, keeps each half whole so a long name breaks
   *  between them: "Komagane Farms" / "駒ヶ根ファームス", never a lone "ス". */
  function keepJpTogether(s) {
    const m = /^(.*?[^\s\u3000-\u30ff\u3400-\u9fff\uf900-\ufaff\uff00-\uffef])\s+([\u3000-\u30ff\u3400-\u9fff\uf900-\ufaff\uff00-\uffef].*)$/.exec(s);
    if (!m) return esc(s);
    return '<span class="nb">' + esc(m[1]) + '</span> <span class="nb">' + esc(m[2]) + '</span>';
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  // Capture times are camera-local with no zone. Treat them as UTC and format
  // in UTC so nobody's own time zone shifts a photo into another day.
  function parseLocal(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(s || '');
    if (!m) return null;
    return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0)));
  }

  const fmt = (opts) => new Intl.DateTimeFormat(undefined, Object.assign({ timeZone: 'UTC' }, opts));
  const fmtShortDay = fmt({ day: 'numeric', month: 'short' });
  const fmtFull = fmt({ day: 'numeric', month: 'short', year: 'numeric' });
  const fmtTime = fmt({ hour: 'numeric', minute: '2-digit' });
  const fmtMonth = fmt({ month: 'short' });

  function dayNumber(date) {
    const a = parseLocal(state.trip && state.trip.start);
    const b = parseLocal(date);
    if (!a || !b) return null;
    return Math.round((b - a) / 864e5) + 1;
  }

  function orientation(p) {
    if (!p.w || !p.h) return 'landscape';
    return p.h > p.w * 1.05 ? 'portrait' : 'landscape';
  }

  function distanceKm(a, b) {
    const r = Math.PI / 180;
    const dLat = (b.lat - a.lat) * r;
    const dLng = (b.lng - a.lng) * r;
    const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
    return 12742 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
  }

  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => { t.hidden = true; }, 2600);
  }

  // ------------------------------------------------------------------
  // Loading
  // ------------------------------------------------------------------

  const screen = {
    show(title, text, opts) {
      opts = opts || {};
      document.body.classList.add('is-loading');
      $('#screen').classList.toggle('no-spin', !opts.spin);
      $('.screen-title').textContent = title;
      $('.screen-text').textContent = text || '';
      $('.passcode').hidden = !opts.passcode;
      $('.passcode-error').hidden = !opts.badPasscode;
      $('.screen-retry').hidden = !opts.retry;
      if (opts.passcode) setTimeout(() => $('#passcode-input').focus(), 50);
    },
    hide() { document.body.classList.remove('is-loading'); },
  };

  const keyName = () => 'pm_key_' + TRIP;
  const cacheName = () => 'pm_data_' + TRIP;

  async function load(opts) {
    opts = opts || {};
    if (!TRIP) {
      screen.show('Which trip?', 'Open the link you were sent for a trip. It looks like …/?trip=name-of-trip');
      return;
    }

    if (DEMO) {
      await loadScript('js/demo.js');
      apply(window.PHOTO_MAP_DEMO);
      return;
    }

    // Show the last copy straight away, then refresh it in the background.
    if (!opts.silent && !state.trip) {
      const cached = store.get(cacheName());
      if (cached) {
        try { apply(JSON.parse(cached)); } catch (e) { store.del(cacheName()); }
      }
    }
    if (!state.trip) screen.show('Loading photos…', 'The first visit after new photos are added can take up to a minute.', { spin: true });

    let data;
    try {
      const url = new URL(CFG.apiUrl);
      url.searchParams.set('trip', TRIP);
      const key = store.get(keyName());
      if (key) url.searchParams.set('key', key);
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 90000);
      let res;
      try {
        res = await fetch(url.toString(), { signal: ctrl.signal, cache: 'no-store' });
      } finally {
        clearTimeout(timer);
      }
      const text = await res.text();
      try {
        data = JSON.parse(text);
      } catch (e) {
        throw new Error(describeBadResponse(res.status, text));
      }
      if (!data.error && (!data.trip || !Array.isArray(data.photos))) {
        throw new Error('The Apps Script is still running the old code. In Apps Script: Deploy → Manage deployments → Edit → Version: New version → Deploy.');
      }
    } catch (err) {
      console.error(err);
      if (state.trip) return; // keep showing the cached copy
      let msg = err && err.message ? err.message : String(err);
      if (err && err.name === 'AbortError') msg = 'The Apps Script took too long to answer.';
      else if (err instanceof TypeError) {
        msg = 'The browser couldn’t read the Apps Script reply. Usually the deployment’s “Who has access” must be set to “Anyone” (not “Anyone with a Google account”), or apiUrl in js/config.js is wrong.';
      }
      screen.show('Couldn’t load the photos', msg, { retry: true });
      return;
    }

    if (data.error) {
      if (data.error === 'passcode_required' || data.error === 'bad_passcode') {
        store.del(cacheName());
        state.trip = null;
        screen.show(CFG.siteTitle || 'Family photos', 'Enter the passcode you were given.', {
          passcode: true, badPasscode: data.error === 'bad_passcode' && !!store.get(keyName()),
        });
        return;
      }
      if (state.trip) return;
      const text = data.error === 'not_found'
        ? 'This trip link isn’t recognised. Check that you have the whole link.'
        : 'Something went wrong on the server. Please try again in a minute.';
      screen.show('Trip not found', text, { retry: data.error !== 'not_found' });
      if (data.error !== 'not_found') $('.screen-title').textContent = 'Couldn’t load the photos';
      return;
    }

    store.set(cacheName(), JSON.stringify(data));
    apply(data);

    // Some place names were still being looked up: fetch again shortly.
    if (data.trip && data.trip.complete === false && !opts.retried) {
      setTimeout(() => load({ silent: true, retried: true }), 25000);
    }
  }

  /** Explains a reply that wasn't JSON (usually a Google sign-in or error page). */
  function describeBadResponse(status, text) {
    const t = String(text || '');
    if (/accounts\.google\.com|ServiceLogin|Sign in/i.test(t)) {
      return 'Google asked for a sign-in. Set the deployment’s “Who has access” to “Anyone” and deploy a new version.';
    }
    if (/Authorization is required|authori[sz]ation/i.test(t)) {
      return 'The script needs permission again. Run warmUp once in the Apps Script editor, approve, then deploy a new version.';
    }
    if (/Script function not found/i.test(t)) {
      return 'The deployment has no doGet. Deploy a new version of the updated script.';
    }
    const snippet = t.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
    return 'The Apps Script replied with an error (HTTP ' + status + '): ' + (snippet || 'empty reply');
  }

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = resolve;
      s.onerror = reject;
      document.head.appendChild(s);
    });
  }

  /** Renders a trip response. Safe to call again with fresher data. */
  function apply(data) {
    const sig = data.trip.generatedAt + '|' + data.photos.length + '|' + JSON.stringify(data.photos).length;
    if (sig === state.dataSig) return;
    state.dataSig = sig;

    const currentId = state.viewerIndex >= 0 ? state.list[state.viewerIndex].id : null;
    state.trip = data.trip;
    state.photos = data.photos || [];

    const days = new Set(state.photos.map(p => p.date).filter(Boolean));
    // First load opens on Day 1; later refreshes keep the visitor's choice.
    if (state.day === null) state.day = days.size ? Array.from(days).sort()[0] : 'all';
    if (state.day !== 'all' && state.day !== 'none' && !days.has(state.day)) state.day = 'all';
    if (state.day === 'none' && state.photos.every(p => p.date)) state.day = 'all';

    renderTripInfo();
    renderDays();
    filter();
    screen.hide();

    if (currentId) {
      const i = state.list.findIndex(p => p.id === currentId);
      if (i >= 0) { state.viewerIndex = i; showPhoto(i); }
      else closeViewer();
    } else if (!applyHash.done) {
      applyHash.done = true;
      applyHash();
    }
  }

  // ------------------------------------------------------------------
  // Header / day pills
  // ------------------------------------------------------------------

  function renderTripInfo() {
    const t = state.trip;
    document.title = t.title || CFG.siteTitle || 'Family Photos';
    $$('.trip-title').forEach(el => { el.textContent = t.title; });
    $$('.trip-count').forEach(el => { el.textContent = t.count + (t.count === 1 ? ' photo' : ' photos'); });

    const a = parseLocal(t.start);
    const b = parseLocal(t.end);
    let range = '';
    if (a && b) range = t.start === t.end ? fmtFull.format(a) : fmtShortDay.format(a) + ' – ' + fmtFull.format(b);
    $('.trip-sub').textContent = [t.count + ' photos', range].filter(Boolean).join(' · ');
  }

  function ordinal(n) {
    const sfx = ['th', 'st', 'nd', 'rd'];
    const v = n % 100;
    return n + (sfx[(v - 20) % 10] || sfx[v] || sfx[0]);
  }

  /** "Day 1 – 19th Nov 2026" */
  function dayLabel(date) {
    const d = parseLocal(date);
    if (!d) return 'Date unknown';
    return 'Day ' + dayNumber(date) + ' – ' + ordinal(d.getUTCDate()) + ' ' +
      fmtMonth.format(d) + ' ' + d.getUTCFullYear();
  }

  // Day picker: < [Day 1 - 14th Nov 2026 v] >. The menu drops down from the
  // box (not the phone's pop-up list), "All days" is its last option, and the
  // arrows step through the menu in the same order.
  let dayOptions = []; // [{ value, label }]

  function renderDays() {
    const dates = Array.from(new Set(state.photos.map(p => p.date).filter(Boolean))).sort();
    const undated = state.photos.filter(p => !p.date).length;
    dayOptions = dates.map(d => ({ value: d, label: dayLabel(d) }));
    // Always offered, so it's clear when photos have no capture date.
    if (undated) dayOptions.push({ value: 'none', label: 'Date unknown (' + undated + ')' });
    dayOptions.push({ value: 'all', label: 'All days' });

    const arrow = (cls, label, d) =>
      '<button type="button" class="day-step ' + cls + '" aria-label="' + label + '">' +
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + d + '"/></svg></button>';
    const html = !state.photos.length ? '' :
      '<div class="day-nav">' +
      arrow('day-prev', 'Previous day', 'M14.5 6 8.5 12l6 6') +
      '<div class="day-pick">' +
      '<button type="button" class="day-toggle" aria-haspopup="listbox" aria-expanded="false">' +
      '<span class="day-current"></span><i aria-hidden="true"></i></button>' +
      '<div class="day-menu" role="listbox" aria-label="Choose a day" hidden>' +
      dayOptions.map(o => '<button type="button" role="option" class="day-opt" data-value="' +
        esc(o.value) + '">' + esc(o.label) + '</button>').join('') +
      '</div></div>' +
      arrow('day-next', 'Next day', 'M9.5 6l6 6-6 6') +
      '</div>';
    $$('.days').forEach(el => { el.innerHTML = html; });
    updateDayPills();
  }

  function dayIndex() { return dayOptions.findIndex(o => o.value === state.day); }

  function updateDayPills() {
    const i = dayIndex();
    const label = i >= 0 ? dayOptions[i].label : '';
    $$('.day-current').forEach(el => { el.textContent = label; });
    $$('.day-opt').forEach(el => el.setAttribute('aria-selected', String(el.dataset.value === state.day)));
    $$('.day-prev').forEach(b => { b.disabled = i <= 0; });
    $$('.day-next').forEach(b => { b.disabled = i < 0 || i >= dayOptions.length - 1; });
  }

  function setDay(value) {
    closeDayMenus();
    if (value === state.day) return;
    state.day = value;
    updateDayPills();
    filter();
    $('#gallery-pane').scrollTop = 0;
  }

  function closeDayMenus(except) {
    $$('.day-pick').forEach(pick => {
      if (pick === except) return;
      pick.querySelector('.day-menu').hidden = true;
      pick.querySelector('.day-toggle').setAttribute('aria-expanded', 'false');
      pick.classList.remove('is-open');
    });
  }

  function openDayMenu(pick) {
    closeDayMenus(pick);
    const menu = pick.querySelector('.day-menu');
    menu.hidden = false;
    pick.classList.add('is-open');
    pick.querySelector('.day-toggle').setAttribute('aria-expanded', 'true');
    const cur = menu.querySelector('[aria-selected="true"]') || menu.firstElementChild;
    if (cur) {
      menu.scrollTop = cur.offsetTop - (menu.clientHeight - cur.offsetHeight) / 2;
      cur.focus({ preventScroll: true });
    }
  }

  document.addEventListener('click', e => {
    const opt = e.target.closest('.day-opt');
    if (opt) { setDay(opt.dataset.value); return; }
    const toggle = e.target.closest('.day-toggle');
    if (toggle) {
      const pick = toggle.closest('.day-pick');
      if (pick.classList.contains('is-open')) closeDayMenus(); else openDayMenu(pick);
      return;
    }
    const step = e.target.closest('.day-step');
    if (step) {
      const i = dayIndex() + (step.classList.contains('day-next') ? 1 : -1);
      if (dayOptions[i]) setDay(dayOptions[i].value);
      return;
    }
    if (!e.target.closest('.day-menu')) closeDayMenus();
  });

  // Inside the open menu: Escape closes it, up/down arrows move between days.
  document.addEventListener('keydown', e => {
    const menu = e.target.closest && e.target.closest('.day-menu');
    if (!menu) return;
    if (e.key === 'Escape') {
      e.stopPropagation();
      const pick = menu.closest('.day-pick');
      closeDayMenus();
      pick.querySelector('.day-toggle').focus();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const sib = e.key === 'ArrowDown' ? e.target.nextElementSibling : e.target.previousElementSibling;
      if (sib) sib.focus();
    }
  }, true);

  function filter() {
    state.list = state.day === 'all' ? state.photos.slice()
      : state.day === 'none' ? state.photos.filter(p => !p.date)
      : state.photos.filter(p => p.date === state.day);
    renderGrid();
    renderFilmstrip();
    renderMap(true);
  }

  // ------------------------------------------------------------------
  // Gallery grid: landscape full width (3:2), portrait pairs (3:4 each),
  // a lone portrait full width (4:5). Built from the known dimensions, so
  // nothing jumps while images load.
  // ------------------------------------------------------------------

  let tileObserver = null;

  function renderGrid() {
    const grid = $('#grid');
    const list = state.list;
    const width = grid.clientWidth || window.innerWidth;
    const full = sizeFor(width);
    const half = sizeFor(width / 2);
    const splitDays = state.day === 'all' && state.trip.start !== state.trip.end;
    const frag = document.createDocumentFragment();

    let prevDate = null;
    let prevPlace = null;

    const tile = (p, i, cls, w) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'tile ' + cls;
      b.dataset.i = i;
      b.dataset.id = p.id;
      const showPlace = p.place && p.place !== prevPlace;
      prevPlace = p.place || prevPlace;
      b.setAttribute('aria-label', [p.place, p.caption].filter(Boolean).join('. ') || 'Photo ' + (i + 1));
      b.innerHTML = '<img alt="" loading="lazy" decoding="async">' +
        '<div class="ov">' +
        (showPlace ? '<span class="t-place">' + esc(p.place) + '</span>' : '') +
        (p.caption ? '<span class="t-cap">' + esc(p.caption) + '</span>' : '') +
        '</div>';
      const img = b.firstChild;
      loadImg(img, p, w, () => b.classList.add('broken'));
      if (p.w && p.h && cls === '' && p.w / p.h > 2) {
        b.style.aspectRatio = Math.min(p.w / p.h, 2.4).toFixed(3); // panoramas: crop less
      }
      return b;
    };

    let i = 0;
    while (i < list.length) {
      const p = list[i];
      if (splitDays && p.date !== prevDate) {
        prevDate = p.date;
        prevPlace = null; // repeat the place name at the start of each day
      }

      const next = list[i + 1];
      if (orientation(p) === 'portrait') {
        if (next && orientation(next) === 'portrait' && (!splitDays || next.date === p.date)) {
          const row = document.createElement('div');
          row.className = 'row';
          row.appendChild(tile(p, i, 'r-portrait', half));
          row.appendChild(tile(next, i + 1, 'r-portrait', half));
          frag.appendChild(row);
          i += 2;
          continue;
        }
        frag.appendChild(tile(p, i, 'r-solo', full));
      } else {
        frag.appendChild(tile(p, i, '', full));
      }
      i++;
    }

    grid.replaceChildren(frag);

    const pinned = list.filter(p => p.lat != null).length;
    const noPin = list.length - pinned;
    $('.grid-foot').textContent = list.length
      ? (noPin ? noPin + (noPin === 1 ? ' photo has' : ' photos have') + ' no location, so ' + (noPin === 1 ? 'it isn’t' : 'they aren’t') + ' on the map.' : '')
      : 'No photos in this trip yet.';

    observeTiles();
  }

  $('#grid').addEventListener('click', e => {
    const t = e.target.closest('.tile');
    if (t) openViewer(+t.dataset.i);
  });

  // Track the photo at the top of the gallery and mark it on the map.
  function observeTiles() {
    if (tileObserver) tileObserver.disconnect();
    if (!('IntersectionObserver' in window)) return;
    const visible = new Map();
    tileObserver = new IntersectionObserver(entries => {
      entries.forEach(en => {
        if (en.isIntersecting) visible.set(en.target, en.boundingClientRect.top);
        else visible.delete(en.target);
      });
      let best = null;
      let bestTop = Infinity;
      visible.forEach((top, el) => {
        const r = el.getBoundingClientRect();
        if (r.top < bestTop) { bestTop = r.top; best = el; }
      });
      if (best) setActive(best.dataset.id, true);
    }, { root: $('#gallery-pane'), threshold: 0.6 });
    $$('.tile').forEach(t => tileObserver.observe(t));
  }

  function setActive(id, fromScroll) {
    if (id === state.activeId) return;
    state.activeId = id;
    $$('.tile.is-active, .film.is-active').forEach(el => el.classList.remove('is-active'));
    const p = state.photos.find(x => x.id === id);
    if (!p || p.lat == null) { hereRing.remove(); return; }
    hereRing.setLatLng([p.lat, p.lng]).addTo(map);
    if (fromScroll && state.mode === 'split' && Date.now() - state.lastMapTouch > 4000) {
      const ll = L.latLng(p.lat, p.lng);
      if (!map.getBounds().pad(-0.15).contains(ll)) map.panTo(ll, { animate: true });
    }
  }

  // ------------------------------------------------------------------
  // Filmstrip (map mode)
  // ------------------------------------------------------------------

  function renderFilmstrip() {
    const strip = $('#filmstrip');
    const w = sizeFor(76);
    strip.replaceChildren(...state.list.map((p, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'film';
      b.dataset.i = i;
      b.setAttribute('aria-label', p.place || 'Photo ' + (i + 1));
      const img = document.createElement('img');
      img.alt = '';
      img.loading = 'lazy';
      img.decoding = 'async';
      loadImg(img, p, w);
      b.appendChild(img);
      return b;
    }));
  }

  $('#filmstrip').addEventListener('click', e => {
    const b = e.target.closest('.film');
    if (b) openViewer(+b.dataset.i);
  });

  // ------------------------------------------------------------------
  // Main map
  // ------------------------------------------------------------------

  const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)').matches;

  const map = L.map('map', { zoomControl: false, worldCopyJump: true, tap: false })
    .setView([20, 0], 2);
  PhotoMapBasemaps.attach(map, 'bottomleft'); // Map / Satellite toggle
  if (finePointer) L.control.zoom({ position: 'bottomright' }).addTo(map);
  map.attributionControl.setPrefix('<a href="https://leafletjs.com">Leaflet</a>');
  ['mousedown', 'touchstart', 'wheel'].forEach(ev =>
    map.getContainer().addEventListener(ev, () => { state.lastMapTouch = Date.now(); }, { passive: true }));

  const clusters = L.markerClusterGroup({
    maxClusterRadius: 36,
    showCoverageOnHover: false,
    spiderfyOnMaxZoom: true,
    iconCreateFunction: c => {
      const first = c.getAllChildMarkers()[0];
      return L.divIcon({
        html: pinHtml(first && first.options.photo) +
          '<span class="cluster-badge">+' + (c.getChildCount() - 1) + '</span>',
        className: 'cluster-icon',
        iconSize: [48, 54],
        iconAnchor: [24, 52],
      });
    },
  }).addTo(map);
  let routeLayer = L.layerGroup().addTo(map);
  // Amber ring around the active pin's thumbnail, which sits 30px above its spot.
  const hereRing = L.marker([0, 0], {
    icon: L.divIcon({ html: '', className: 'here-ring', iconSize: [56, 56], iconAnchor: [28, 58] }),
    interactive: false, keyboard: false, zIndexOffset: -1000,
  });

  /** A round thumbnail of the photo; the amber fill shows until it loads. */
  function pinHtml(p) {
    const bg = p ? ' style="background-image:url(&quot;' + esc(imgUrl(p, sizeFor(40))) + '&quot;)"' : '';
    return '<span class="pin"' + bg + '></span>';
  }

  function pinIcon(p) {
    return L.divIcon({
      html: pinHtml(p),
      className: 'pin-icon' + (p.gps === 'manual' ? ' pin-manual' : ''),
      iconSize: [44, 50],
      iconAnchor: [22, 50],
    });
  }

  function renderMap(fit) {
    clusters.clearLayers();
    routeLayer.clearLayers();
    hereRing.remove();
    state.activeId = null;

    const pinned = [];
    state.list.forEach((p, i) => {
      if (p.lat == null) return;
      pinned.push(p);
      const m = L.marker([p.lat, p.lng], {
        icon: pinIcon(p),
        photo: p,
        title: p.place || '',
        keyboard: true,
        riseOnHover: true,
      });
      // Tapping a pin opens the photo directly: no small popups.
      m.on('click', () => openViewer(i));
      clusters.addLayer(m);
    });

    drawRoute(pinned);

    const note = $('.map-note');
    if (!pinned.length) {
      note.textContent = state.list.length ? 'None of these photos have a location.' : '';
      note.hidden = !state.list.length;
    } else {
      note.hidden = true;
    }

    if (fit && pinned.length) fitMap(pinned);
  }

  /** Dashed line in time order, broken at overnight gaps and long journeys. */
  function drawRoute(pinned) {
    const segments = [];
    let seg = [];
    let prev = null;
    pinned.forEach(p => {
      if (prev) {
        const a = parseLocal(prev.takenAt);
        const b = parseLocal(p.takenAt);
        const gapH = a && b ? (b - a) / 36e5 : 0;
        if (gapH > 8 || distanceKm(prev, p) > 300) {
          if (seg.length > 1) segments.push(seg);
          seg = [];
        }
      }
      const last = seg[seg.length - 1];
      if (!last || last[0] !== p.lat || last[1] !== p.lng) seg.push([p.lat, p.lng]);
      prev = p;
    });
    if (seg.length > 1) segments.push(seg);

    segments.forEach(s => {
      L.polyline(s, {
        color: '#e09f5a', weight: 2.5, opacity: 0.85, dashArray: '5 8', lineCap: 'round',
        interactive: false,
      }).addTo(routeLayer);
    });
  }

  function fitMap(pinned) {
    pinned = pinned || state.list.filter(p => p.lat != null);
    if (!pinned.length) return;
    const bounds = L.latLngBounds(pinned.map(p => [p.lat, p.lng]));
    // Thumbnail pins stand 50px above their spot, so leave room under the top chips.
    const top = state.mode === 'map' ? 160 : 96;
    const bottom = state.mode === 'map' ? 190 : 24;
    map.fitBounds(bounds, {
      paddingTopLeft: [30, top], paddingBottomRight: [30, bottom], maxZoom: 15, animate: false,
    });
  }

  // ------------------------------------------------------------------
  // Mode switcher
  // ------------------------------------------------------------------

  function setMode(mode, refit) {
    state.mode = mode;
    store.set('pm_mode', mode);
    document.body.classList.remove('mode-split', 'mode-photos', 'mode-map');
    document.body.classList.add('mode-' + mode);
    $$('#modes button').forEach(b => b.setAttribute('aria-selected', String(b.dataset.mode === mode)));
    if (mode !== 'photos') {
      requestAnimationFrame(() => {
        map.invalidateSize();
        if (refit) fitMap();
      });
    }
  }

  $('#modes').addEventListener('click', e => {
    const b = e.target.closest('button[data-mode]');
    if (b && b.dataset.mode !== state.mode) setMode(b.dataset.mode, true);
  });

  // ------------------------------------------------------------------
  // Viewer
  // ------------------------------------------------------------------

  const viewer = $('#viewer');
  const vImg = $('.v-img');
  const vFrame = $('.v-frame');
  const vClip = $('.v-clip');
  const zoom = { s: 1, x: 0, y: 0, wasStraight: false, fullFor: null };
  // Tapped straight (bars hidden): the next photo opens the same way, until
  // a tap tilts it back or the viewer is closed.
  let keepStraight = false;
  const vStage = $('.v-stage');
  const vDock = $('.v-dock');
  const vCard = $('.v-card');
  const vCaption = $('.v-caption');
  const bgImgs = $$('.v-bg-img');
  let showToken = 0;

  // Each photo keeps the same small tilt every time it is shown, whatever
  // day filter is on, because the angle comes from its id.
  const TILTS = [-1.8, 1.4, -1.2, 1.9, -1.5, 1.1, -0.9, 1.6, -1.3, 1.0];
  function tiltFor(id) {
    let h = 2166136261;
    const s = String(id);
    for (let k = 0; k < s.length; k++) { h ^= s.charCodeAt(k); h = Math.imul(h, 16777619); }
    return TILTS[(h >>> 0) % TILTS.length];
  }

  function openViewer(i) {
    if (i < 0 || i >= state.list.length) return;
    const wasOpen = !viewer.hidden;
    if (!wasOpen) keepStraight = false;
    viewer.hidden = false;
    document.body.classList.add('viewer-open');
    state.viewerIndex = i;
    showPhoto(i);
    const hash = '#p=' + encodeURIComponent(state.list[i].id);
    if (!wasOpen) {
      history.pushState({ viewer: true }, '', hash);
      state.viewerPushed = true;
    } else {
      history.replaceState(history.state, '', hash);
    }
    $('.v-close').focus({ preventScroll: true });
  }

  function closeViewer() {
    if (viewer.hidden) return;
    viewer.hidden = true;
    document.body.classList.remove('viewer-open');
    resetZoom(false);
    const p = state.list[state.viewerIndex];
    state.viewerIndex = -1;
    if (p) {
      setActive(p.id, false);
      const tile = $('.tile[data-id="' + CSS.escape(p.id) + '"]');
      if (tile && state.mode !== 'map') tile.scrollIntoView({ block: 'nearest' });
    }
  }

  // Back button closes the viewer instead of leaving the site.
  window.addEventListener('popstate', () => {
    if (!viewer.hidden) {
      state.viewerPushed = false;
      closeViewer();
    } else {
      applyHash();
    }
  });

  function requestClose() {
    if (state.viewerPushed) history.back(); // popstate closes it
    else {
      history.replaceState(null, '', location.pathname + location.search);
      closeViewer();
    }
  }

  /** Opens #p=<id> links. A landing page with a hash gets a plain entry behind it. */
  function applyHash() {
    const m = /^#p=(.+)$/.exec(location.hash);
    if (!m) return;
    const id = decodeURIComponent(m[1]);
    let i = state.list.findIndex(p => p.id === id);
    if (i < 0 && state.day !== 'all') {
      state.day = 'all';
      updateDayPills();
      filter();
      i = state.list.findIndex(p => p.id === id);
    }
    if (i < 0) return;
    history.replaceState(null, '', location.pathname + location.search);
    openViewer(i);
  }

  /** Fades the blurred backdrop to a new image once it has loaded. */
  function setBackdrop(p, w, token) {
    const on = bgImgs.find(im => im.classList.contains('is-on')) || bgImgs[0];
    const off = bgImgs.find(im => im !== on);
    const url = imgUrl(p, w);
    if (on.dataset.src === url) return;
    let tried = false;
    off.onload = () => {
      if (token !== showToken) return;
      off.classList.add('is-on');
      on.classList.remove('is-on');
    };
    off.onerror = () => {
      if (tried || token !== showToken) return;
      tried = true;
      off.src = imgUrlAlt(p, w);
    };
    off.dataset.src = url;
    off.src = url;
  }

  /** Keeps the card's collapsed height reserved in the layout. */
  function sizeDock() {
    if (vCard.classList.contains('expanded')) return;
    vDock.style.height = vCard.offsetHeight + 'px';
    vCaption.classList.toggle('can-expand', vCaption.scrollHeight > vCaption.clientHeight + 1);
  }

  function setAspect(ar) {
    vFrame.style.setProperty('--ar', ar.toFixed(4));
    vFrame.classList.toggle('is-portrait', ar < 1 / 1.05);
  }

  /** enterFrom: px offset the new photo slides in from (0 = fade in place). */
  function showPhoto(i, enterFrom) {
    const p = state.list[i];
    const token = ++showToken;
    const n = state.list.length;

    $('.v-count').textContent = (i + 1) + ' / ' + n;
    $('.v-prev').disabled = i === 0;
    $('.v-next').disabled = i === n - 1;

    // Text
    const d = parseLocal(p.takenAt);
    $('.v-place').innerHTML = keepJpTogether(p.place || (p.lat != null ? 'Unnamed place' : 'Location unknown'));
    const when = d ? fmtFull.format(d) + ', ' + fmtTime.format(d) : 'Date unknown';
    const region = p.region && p.region !== p.place ? p.region : '';
    $('.v-meta').textContent = region ? region + ' · ' + when : when;
    vCaption.textContent = p.caption || '';
    vCard.classList.remove('expanded');
    $('.v-download').href = downloadUrl(p);
    $('.v-pin').classList.toggle('no-gps', p.lat == null);
    $('.v-pin').disabled = p.lat == null;
    vImg.alt = [p.place, p.caption].filter(Boolean).join('. ');
    sizeDock();

    // Frame: known shape up front, deterministic tilt; straight only if the
    // previous photo was tapped straight.
    const known = p.w && p.h;
    setAspect(known ? p.w / p.h : 1.5);
    vFrame.style.setProperty('--tilt', tiltFor(p.id) + 'deg');
    // Start invisible (and offset, after a swipe) with no animation, then let
    // it ease into place once the image is ready.
    vFrame.classList.add('no-anim', 'entering');
    vFrame.classList.remove('straight', 'dragging', 'leaving');
    resetZoom(false);
    zoom.fullFor = null;
    if (keepStraight) straighten(); // measures the frame at its new shape
    if (enterFrom) vFrame.style.setProperty('--dx', enterFrom + 'px');
    else vFrame.style.removeProperty('--dx');
    void vFrame.offsetWidth;
    vFrame.classList.remove('no-anim');

    // Photo: show the grid-size copy at once, swap in the large one when ready.
    const grid = sizeFor(window.innerWidth);
    const first = Math.min(grid, 1200);
    const big = sizeFor(Math.min(window.innerWidth, 1400) * (window.innerWidth >= 900 ? 1 : 1.2));
    const reveal = () => {
      vFrame.classList.remove('entering');
      vFrame.style.removeProperty('--dx');
    };
    vImg.onload = () => {
      if (token !== showToken) return;
      if (!known && vImg.naturalWidth) setAspect(vImg.naturalWidth / vImg.naturalHeight);
      reveal();
    };
    vImg.onerror = () => { if (token === showToken) reveal(); };
    vImg.src = imgUrl(p, first);
    if (vImg.complete && vImg.naturalWidth) vImg.onload();
    const hi = new Image();
    // Don't replace the full-resolution copy if a zoom already loaded it.
    const keep = () => token === showToken && zoom.fullFor !== p.id;
    hi.onload = () => { if (keep()) vImg.src = hi.src; };
    hi.onerror = () => {
      const alt = new Image();
      alt.onload = () => { if (keep()) vImg.src = alt.src; };
      alt.src = imgUrlAlt(p, big);
    };
    hi.src = imgUrl(p, Math.max(big, 1600));

    // The glow reuses the copy just shown, so it is already in the cache.
    setBackdrop(p, first, token);

    // Preload neighbours so swiping feels instant (and their glow is cached too).
    [i - 1, i + 1].forEach(j => {
      if (state.list[j]) { const im = new Image(); im.src = imgUrl(state.list[j], first); }
    });
  }

  // Changing photo: the current one carries on in the swipe direction while
  // fading out, then the next fades in from the other side.
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const LEAVE_MS = 160;
  let stepTimer = null;

  function step(delta) {
    const j = state.viewerIndex + delta;
    if (j < 0 || j >= state.list.length) {
      vFrame.style.removeProperty('--dx');
      return;
    }
    state.viewerIndex = j;
    history.replaceState(history.state, '', '#p=' + encodeURIComponent(state.list[j].id));
    clearTimeout(stepTimer);
    if (reduceMotion.matches) { showPhoto(j); return; }
    const dir = delta > 0 ? -1 : 1; // next photo: current one leaves to the left
    const dx = parseFloat(vFrame.style.getPropertyValue('--dx')) || 0;
    vFrame.classList.remove('dragging');
    vFrame.classList.add('leaving');
    vFrame.style.setProperty('--dx', dir * Math.max(Math.abs(dx) + 50, 80) + 'px');
    stepTimer = setTimeout(() => { stepTimer = null; showPhoto(j, -dir * 60); }, LEAVE_MS);
  }

  // ---- Zoom inside the white frame ----
  // The photo is scaled and moved inside .v-clip, so it never covers the
  // border. While zoomed the frame is straight, which keeps the maths simple.
  const MAX_ZOOM = 5;

  function straighten() {
    const outer = vFrame.offsetWidth;
    const fit = outer ? Math.min(1, (vStage.clientWidth - 24) / outer) : 1;
    vFrame.style.setProperty('--fit', fit.toFixed(4));
    vFrame.classList.add('straight');
  }

  /** Frame scale and the photo's box size, from layout (ignores animations). */
  function clipGeom() {
    const s = vStage.getBoundingClientRect();
    const fit = vFrame.classList.contains('straight')
      ? parseFloat(vFrame.style.getPropertyValue('--fit')) || 1 : 1;
    const w = vClip.offsetWidth, h = vClip.offsetHeight;
    const cx = s.left + vFrame.offsetLeft + vFrame.offsetWidth / 2;
    const cy = s.top + vFrame.offsetTop + vFrame.offsetHeight / 2;
    return { fit, w, h, cx, cy };
  }

  /** A screen point in the photo box's own (unscaled) coordinates. */
  function toLocal(g, x, y) {
    return { x: (x - g.cx) / g.fit + g.w / 2, y: (y - g.cy) / g.fit + g.h / 2 };
  }

  function applyZoom(animate) {
    const g = clipGeom();
    zoom.s = Math.min(MAX_ZOOM, Math.max(1, zoom.s));
    zoom.x = Math.min(0, Math.max(g.w - g.w * zoom.s, zoom.x));
    zoom.y = Math.min(0, Math.max(g.h - g.h * zoom.s, zoom.y));
    vImg.classList.toggle('zoom-anim', !!animate);
    vImg.style.transform = zoom.s === 1 ? '' :
      'translate(' + zoom.x + 'px,' + zoom.y + 'px) scale(' + zoom.s + ')';
    viewer.classList.toggle('zoomed', zoom.s > 1);
  }

  function resetZoom(animate) {
    zoom.s = 1; zoom.x = 0; zoom.y = 0;
    applyZoom(animate);
  }

  const isZoomed = () => zoom.s > 1.01;

  /** Once zoomed in, swap in a near-original copy so close-ups stay sharp. */
  function loadFullRes() {
    const p = state.list[state.viewerIndex];
    if (!p || p.src || zoom.fullFor === p.id) return;
    zoom.fullFor = p.id;
    const token = showToken;
    const im = new Image();
    im.onload = () => { if (token === showToken) vImg.src = im.src; };
    im.src = imgUrl(p, 4000);
  }

  // When zoomed, a double tap zooms back out; a single tap does nothing, so
  // touching the photo while looking around never loses the zoom.
  // Not zoomed: a tap straightens the photo and fits its full edges on
  // screen; tap again to tilt it back.
  let lastGesture = 0;
  let lastTap = null;
  vStage.addEventListener('click', e => {
    if (e.target.closest('button')) return;
    if (Date.now() - lastGesture < 400) return;
    if (isZoomed()) {
      const now = Date.now();
      const near = lastTap && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 40;
      if (lastTap && now - lastTap.t < 350 && near) {
        lastTap = null;
        resetZoom(true);
        if (!zoom.wasStraight) vFrame.classList.remove('straight');
      } else {
        lastTap = { t: now, x: e.clientX, y: e.clientY };
      }
      return;
    }
    lastTap = null;
    keepStraight = !vFrame.classList.contains('straight');
    if (keepStraight) straighten();
    else vFrame.classList.remove('straight');
  });

  // Touch: one finger swipes between photos (or moves the photo when zoomed),
  // two fingers zoom. The stage has touch-action: none, so the page itself
  // never zooms or scrolls from here.
  (function gestures() {
    let mode = null;           // 'swipe' | 'pan' | 'pinch'
    let x0 = 0, y0 = 0, dx = 0, horizontal = null;
    let pan = null, pinch = null, pinched = false;

    const dist = (a, b) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    const mid = (a, b) => ({ x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 });

    function startPan(t) {
      mode = 'pan';
      pan = { x: t.clientX, y: t.clientY, zx: zoom.x, zy: zoom.y, fit: clipGeom().fit, moved: false };
    }

    function startPinch(a, b) {
      if (mode === 'swipe') vFrame.style.removeProperty('--dx');
      vFrame.classList.remove('dragging');
      if (!isZoomed()) {
        zoom.wasStraight = vFrame.classList.contains('straight');
        if (!zoom.wasStraight) straighten();
      }
      mode = 'pinch';
      pinched = true;
      const g = clipGeom();
      const m = toLocal(g, mid(a, b).x, mid(a, b).y);
      pinch = {
        d0: dist(a, b) || 1, s0: zoom.s,
        // The point of the photo under the fingers stays under the fingers.
        px: (m.x - zoom.x) / zoom.s, py: (m.y - zoom.y) / zoom.s,
      };
    }

    vStage.addEventListener('touchstart', e => {
      const t = e.touches;
      if (t.length >= 2) { startPinch(t[0], t[1]); return; }
      if (t.length !== 1) return;
      if (isZoomed()) { startPan(t[0]); return; }
      mode = 'swipe';
      horizontal = null;
      x0 = t[0].clientX;
      y0 = t[0].clientY;
      dx = 0;
      vFrame.classList.add('dragging');
    }, { passive: true });

    vStage.addEventListener('touchmove', e => {
      e.preventDefault();
      const t = e.touches;
      if (mode === 'pinch' && t.length >= 2) {
        const g = clipGeom();
        const m = toLocal(g, mid(t[0], t[1]).x, mid(t[0], t[1]).y);
        zoom.s = Math.min(MAX_ZOOM, Math.max(1, pinch.s0 * dist(t[0], t[1]) / pinch.d0));
        zoom.x = m.x - pinch.px * zoom.s;
        zoom.y = m.y - pinch.py * zoom.s;
        applyZoom(false);
      } else if (mode === 'pan' && t.length === 1) {
        if (Math.abs(t[0].clientX - pan.x) > 8 || Math.abs(t[0].clientY - pan.y) > 8) pan.moved = true;
        zoom.x = pan.zx + (t[0].clientX - pan.x) / pan.fit;
        zoom.y = pan.zy + (t[0].clientY - pan.y) / pan.fit;
        applyZoom(false);
      } else if (mode === 'swipe' && t.length === 1) {
        dx = t[0].clientX - x0;
        const dy = t[0].clientY - y0;
        if (horizontal === null && (Math.abs(dx) > 8 || Math.abs(dy) > 8)) horizontal = Math.abs(dx) > Math.abs(dy);
        if (horizontal) vFrame.style.setProperty('--dx', dx + 'px');
      }
    }, { passive: false });

    const end = e => {
      const left = e.touches;
      if (mode === 'pinch' || mode === 'pan') {
        // A plain tap on a zoomed photo must still reach the click handler.
        if (pinched || pan && pan.moved) lastGesture = Date.now();
        if (left.length === 1 && isZoomed()) { startPan(left[0]); return; }
        if (left.length) return;
        if (!isZoomed()) {
          resetZoom(true);
          if (!zoom.wasStraight) vFrame.classList.remove('straight');
        } else if (pinched) {
          loadFullRes();
        }
        mode = null;
        pinched = false;
        pan = null;
        return;
      }
      if (mode === 'swipe') {
        vFrame.classList.remove('dragging');
        if (horizontal) lastGesture = Date.now();
        if (horizontal && Math.abs(dx) > 45) step(dx < 0 ? 1 : -1);
        else vFrame.style.removeProperty('--dx');
      }
      mode = null;
    };
    vStage.addEventListener('touchend', end);
    vStage.addEventListener('touchcancel', end);
  })();

  // iOS Safari ignores user-scalable=no, so stop its page pinch-zoom here.
  // Touch events still reach the map and the viewer, which zoom themselves.
  ['gesturestart', 'gesturechange', 'gestureend'].forEach(ev =>
    document.addEventListener(ev, e => e.preventDefault(), { passive: false }));

  // Tap a long caption to read all of it; it grows up over the photo, then back.
  vCaption.addEventListener('click', () => {
    if (!vCaption.classList.contains('can-expand') && !vCard.classList.contains('expanded')) return;
    vCard.classList.toggle('expanded');
  });

  $('.v-close').addEventListener('click', requestClose);
  $('.v-prev').addEventListener('click', () => step(-1));
  $('.v-next').addEventListener('click', () => step(1));

  // Map pin: close the viewer and show this photo's spot on the trip map.
  $('.v-pin').addEventListener('click', () => {
    const p = state.list[state.viewerIndex];
    if (!p || p.lat == null) return;
    requestClose();
    if (state.mode !== 'map') setMode('map', false);
    requestAnimationFrame(() => {
      map.invalidateSize();
      map.setView([p.lat, p.lng], Math.max(map.getZoom(), 16), { animate: false });
    });
  });

  $('.v-share').addEventListener('click', async () => {
    const p = state.list[state.viewerIndex];
    const url = location.origin + location.pathname + location.search + '#p=' + encodeURIComponent(p.id);
    const title = [p.place, state.trip.title].filter(Boolean).join(' · ');
    try {
      if (navigator.share) { await navigator.share({ title, url }); return; }
      await navigator.clipboard.writeText(url);
      toast('Link copied');
    } catch (e) {
      if (e && e.name === 'AbortError') return;
      prompt('Copy this link:', url);
    }
  });

  document.addEventListener('keydown', e => {
    if (viewer.hidden) return;
    if (e.key === 'Escape') requestClose();
    else if (e.key === 'ArrowLeft') step(-1);
    else if (e.key === 'ArrowRight') step(1);
  });


  // ------------------------------------------------------------------
  // Passcode / retry / resize
  // ------------------------------------------------------------------

  $('.passcode').addEventListener('submit', e => {
    e.preventDefault();
    const v = $('#passcode-input').value.trim();
    if (!v) return;
    store.set(keyName(), v);
    screen.show('Loading photos…', '', { spin: true });
    load();
  });

  // Back-to-top button: appears once the gallery is scrolled past about a screen.
  const toTop = $('#to-top');
  const galleryPane = $('#gallery-pane');
  galleryPane.addEventListener('scroll', () => {
    const show = galleryPane.scrollTop > galleryPane.clientHeight * 0.8;
    if (show !== toTop.classList.contains('show')) {
      toTop.classList.toggle('show', show);
      toTop.tabIndex = show ? 0 : -1;
    }
  }, { passive: true });
  toTop.addEventListener('click', () => {
    const smooth = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    galleryPane.scrollTo({ top: 0, behavior: smooth ? 'smooth' : 'auto' });
  });

  $('.screen-retry').addEventListener('click', () => {
    screen.show('Loading photos…', '', { spin: true });
    load();
  });

  let resizeTimer = null;
  let lastWidth = window.innerWidth;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      map.invalidateSize();
      if (!viewer.hidden) sizeDock();
      // Re-pick image sizes only when the width changes a lot (rotation, desktop resize).
      if (state.trip && Math.abs(window.innerWidth - lastWidth) > 150) {
        lastWidth = window.innerWidth;
        renderGrid();
      }
    }, 150);
  });

  // ------------------------------------------------------------------
  // Start
  // ------------------------------------------------------------------

  setMode(state.mode, false);
  load();
})();
