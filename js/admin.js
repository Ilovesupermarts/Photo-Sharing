/* Family Photo Map: admin page.
 * Every change is checked by the Apps Script against ADMIN_PASSWORD, and
 * written to the photo's Drive Description (place, pin) or the file's app
 * data (hidden). Nothing is deleted from Drive. */
(function () {
  'use strict';

  const CFG = window.PHOTO_MAP_CONFIG || {};
  const params = new URLSearchParams(location.search);
  const DEMO = params.has('demo');
  const PW_KEY = 'pm_admin_pw';

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  const safe = fn => { try { return fn(); } catch (e) { return null; } };

  const state = {
    password: '',
    trips: [],
    trip: null,     // slug
    data: null,     // { trip, photos }
    day: 'all',
    show: 'visible', // hidden photos only appear when filtered for
    selected: new Set(),
  };

  // ------------------------------------------------------------------
  // Helpers
  // ------------------------------------------------------------------

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  const SIZES = [400, 600, 900, 1200, 1600, 2000];
  const dpr = Math.min(window.devicePixelRatio || 1, 3);

  function sizeFor(cssWidth) {
    const want = cssWidth * dpr;
    return SIZES.find(s => s >= want) || SIZES[SIZES.length - 1];
  }

  function thumb(p, w) {
    if (p.src) return p.src;
    return 'https://drive.google.com/thumbnail?id=' + encodeURIComponent(p.id) + '&sz=w' + (w || 400);
  }

  function thumbAlt(p, w) {
    if (p.src) return p.src;
    return 'https://lh3.googleusercontent.com/d/' + encodeURIComponent(p.id) + '=w' + (w || 400);
  }

  function orientation(p) {
    if (!p.w || !p.h) return 'landscape';
    return p.h > p.w * 1.05 ? 'portrait' : 'landscape';
  }

  function parseLocal(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s || '');
    return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null;
  }

  const fmtMonth = new Intl.DateTimeFormat(undefined, { month: 'short', timeZone: 'UTC' });
  const fmtDay = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

  function ordinal(n) {
    const sfx = ['th', 'st', 'nd', 'rd'];
    const v = n % 100;
    return n + (sfx[(v - 20) % 10] || sfx[v] || sfx[0]);
  }

  function dayLabel(date) {
    const d = parseLocal(date);
    const start = parseLocal(state.data && state.data.trip.start);
    if (!d || !start) return 'Date unknown';
    const n = Math.round((d - start) / 864e5) + 1;
    return 'Day ' + n + ' – ' + ordinal(d.getUTCDate()) + ' ' + fmtMonth.format(d) + ' ' + d.getUTCFullYear();
  }

  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => { t.hidden = true; }, 3200);
  }

  function busy(on, text) {
    $('#busy').hidden = !on;
    $('#busy-text').textContent = text || 'Working…';
  }

  // ------------------------------------------------------------------
  // API. POST with a text/plain body, so the browser sends it without a
  // CORS preflight (Apps Script can't answer one).
  // ------------------------------------------------------------------

  async function api(action, extra) {
    if (DEMO) return demoApi(action, extra || {});
    const body = Object.assign({ action: action, password: state.password, trip: state.trip }, extra || {});
    let res;
    try {
      res = await fetch(CFG.apiUrl, { method: 'POST', body: JSON.stringify(body) });
    } catch (e) {
      const err = new Error('No connection.');
      err.network = true; // saving waits and tries again
      throw err;
    }
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch (e) {
      throw new Error('The Apps Script didn’t answer with data. Deploy a new version of the updated script.');
    }
    if (data.error) {
      const msgs = {
        bad_password: 'Wrong password.',
        admin_disabled: 'Admin is switched off. Set ADMIN_PASSWORD in the Apps Script, then deploy a new version.',
        not_found: 'That trip isn’t in the script’s TRIPS list.',
        bad_coordinates: 'Those coordinates aren’t valid.',
        bad_action: 'The Apps Script is out of date. Paste the latest App.gs and deploy a new version.',
      };
      const err = new Error(msgs[data.error] || ('Server error: ' + (data.message || data.error)));
      err.code = data.error;
      throw err;
    }
    return data;
  }

  // ------------------------------------------------------------------
  // Sign in
  // ------------------------------------------------------------------

  async function signIn(pw, remember) {
    state.password = pw;
    const err = $('.a-login .a-error');
    err.hidden = true;
    busy(true, 'Signing in…');
    try {
      const r = await api('trips');
      state.trips = r.trips || [];
      if (remember) safe(() => localStorage.setItem(PW_KEY, pw));
      else safe(() => sessionStorage.setItem(PW_KEY, pw));
      $('#login').hidden = true;
      $('#main').hidden = false;
      renderTrips();
      await loadTrip(params.get('trip') && state.trips.some(t => t.slug === params.get('trip'))
        ? params.get('trip') : (state.trips[0] && state.trips[0].slug));
    } catch (e) {
      if (!e.network) { // keep a remembered password when it's only the connection
        safe(() => localStorage.removeItem(PW_KEY));
        safe(() => sessionStorage.removeItem(PW_KEY));
      }
      $('#login').hidden = false;
      $('#main').hidden = true;
      err.textContent = e.message;
      err.hidden = false;
    } finally {
      busy(false);
    }
  }

  $('.a-login form').addEventListener('submit', e => {
    e.preventDefault();
    signIn($('#pw').value, $('#remember').checked);
  });

  // ------------------------------------------------------------------
  // Trip, filters, grid
  // ------------------------------------------------------------------

  function renderTrips() {
    $('#trip-select').innerHTML = state.trips.map(t =>
      '<option value="' + esc(t.slug) + '">' + esc(t.title || t.slug) + '</option>').join('');
  }

  $('#trip-select').addEventListener('change', e => loadTrip(e.target.value));

  async function loadTrip(slug, keepView) {
    if (!slug) return;
    state.trip = slug;
    $('#trip-select').value = slug;
    if (!keepView) { state.day = 'all'; state.selected.clear(); }
    const base = location.pathname.replace(/admin\.html$/, '');
    $('#site-link').href = base + '?trip=' + encodeURIComponent(slug) + (DEMO ? '&demo=1' : '');
    busy(true, 'Loading photos…');
    try {
      state.data = await api('list');
      const opt = $('#trip-select option[value="' + CSS.escape(slug) + '"]');
      if (opt && state.data.trip.title) opt.textContent = state.data.trip.title;
      applyQueued();
      renderDays();
      render();
      renderSaveBar();
      runQueue();
    } catch (e) {
      toast(e.message);
    } finally {
      busy(false);
    }
  }

  function renderDays() {
    const dates = Array.from(new Set(state.data.photos.map(p => p.date).filter(Boolean))).sort();
    if (state.day !== 'all' && dates.indexOf(state.day) === -1) state.day = 'all';
    $('#day-select').innerHTML = '<option value="all">All days</option>' +
      dates.map(d => '<option value="' + esc(d) + '">' + esc(dayLabel(d)) + '</option>').join('');
    $('#day-select').value = state.day;
  }

  $('#day-select').addEventListener('change', e => { state.day = e.target.value; render(); });
  // Switching the Show menu keeps only the selected photos that are still in
  // view, so the selection always matches what's on screen.
  $('#show-select').addEventListener('change', e => {
    state.show = e.target.value;
    const inView = new Set(shownAllDays().map(p => p.id));
    Array.from(state.selected).forEach(id => { if (!inView.has(id)) state.selected.delete(id); });
    render();
  });

  /** Photos matching the Show menu, on any day. */
  function shownAllDays() {
    const day = state.day;
    state.day = 'all';
    try { return shown(); } finally { state.day = day; }
  }

  function shown() {
    return state.data.photos.filter(p => {
      if (state.day !== 'all' && p.date !== state.day) return false;
      if (state.show === 'visible') return !p.hidden;
      if (state.show === 'hidden') return p.hidden;
      if (state.show === 'nopin') return !p.hidden && p.lat == null;
      return true; // 'all', including hidden
    });
  }

  function render() {
    const list = shown();
    const all = state.data.photos;
    const hiddenCount = all.filter(p => p.hidden).length;
    $('#summary').textContent = list.length + ' shown · ' + all.length + ' total' +
      (hiddenCount ? ' · ' + hiddenCount + ' hidden' : '');

    // Same layout as the family site: landscape full width (3:2), portrait
    // pairs (3:4 each), a lone portrait full width (4:5), panoramas less cropped.
    const grid = $('#a-grid');
    const width = grid.clientWidth || window.innerWidth;
    const full = sizeFor(width);
    const half = sizeFor(width / 2);
    const showDays = state.day === 'all';
    const frag = document.createDocumentFragment();

    const tile = (p, cls, w) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'tile a-tile ' + cls + (p.hidden ? ' is-hidden' : '') + (state.selected.has(p.id) ? ' is-selected' : '');
      b.dataset.id = p.id;
      const badges = [];
      if (p.hidden) badges.push('<span class="a-badge b-hidden">Hidden</span>');
      if (p.lat == null) badges.push('<span class="a-badge b-nopin">No pin</span>');
      else if (p.gps === 'manual') badges.push('<span class="a-badge b-typed">Typed pin</span>');
      if (save.pending.has(p.id)) badges.push('<span class="a-badge b-saving">Saving…</span>');
      b.innerHTML = '<img alt="" loading="lazy" decoding="async" draggable="false">' +
        '<span class="a-mark"></span>' +
        '<span class="a-badges">' + badges.join('') + '</span>' +
        '<div class="ov"><span class="t-place">' + esc(p.place || p.name) + '</span>' +
        (p.caption ? '<span class="t-cap">' + esc(p.caption) + '</span>' : '') + '</div>';
      b.setAttribute('aria-pressed', String(state.selected.has(p.id)));
      b.setAttribute('aria-label', (p.place || p.name) + (p.hidden ? ', hidden' : ''));
      const img = b.querySelector('img');
      img.onload = () => img.classList.add('loaded');
      img.onerror = () => { img.onerror = null; img.src = thumbAlt(p, w); };
      img.src = thumb(p, w);
      if (p.w && p.h && cls === '' && p.w / p.h > 2) {
        b.style.aspectRatio = Math.min(p.w / p.h, 2.4).toFixed(3);
      }
      return b;
    };

    let prevDate;
    let i = 0;
    while (i < list.length) {
      const p = list[i];
      if (showDays && (i === 0 || p.date !== prevDate)) {
        const h = document.createElement('div');
        h.className = 'day-head';
        const d = parseLocal(p.date);
        h.innerHTML = d
          ? '<strong>' + esc(dayLabel(p.date).split(' – ')[0]) + '</strong><span>' + esc(fmtDay.format(d)) + '</span>'
          : '<strong>Date unknown</strong>';
        const sel = document.createElement('button');
        sel.type = 'button';
        sel.className = 'a-text-btn a-day-sel';
        sel.dataset.date = p.date || '';
        h.appendChild(sel);
        frag.appendChild(h);
        prevDate = p.date;
      }
      const next = list[i + 1];
      if (orientation(p) === 'portrait') {
        if (next && orientation(next) === 'portrait' && (!showDays || next.date === p.date)) {
          const row = document.createElement('div');
          row.className = 'row';
          row.appendChild(tile(p, 'r-portrait', half));
          row.appendChild(tile(next, 'r-portrait', half));
          frag.appendChild(row);
          i += 2;
          continue;
        }
        frag.appendChild(tile(p, 'r-solo', full));
      } else {
        frag.appendChild(tile(p, '', full));
      }
      i++;
    }
    grid.replaceChildren(frag);
    $('#a-empty').hidden = list.length > 0;

    syncSelection();
  }

  // ------------------------------------------------------------------
  // Selecting
  //  - tap the circle (or, once something is selected, the photo)
  //  - press and hold a photo, then drag: selects every photo in between,
  //    scrolling when you reach the top or bottom of the screen
  //  - press and hold a photo while others are selected: selects the run
  //    from the last photo you tapped to this one
  //  - on a computer: click and drag, or shift-click for a run
  //  - "Select day" on each day heading
  // ------------------------------------------------------------------

  let anchorId = null;     // last photo tapped: one end of a run
  let suppressUntil = 0;   // ignore the click that follows a hold or drag

  function dayIds(date) {
    return shown().filter(p => (p.date || '') === date).map(p => p.id);
  }

  function syncSelection() {
    $$('#a-grid .a-tile').forEach(t => {
      const on = state.selected.has(t.dataset.id);
      t.classList.toggle('is-selected', on);
      t.setAttribute('aria-pressed', String(on));
    });
    const list = shown();
    $('#select-all').textContent = list.length && list.every(p => state.selected.has(p.id)) ? 'Select none' : 'Select all';
    $$('#a-grid .a-day-sel').forEach(b => {
      const ids = dayIds(b.dataset.date);
      b.textContent = ids.length && ids.every(id => state.selected.has(id)) ? 'Deselect day' : 'Select day';
    });
    renderBar();
  }

  /** Ids from one photo to another, inclusive, in the order shown. */
  function rangeIds(fromId, toId) {
    const ids = shown().map(p => p.id);
    let a = ids.indexOf(fromId);
    let b = ids.indexOf(toId);
    if (b === -1) return [];
    if (a === -1) return [toId];
    if (a > b) [a, b] = [b, a];
    return ids.slice(a, b + 1);
  }

  function toggleSelect(id) {
    if (state.selected.has(id)) state.selected.delete(id); else state.selected.add(id);
    anchorId = id;
    syncSelection();
  }

  $('#a-grid').addEventListener('click', e => {
    if (Date.now() < suppressUntil) { e.preventDefault(); return; }
    const day = e.target.closest('.a-day-sel');
    if (day) {
      const ids = dayIds(day.dataset.date);
      const all = ids.every(id => state.selected.has(id));
      ids.forEach(id => { if (all) state.selected.delete(id); else state.selected.add(id); });
      syncSelection();
      return;
    }
    const t = e.target.closest('.a-tile');
    if (!t) return;
    const id = t.dataset.id;
    if (e.shiftKey && anchorId) {
      rangeIds(anchorId, id).forEach(x => state.selected.add(x));
      anchorId = id;
      syncSelection();
      return;
    }
    if (!e.target.closest('.a-mark') && state.selected.size === 0 && !e.shiftKey) {
      openPreview(id);
      return;
    }
    toggleSelect(id);
  });

  // No long-press menu or image drag on the photos.
  $('#a-grid').addEventListener('contextmenu', e => { if (e.target.closest('.a-tile')) e.preventDefault(); });
  $('#a-grid').addEventListener('dragstart', e => e.preventDefault());

  const HOLD_MS = 450;
  const drag = { active: false, timer: 0, raf: 0, startId: null, lastId: null, add: true, base: null, x: 0, y: 0, x0: 0, y0: 0 };

  function tileAt(x, y) {
    const el = document.elementFromPoint(x, y);
    return el && el.closest('#a-grid .a-tile');
  }

  /** fromHold: a touch hold, which may extend a run from the last photo tapped. */
  function beginDrag(id, fromHold) {
    drag.active = true;
    drag.base = new Set(state.selected);
    drag.lastId = null;
    if (fromHold && anchorId && anchorId !== id && state.selected.size && !state.selected.has(id)) {
      drag.startId = anchorId;
      drag.add = true;
    } else {
      drag.startId = id;
      drag.add = !state.selected.has(id);
    }
    document.body.classList.add('a-dragging');
    if (navigator.vibrate) safe(() => navigator.vibrate(15));
    extendDrag(id);
    drag.raf = requestAnimationFrame(autoScroll);
  }

  function extendDrag(id) {
    if (!id || id === drag.lastId) return;
    drag.lastId = id;
    state.selected.clear();
    drag.base.forEach(x => state.selected.add(x));
    rangeIds(drag.startId, id).forEach(x => { if (drag.add) state.selected.add(x); else state.selected.delete(x); });
    syncSelection();
  }

  function endDrag() {
    clearTimeout(drag.timer);
    if (!drag.active) return;
    drag.active = false;
    cancelAnimationFrame(drag.raf);
    anchorId = drag.lastId || drag.startId;
    suppressUntil = Date.now() + 500;
    document.body.classList.remove('a-dragging');
  }

  function scroller() {
    const b = document.body;
    return b.scrollHeight > b.clientHeight + 1 && getComputedStyle(b).overflowY !== 'visible'
      ? b : (document.scrollingElement || document.documentElement);
  }

  // Scroll while the finger or mouse is near the top or bottom edge.
  function autoScroll() {
    if (!drag.active) return;
    const edge = 70;
    const top = $('.a-head').getBoundingClientRect().bottom;
    const bottom = $('#bar').hidden ? window.innerHeight : $('#bar').getBoundingClientRect().top;
    let v = 0;
    if (drag.y < top + edge) v = -Math.ceil((top + edge - drag.y) / 4);
    else if (drag.y > bottom - edge) v = Math.ceil((drag.y - (bottom - edge)) / 4);
    if (v) {
      scroller().scrollBy(0, Math.max(-30, Math.min(30, v)));
      const t = tileAt(drag.x, Math.max(top + 1, Math.min(bottom - 1, drag.y)));
      if (t) extendDrag(t.dataset.id);
    }
    drag.raf = requestAnimationFrame(autoScroll);
  }

  // Touch: hold, then drag.
  const grid = $('#a-grid');
  grid.addEventListener('touchstart', e => {
    clearTimeout(drag.timer);
    if (e.touches.length !== 1) return;
    const t = e.target.closest('.a-tile');
    if (!t) return;
    const touch = e.touches[0];
    drag.x0 = drag.x = touch.clientX;
    drag.y0 = drag.y = touch.clientY;
    drag.timer = setTimeout(() => beginDrag(t.dataset.id, true), HOLD_MS);
  }, { passive: true });

  grid.addEventListener('touchmove', e => {
    const touch = e.touches[0];
    if (!drag.active) {
      if (touch && Math.hypot(touch.clientX - drag.x0, touch.clientY - drag.y0) > 10) clearTimeout(drag.timer);
      return;
    }
    e.preventDefault(); // drag selects instead of scrolling
    drag.x = touch.clientX;
    drag.y = touch.clientY;
    const t = tileAt(drag.x, drag.y);
    if (t) extendDrag(t.dataset.id);
  }, { passive: false });

  grid.addEventListener('touchend', e => {
    if (drag.active && e.cancelable) e.preventDefault(); // no click after a hold
    endDrag();
  });
  grid.addEventListener('touchcancel', endDrag);

  // Mouse: press on a photo and drag onto another.
  let mouseDown = null;
  grid.addEventListener('mousedown', e => {
    if (e.button !== 0 || e.shiftKey) return;
    const t = e.target.closest('.a-tile');
    if (!t) return;
    mouseDown = { id: t.dataset.id, x: e.clientX, y: e.clientY };
  });
  window.addEventListener('mousemove', e => {
    if (!mouseDown) return;
    drag.x = e.clientX;
    drag.y = e.clientY;
    if (!drag.active) {
      if (Math.hypot(e.clientX - mouseDown.x, e.clientY - mouseDown.y) < 8) return;
      beginDrag(mouseDown.id, false);
    }
    const t = tileAt(e.clientX, e.clientY);
    if (t) extendDrag(t.dataset.id);
  });
  window.addEventListener('mouseup', () => { mouseDown = null; endDrag(); });

  $('#select-all').addEventListener('click', () => {
    const list = shown();
    const allSelected = list.every(p => state.selected.has(p.id));
    list.forEach(p => { if (allSelected) state.selected.delete(p.id); else state.selected.add(p.id); });
    syncSelection();
  });

  // Copy pin: the selected photos with no pin take the location of the one
  // selected photo that has one (and its typed place name, if it has one).
  $('#copy-pin').addEventListener('click', async () => {
    const sel = selectedPhotos();
    const targets = sel.filter(p => p.lat == null);
    const sources = sel.filter(p => p.lat != null);
    const key = p => p.lat.toFixed(5) + ',' + p.lng.toFixed(5);
    const pins = new Set(sources.map(key));
    if (!targets.length) { toast('Select some photos marked “No pin” too.'); return; }
    if (!sources.length) { toast('Also select one photo that has a location to copy.'); return; }
    if (pins.size > 1) {
      toast('Select just one photo with a location (' + sources.length + ' are selected).');
      return;
    }
    const src = sources[0];
    const name = src.place || src.name;
    const n = targets.length;
    if (!confirm('Give ' + n + (n === 1 ? ' photo' : ' photos') + ' with no pin the location of “' + name + '”?')) return;
    const changes = { pin: { mode: 'set', lat: src.lat, lng: src.lng }, place: { mode: 'keep' } };
    if (src.typedPlace) changes.place = { mode: 'set', value: src.typedPlace };
    state.selected.clear();
    anchorId = null;
    update(changes, 'Pin copied to', targets.map(p => p.id));
  });

  function selectedPhotos() {
    return state.data.photos.filter(p => state.selected.has(p.id));
  }

  function renderBar() {
    const sel = selectedPhotos();
    $('#bar').hidden = sel.length === 0;
    $('#sel-count').textContent = sel.length + (sel.length === 1 ? ' photo selected' : ' photos selected');
    // When everything selected is hidden, Delete takes the place of Hide.
    const allHidden = sel.length > 0 && sel.every(p => p.hidden);
    $('#hide').hidden = allHidden;
    $('#delete').hidden = !allHidden;
    $('#hide').disabled = !sel.some(p => !p.hidden);
    $('#unhide').disabled = !sel.some(p => p.hidden);
    $('#copy-pin').disabled = !(sel.some(p => p.lat == null) && sel.some(p => p.lat != null));
  }

  $('#clear-sel').addEventListener('click', () => { state.selected.clear(); anchorId = null; syncSelection(); });

  // ------------------------------------------------------------------
  // Hide / unhide
  // ------------------------------------------------------------------

  // ------------------------------------------------------------------
  // Saving runs in the background. A change shows on the photos at once
  // and the selection clears, so you can carry on selecting; the photos are
  // sent to the script in small batches, one batch at a time, with a
  // progress bar in the header. When everything is saved the trip is
  // reloaded quietly, so place names looked up from new pins appear.
  // ------------------------------------------------------------------

  const BATCH = 10;
  const save = { queue: [], running: false, total: 0, done: 0, failed: [], pending: new Set(), texts: [], offline: false, retry: 0 };

  // The queue is kept on this device, so changes made offline, or still
  // waiting when the page is closed, are sent the next time it's online.
  const QUEUE_KEY = DEMO ? 'pm_admin_queue_demo' : 'pm_admin_queue';

  function persistQueue() {
    safe(() => {
      if (save.queue.length) localStorage.setItem(QUEUE_KEY, JSON.stringify(save.queue));
      else localStorage.removeItem(QUEUE_KEY);
    });
  }

  (function restoreQueue() {
    const jobs = safe(() => JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]'));
    if (!Array.isArray(jobs)) return;
    jobs.forEach(j => {
      if (j && j.trip && Array.isArray(j.ids) && (j.action === 'update' || j.action === 'trash')) {
        save.queue.push(j);
        save.total += j.ids.length;
      }
    });
  })();

  /** After a trip loads, shows the changes still waiting to be sent. */
  function applyQueued() {
    const jobs = save.queue.filter(j => j.trip === state.trip);
    if (!jobs.length) return;
    const byId = new Map(state.data.photos.map(p => [p.id, p]));
    const gone = new Set();
    jobs.forEach(j => j.ids.forEach(id => {
      if (j.action === 'trash') gone.add(id);
      else if (byId.has(id)) { applyLocal(byId.get(id), j.changes || {}); save.pending.add(id); }
    }));
    if (gone.size) state.data.photos = state.data.photos.filter(p => !gone.has(p.id));
  }

  function goOffline() {
    save.offline = true;
    renderSaveBar();
    clearTimeout(save.retry);
    save.retry = setTimeout(runQueue, 30000); // in case the online event never comes
  }

  window.addEventListener('online', () => { if (save.queue.length) runQueue(); });

  /** Shows the change on the photo straight away (the reload confirms it). */
  function applyLocal(p, changes) {
    if (changes.hide === true || changes.hide === false) p.hidden = changes.hide;
    const place = changes.place || {};
    if (place.mode === 'set') { p.place = place.value; p.typedPlace = place.value; }
    if (place.mode === 'clear') { p.typedPlace = ''; p.place = p.autoPlace || ''; }
    const pin = changes.pin || {};
    if (pin.mode === 'set') { p.lat = pin.lat; p.lng = pin.lng; p.gps = 'manual'; }
    if (pin.mode === 'clear' && p.gps === 'manual') {
      p.lat = p.exifLat != null ? p.exifLat : null;
      p.lng = p.exifLng != null ? p.exifLng : null;
      p.gps = p.lat != null ? 'exif' : null;
    }
  }

  /** Queues changes for the selection, or for onlyIds (keeping the selection). */
  function update(changes, doneText, onlyIds) {
    const ids = onlyIds || Array.from(state.selected);
    if (!ids.length) return false;
    const byId = new Map(state.data.photos.map(p => [p.id, p]));
    ids.forEach(id => { const p = byId.get(id); if (p) applyLocal(p, changes); save.pending.add(id); });
    if (!onlyIds) { state.selected.clear(); anchorId = null; }
    for (let i = 0; i < ids.length; i += BATCH) {
      save.queue.push({ action: 'update', trip: state.trip, ids: ids.slice(i, i + BATCH), changes: changes });
    }
    persistQueue();
    save.total += ids.length;
    save.texts.push({ text: doneText, n: ids.length });
    render();
    renderSaveBar();
    runQueue();
    return true;
  }

  /** Moves hidden photos to the Drive bin; they leave the page at once. */
  function trashPhotos(ids) {
    const gone = new Set(ids);
    state.data.photos = state.data.photos.filter(p => !gone.has(p.id));
    ids.forEach(id => state.selected.delete(id));
    anchorId = null;
    for (let i = 0; i < ids.length; i += BATCH) {
      save.queue.push({ action: 'trash', trip: state.trip, ids: ids.slice(i, i + BATCH), changes: {} });
    }
    persistQueue();
    save.total += ids.length;
    save.texts.push({ text: 'Moved to the Drive bin:', n: ids.length });
    renderDays();
    render();
    renderSaveBar();
    runQueue();
  }

  async function runQueue() {
    if (save.running || !state.password || !save.queue.length) return;
    clearTimeout(save.retry);
    save.running = true;
    while (save.queue.length) {
      if (navigator.onLine === false) { save.running = false; goOffline(); return; }
      const job = save.queue[0];
      try {
        const r = await api(job.action, Object.assign({ trip: job.trip, ids: job.ids }, job.changes));
        (r.failed || []).forEach(f => save.failed.push(f));
      } catch (e) {
        if (e.network) { save.running = false; goOffline(); return; } // keep the job, try later
        job.ids.forEach(id => save.failed.push({ id: id, error: e.message }));
      }
      save.offline = false;
      save.queue.shift();
      persistQueue();
      save.done += job.ids.length;
      renderSaveBar();
    }
    save.running = false;
    finishSaving();
  }

  async function finishSaving() {
    const failed = save.failed;
    const texts = save.texts;
    const saved = save.total - failed.length;
    Object.assign(save, { total: 0, done: 0, failed: [], texts: [] });

    let msg;
    if (failed.length) {
      msg = 'Saved ' + saved + ', ' + failed.length + (failed.length === 1 ? ' photo' : ' photos') +
        ' failed: ' + failed[0].error;
    } else if (texts.length === 1) {
      msg = texts[0].text + ' ' + texts[0].n + (texts[0].n === 1 ? ' photo.' : ' photos.');
    } else {
      msg = 'Saved ' + saved + (saved === 1 ? ' photo.' : ' photos.');
    }

    // Reload quietly; skip it if more changes were queued in the meantime.
    try {
      const data = await api('list');
      if (!save.running && !save.queue.length && data && data.photos && state.data &&
          data.trip && state.data.trip && data.trip.slug === state.data.trip.slug) {
        state.data = data;
        renderDays();
      }
    } catch (e) { /* keep what's on screen */ }
    if (!save.running && !save.queue.length) save.pending.clear();
    render();
    renderSaveBar();
    if (pv.open) {
      const id = (pv.list[pv.i] || {}).id;
      pv.list = shown();
      const i = pv.list.findIndex(x => x.id === id);
      if (i >= 0) { pv.i = i; showPreview(); }
    }
    toast(msg);
  }

  function renderSaveBar() {
    const busyNow = save.total > 0;
    $('#savebar').hidden = !busyNow;
    if (!busyNow) return;
    $('#savebar').classList.toggle('is-offline', save.offline);
    if (save.offline) {
      const left = save.total - save.done;
      $('#savebar .sb-fill').style.width = Math.round(save.done / save.total * 100) + '%';
      $('#savebar .sb-text').textContent = 'Offline · ' + left + (left === 1 ? ' photo' : ' photos') +
        ' waiting. They’ll save when you’re back online.';
      return;
    }
    const pct = save.total ? Math.max(4, Math.round(save.done / save.total * 100)) : 0;
    $('#savebar .sb-fill').style.width = pct + '%';
    $('#savebar .sb-text').textContent = 'Saving… ' + save.done + ' of ' + save.total + ' done';
  }


  $('#hide').addEventListener('click', () => update({ hide: true }, 'Hidden'));
  $('#unhide').addEventListener('click', () => update({ hide: false }, 'Back on the site:'));

  $('#delete').addEventListener('click', () => {
    const ids = selectedPhotos().filter(p => p.hidden).map(p => p.id);
    if (!ids.length) return;
    const n = ids.length;
    const what = n === 1 ? 'this hidden photo' : 'these ' + n + ' hidden photos';
    if (!confirm('Delete ' + what + '?\n\nThey move to the Google Drive bin, where you can restore them for 30 days.')) return;
    trashPhotos(ids);
  });

  // ------------------------------------------------------------------
  // Full-screen preview: swipe between photos, tap to zoom
  // ------------------------------------------------------------------

  const pv = { open: false, pushed: false, list: [], i: 0, token: 0, zoomed: false, lastTouch: 0 };
  const pvStage = $('.pv-stage');
  const pvImg = $('.pv-img');
  const fmtFull = new Intl.DateTimeFormat(undefined, {
    day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'UTC',
  });

  function bigUrl(p) {
    if (p.src) return p.src;
    return 'https://drive.google.com/thumbnail?id=' + encodeURIComponent(p.id) + '&sz=w2000';
  }

  function bigUrlAlt(p) {
    if (p.src) return p.src;
    return 'https://lh3.googleusercontent.com/d/' + encodeURIComponent(p.id) + '=w2000';
  }

  function openPreview(id) {
    pv.list = shown();
    pv.i = pv.list.findIndex(p => p.id === id);
    if (pv.i < 0) return;
    $('#preview').hidden = false;
    document.body.classList.add('pv-open');
    if (!pv.open) {
      history.pushState({ preview: true }, ''); // Back closes the preview
      pv.pushed = true;
    }
    pv.open = true;
    showPreview();
  }

  function closePreview(fromBack) {
    if (!pv.open) return;
    pv.open = false;
    setZoom(false);
    $('#preview').hidden = true;
    document.body.classList.remove('pv-open');
    if (!fromBack && pv.pushed) { pv.pushed = false; history.back(); }
    const t = $('.a-tile[data-id="' + CSS.escape((pv.list[pv.i] || {}).id || '') + '"]');
    if (t) t.scrollIntoView({ block: 'nearest' });
  }

  window.addEventListener('popstate', () => {
    if (pv.open) { pv.pushed = false; closePreview(true); }
  });

  function showPreview() {
    const p = pv.list[pv.i];
    if (!p) { closePreview(); return; }
    const token = ++pv.token;
    setZoom(false);

    $('.pv-count').textContent = (pv.i + 1) + ' / ' + pv.list.length;
    $('.pv-prev').disabled = pv.i === 0;
    $('.pv-next').disabled = pv.i === pv.list.length - 1;
    $('.pv-place').textContent = p.place || 'No place name';
    const d = p.takenAt ? new Date(Date.UTC(+p.takenAt.slice(0, 4), +p.takenAt.slice(5, 7) - 1,
      +p.takenAt.slice(8, 10), +p.takenAt.slice(11, 13), +p.takenAt.slice(14, 16))) : null;
    $('.pv-date').textContent = d ? fmtFull.format(d) : 'Date unknown';
    const meta = [p.name];
    if (p.hidden) meta.push('Hidden from the site');
    if (p.lat == null) meta.push('No location');
    else if (p.gps === 'manual') meta.push('Typed pin');
    $('.pv-meta').textContent = meta.join(' · ');
    $('.pv-meta').classList.toggle('is-hidden', !!p.hidden);
    $('.pv-caption').textContent = p.caption || '';
    $('.pv-hide').textContent = p.hidden ? 'Put back on site' : 'Hide from site';
    $('.pv-hide').classList.toggle('a-primary', !p.hidden);
    $('.pv-hide').classList.toggle('a-secondary', !!p.hidden);
    updatePreviewSelect();

    // Small copy first (already loaded in the grid), then the large one.
    pvImg.style.transform = '';
    pvImg.src = thumb(p);
    const hi = new Image();
    hi.onload = () => { if (token === pv.token) pvImg.src = hi.src; };
    hi.onerror = () => {
      const alt = new Image();
      alt.onload = () => { if (token === pv.token) pvImg.src = alt.src; };
      alt.src = bigUrlAlt(p);
    };
    hi.src = bigUrl(p);
    [pv.i - 1, pv.i + 1].forEach(j => {
      if (pv.list[j]) { const im = new Image(); im.src = bigUrl(pv.list[j]); }
    });
  }

  function updatePreviewSelect() {
    const p = pv.list[pv.i];
    const on = !!p && state.selected.has(p.id);
    $('.pv-select').textContent = on ? 'Selected ✓' : 'Select';
    $('.pv-select').classList.toggle('is-on', on);
  }

  function stepPreview(delta) {
    const j = pv.i + delta;
    if (j < 0 || j >= pv.list.length) { pvImg.style.transform = ''; return; }
    pv.i = j;
    showPreview();
  }

  // Tap to zoom in on that spot; tap again to fit the screen.
  function setZoom(on, x, y) {
    pv.zoomed = on;
    pvStage.classList.toggle('zoomed', on);
    if (!on) {
      pvImg.style.width = '';
      pvImg.style.height = '';
      pvImg.style.margin = '';
      return;
    }
    const W = pvStage.clientWidth;
    const H = pvStage.clientHeight;
    const r = (pvImg.naturalWidth || 3) / (pvImg.naturalHeight || 2);
    const dispW = Math.min(W, H * r);
    const dispH = dispW / r;
    const fx = Math.min(1, Math.max(0, (x - (W - dispW) / 2) / dispW));
    const fy = Math.min(1, Math.max(0, (y - (H - dispH) / 2) / dispH));
    const zw = dispW * 2.5;
    const zh = dispH * 2.5;
    pvImg.style.width = zw + 'px';
    pvImg.style.height = zh + 'px';
    pvImg.style.margin = Math.max(0, (H - zh) / 2) + 'px ' + Math.max(0, (W - zw) / 2) + 'px';
    pvStage.scrollLeft = fx * zw - W / 2;
    pvStage.scrollTop = fy * zh - H / 2;
  }

  function toggleZoomAt(clientX, clientY) {
    const rect = pvStage.getBoundingClientRect();
    if (pv.zoomed) setZoom(false);
    else setZoom(true, clientX - rect.left, clientY - rect.top);
  }

  // Mouse clicks (desktop). Touch taps are handled below, and the click a
  // touch produces afterwards is ignored.
  pvStage.addEventListener('click', e => {
    if (Date.now() - pv.lastTouch < 600) return;
    toggleZoomAt(e.clientX, e.clientY);
  });

  (function touch() {
    let x0 = 0, y0 = 0, dx = 0, dy = 0, t0 = 0, active = false, multi = false, horizontal = null;
    pvStage.addEventListener('touchstart', e => {
      if (e.touches.length !== 1) { multi = true; return; }
      active = true;
      multi = false;
      horizontal = null;
      x0 = e.touches[0].clientX;
      y0 = e.touches[0].clientY;
      dx = 0; dy = 0;
      t0 = Date.now();
      if (!pv.zoomed) pvImg.classList.add('dragging');
    }, { passive: true });
    pvStage.addEventListener('touchmove', e => {
      if (!active || e.touches.length !== 1) { multi = true; return; }
      dx = e.touches[0].clientX - x0;
      dy = e.touches[0].clientY - y0;
      if (horizontal === null && (Math.abs(dx) > 8 || Math.abs(dy) > 8)) horizontal = Math.abs(dx) > Math.abs(dy);
      // While zoomed, dragging scrolls around the photo instead of swiping.
      if (horizontal && !pv.zoomed) pvImg.style.transform = 'translateX(' + dx + 'px)';
    }, { passive: true });
    const end = () => {
      if (!active) return;
      active = false;
      pv.lastTouch = Date.now();
      pvImg.classList.remove('dragging');
      const moved = Math.abs(dx) > 10 || Math.abs(dy) > 10;
      if (!multi && !moved && Date.now() - t0 < 400) {
        toggleZoomAt(x0, y0); // a tap
      } else if (!pv.zoomed && horizontal && !multi && Math.abs(dx) > 50) {
        stepPreview(dx < 0 ? 1 : -1);
      } else {
        pvImg.style.transform = '';
      }
    };
    pvStage.addEventListener('touchend', end);
    pvStage.addEventListener('touchcancel', () => { active = false; pvImg.style.transform = ''; pvImg.classList.remove('dragging'); });
  })();

  $('.pv-close').addEventListener('click', () => closePreview());
  $('.pv-prev').addEventListener('click', () => stepPreview(-1));
  $('.pv-next').addEventListener('click', () => stepPreview(1));
  document.addEventListener('keydown', e => {
    if (!pv.open) return;
    if (e.key === 'Escape') closePreview();
    else if (e.key === 'ArrowLeft') stepPreview(-1);
    else if (e.key === 'ArrowRight') stepPreview(1);
  });

  $('.pv-select').addEventListener('click', () => {
    const p = pv.list[pv.i];
    if (!p) return;
    toggleSelect(p.id);
    updatePreviewSelect();
  });

  $('.pv-hide').addEventListener('click', async () => {
    const p = pv.list[pv.i];
    if (!p) return;
    const ok = update({ hide: !p.hidden }, p.hidden ? 'Back on the site:' : 'Hidden', [p.id]);
    if (!ok || !pv.open) return;
    // Reload the list; if the photo dropped out of the current filter, show the next one.
    pv.list = shown();
    const i = pv.list.findIndex(x => x.id === p.id);
    pv.i = i >= 0 ? i : Math.min(pv.i, pv.list.length - 1);
    if (pv.i < 0) closePreview(); else showPreview();
  });

  // ------------------------------------------------------------------
  // Edit location sheet
  // ------------------------------------------------------------------

  let pickMap = null;
  let pickMarker = null;
  let refLayer = null;

  function radio(name) {
    const r = $('input[name="' + name + '"]:checked');
    return r ? r.value : 'keep';
  }

  function parseCoords(s) {
    const bits = String(s || '').replace('@', '').split(',');
    if (bits.length !== 2) return null;
    const lat = parseFloat(bits[0]);
    const lng = parseFloat(bits[1]);
    if (!isFinite(lat) || !isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
    return { lat: lat, lng: lng };
  }

  function syncSheet() {
    $('#place-input').disabled = radio('place') !== 'set';
    const pinOn = radio('pin') === 'set';
    $('#pin-box').classList.toggle('is-off', !pinOn);
    if (pinOn && pickMap) setTimeout(() => pickMap.invalidateSize(), 50);
  }

  $$('#sheet input[type="radio"]').forEach(r => r.addEventListener('change', () => {
    syncSheet();
    if (r.name === 'place' && r.value === 'set') $('#place-input').focus();
  }));

  function setPick(lat, lng, fromInput) {
    if (!pickMarker) {
      pickMarker = L.marker([lat, lng], {
        icon: L.divIcon({ html: '<span class="pin"></span>', className: 'pin-icon pin-manual', iconSize: [30, 40], iconAnchor: [15, 36] }),
      }).addTo(pickMap);
    } else {
      pickMarker.setLatLng([lat, lng]);
    }
    if (!fromInput) $('#coords-input').value = lat.toFixed(6) + ', ' + lng.toFixed(6);
  }

  function openSheet() {
    const sel = selectedPhotos();
    if (!sel.length) return;
    $('#sheet-title').textContent = 'Edit location of ' + sel.length + (sel.length === 1 ? ' photo' : ' photos');
    $$('#sheet input[value="keep"]').forEach(r => { r.checked = true; });
    const places = Array.from(new Set(sel.map(p => p.place)));
    $('#place-input').value = places.length === 1 ? (places[0] || '') : '';
    $('#coords-input').value = '';
    searchToken++;
    searchResults = [];
    renderPlaceResults();
    placeStatus('');
    $('.sheet-error').hidden = true;
    $('#sheet').hidden = false;
    syncSheet();

    if (!pickMap) {
      pickMap = L.map('pick-map', { zoomControl: true }).setView([20, 0], 2);
      PhotoMapBasemaps.attach(pickMap, 'bottomleft'); // satellite helps find the exact spot
      pickMap.attributionControl.setPrefix(false);
      refLayer = L.layerGroup().addTo(pickMap);
      pickMap.on('click', e => setPick(e.latlng.lat, e.latlng.lng));
    }
    if (pickMarker) { pickMarker.remove(); pickMarker = null; }

    // Show where the selected photos (or, failing that, the trip) are now.
    refLayer.clearLayers();
    let pts = sel.filter(p => p.lat != null).map(p => [p.lat, p.lng]);
    sel.filter(p => p.lat != null).forEach(p => {
      L.marker([p.lat, p.lng], {
        icon: L.divIcon({ html: '<div class="ref-dot"></div>', className: '', iconSize: [18, 18], iconAnchor: [9, 9] }),
        interactive: false,
      }).addTo(refLayer);
    });
    if (!pts.length) pts = state.data.photos.filter(p => p.lat != null).map(p => [p.lat, p.lng]);
    setTimeout(() => {
      pickMap.invalidateSize();
      if (pts.length) pickMap.fitBounds(pts, { padding: [30, 30], maxZoom: 16 });
    }, 60);
  }

  $('#coords-input').addEventListener('input', e => {
    const c = parseCoords(e.target.value);
    if (c && pickMap) {
      setPick(c.lat, c.lng, true);
      pickMap.setView([c.lat, c.lng], Math.max(pickMap.getZoom(), 15));
    }
  });

  // ------------------------------------------------------------------
  // Place search: typing a name finds it (Google geocoder via the script)
  // and drops the pin on the best match, like Google Maps.
  // ------------------------------------------------------------------

  let searchTimer = null;
  let searchToken = 0;
  let searchResults = [];

  function placeStatus(text) {
    const el = $('#place-status');
    el.textContent = text || '';
    el.hidden = !text;
  }

  /** Favour results near this trip's photos. */
  function tripBias() {
    const pts = state.data.photos.filter(p => p.lat != null);
    if (!pts.length) return null;
    const lats = pts.map(p => p.lat);
    const lngs = pts.map(p => p.lng);
    const pad = 0.5;
    return {
      s: Math.max(-90, Math.min.apply(null, lats) - pad),
      w: Math.max(-180, Math.min.apply(null, lngs) - pad),
      n: Math.min(90, Math.max.apply(null, lats) + pad),
      e: Math.min(180, Math.max.apply(null, lngs) + pad),
    };
  }

  function usePlaceResult(i) {
    const r = searchResults[i];
    if (!r) return;
    const pinSet = $('input[name="pin"][value="set"]');
    if (!pinSet.checked) { pinSet.checked = true; syncSheet(); }
    setPick(r.lat, r.lng);
    pickMap.setView([r.lat, r.lng], 16);
    setTimeout(() => pickMap.invalidateSize(), 60);
    $$('.place-result').forEach((b, j) => b.classList.toggle('is-on', j === i));
    placeStatus('Pinned: ' + r.address + '. Not right? Tap another match below, or tap the map.');
  }

  function renderPlaceResults() {
    $('#place-results').innerHTML = searchResults.length < 2 ? '' :
      '<p class="place-also">Matches (tap to choose)</p>' +
      searchResults.map((r, i) =>
        '<button type="button" class="place-result" data-i="' + i + '"><strong>' + esc(r.name) +
        '</strong><span>' + esc(r.address) + '</span></button>').join('');
  }

  async function searchPlace() {
    const q = $('#place-input').value.trim();
    const token = ++searchToken;
    if (q.length < 3) { searchResults = []; renderPlaceResults(); placeStatus(''); return; }
    placeStatus('Searching for “' + q + '”…');
    try {
      const r = await api('search', { query: q, bias: tripBias() });
      if (token !== searchToken) return; // a newer search is running
      searchResults = r.results || [];
      renderPlaceResults();
      if (searchResults.length) usePlaceResult(0);
      else placeStatus('No match found. Try adding the city, e.g. “' + q + ', Kyoto”, or tap the map to place the pin.');
    } catch (e) {
      if (token !== searchToken) return;
      placeStatus(e.code === 'bad_action'
        ? 'Place search needs the latest Apps Script. Update the App file and deploy a new version.'
        : 'Search failed: ' + e.message);
    }
  }

  $('#place-input').addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(searchPlace, 700);
  });
  $('#place-input').addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); clearTimeout(searchTimer); searchPlace(); }
  });
  $('#place-results').addEventListener('click', e => {
    const b = e.target.closest('.place-result');
    if (b) usePlaceResult(+b.dataset.i);
  });

  function closeSheet() { $('#sheet').hidden = true; }

  $('#edit-loc').addEventListener('click', openSheet);
  $('#sheet-cancel').addEventListener('click', closeSheet);
  $('#sheet').addEventListener('click', e => { if (e.target.id === 'sheet') closeSheet(); });

  $('#sheet-save').addEventListener('click', async () => {
    const err = $('.sheet-error');
    err.hidden = true;
    const placeMode = radio('place');
    const pinMode = radio('pin');
    const changes = { place: { mode: placeMode }, pin: { mode: pinMode } };

    if (placeMode === 'set') {
      const v = $('#place-input').value.trim();
      if (!v) { err.textContent = 'Type a place name, or pick “Keep as is”.'; err.hidden = false; return; }
      changes.place.value = v;
    }
    if (pinMode === 'set') {
      const c = parseCoords($('#coords-input').value);
      if (!c) { err.textContent = 'Tap the map to drop a pin, or paste coordinates like 35.0116, 135.7681.'; err.hidden = false; return; }
      changes.pin.lat = c.lat;
      changes.pin.lng = c.lng;
    }
    if (placeMode === 'keep' && pinMode === 'keep') { closeSheet(); return; }

    closeSheet();
    update(changes, 'Updated');
  });

  // ------------------------------------------------------------------
  // Demo mode (?demo=1): works on the sample trip in memory.
  // ------------------------------------------------------------------

  let demoData = null;
  async function demoApi(action, extra) {
    if (!demoData) {
      await new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = 'js/demo.js';
        s.onload = resolve;
        s.onerror = reject;
        document.head.appendChild(s);
      });
      demoData = JSON.parse(JSON.stringify(window.PHOTO_MAP_DEMO));
      demoData.photos.forEach(p => { p.hidden = false; });
    }
    if (action === 'trips') return { trips: [{ slug: 'demo', title: demoData.trip.title }] };
    if (action === 'list') return JSON.parse(JSON.stringify(demoData));
    if (action === 'search') {
      const q = String(extra.query || '').toLowerCase();
      const places = [
        { name: 'Hōshakuzan Kōzen-ji', address: 'Hōshakuzan Kōzen-ji, Kurashiki, Okayama, Japan', lat: 34.5960, lng: 133.7720 },
        { name: 'Kōzen-ji', address: 'Kōzen-ji, Sendai, Miyagi, Japan', lat: 38.2580, lng: 140.8650 },
        { name: 'Kiyomizu-dera', address: 'Kiyomizu-dera, Higashiyama Ward, Kyoto, Japan', lat: 34.9949, lng: 135.7850 },
      ];
      const norm = t => t.toLowerCase().normalize('NFD').replace(/[^a-z ]/g, '');
      const words = norm(q).split(' ').filter(w => w.length >= 4);
      return { results: places.filter(p => words.some(w => norm(p.address).replace(/ /g, '').indexOf(w) !== -1)) };
    }
    if ((action === 'trash' || action === 'update') && navigator.onLine === false) {
      const err = new Error('No connection.');
      err.network = true;
      throw err;
    }
    if (action === 'trash') {
      await new Promise(r => setTimeout(r, 700));
      const ids = new Set(extra.ids.filter(id => (demoData.photos.find(x => x.id === id) || {}).hidden));
      demoData.photos = demoData.photos.filter(p => !ids.has(p.id));
      return { trashed: ids.size, failed: extra.ids.filter(id => !ids.has(id)).map(id => ({ id: id, error: 'Only hidden photos can be deleted' })) };
    }
    if (action === 'update') {
      await new Promise(r => setTimeout(r, 700)); // feel like the real script
      extra.ids.forEach(id => {
        const p = demoData.photos.find(x => x.id === id);
        if (!p) return;
        if (extra.hide === true || extra.hide === false) p.hidden = extra.hide;
        if (extra.place && extra.place.mode === 'set') { p.place = extra.place.value; p.typedPlace = extra.place.value; }
        if (extra.pin && extra.pin.mode === 'set') { p.lat = extra.pin.lat; p.lng = extra.pin.lng; p.gps = 'manual'; }
        if (extra.pin && extra.pin.mode === 'clear' && p.gps === 'manual') { p.lat = null; p.lng = null; p.gps = null; }
      });
      return { updated: extra.ids.length, failed: [] };
    }
    return {};
  }

  // ------------------------------------------------------------------
  // Start: reuse a remembered password.
  // ------------------------------------------------------------------

  const saved = DEMO ? 'demo' : (safe(() => sessionStorage.getItem(PW_KEY)) || safe(() => localStorage.getItem(PW_KEY)));
  if (saved) signIn(saved, !!safe(() => localStorage.getItem(PW_KEY)));
})();
