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
    show: 'all',
    selected: new Set(),
  };

  // ------------------------------------------------------------------
  // Helpers
  // ------------------------------------------------------------------

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function thumb(p) {
    if (p.src) return p.src;
    return 'https://drive.google.com/thumbnail?id=' + encodeURIComponent(p.id) + '&sz=w400';
  }

  function thumbAlt(p) {
    if (p.src) return p.src;
    return 'https://lh3.googleusercontent.com/d/' + encodeURIComponent(p.id) + '=w400';
  }

  function parseLocal(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s || '');
    return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null;
  }

  const fmtMonth = new Intl.DateTimeFormat(undefined, { month: 'short', timeZone: 'UTC' });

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
    const res = await fetch(CFG.apiUrl, { method: 'POST', body: JSON.stringify(body) });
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
        bad_action: 'The Apps Script is out of date. Paste the latest Code.gs and deploy a new version.',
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
      safe(() => localStorage.removeItem(PW_KEY));
      safe(() => sessionStorage.removeItem(PW_KEY));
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
      renderDays();
      render();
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
  $('#show-select').addEventListener('change', e => { state.show = e.target.value; render(); });

  function shown() {
    return state.data.photos.filter(p => {
      if (state.day !== 'all' && p.date !== state.day) return false;
      if (state.show === 'visible') return !p.hidden;
      if (state.show === 'hidden') return p.hidden;
      if (state.show === 'nopin') return p.lat == null;
      return true;
    });
  }

  function render() {
    const list = shown();
    const all = state.data.photos;
    const hiddenCount = all.filter(p => p.hidden).length;
    $('#summary').textContent = list.length + ' shown · ' + all.length + ' total' +
      (hiddenCount ? ' · ' + hiddenCount + ' hidden' : '');

    const grid = $('#a-grid');
    const frag = document.createDocumentFragment();
    let prevDate;
    list.forEach(p => {
      if (state.day === 'all' && p.date !== prevDate) {
        const h = document.createElement('div');
        h.className = 'a-day';
        h.textContent = p.date ? dayLabel(p.date) : 'Date unknown';
        frag.appendChild(h);
        prevDate = p.date;
      }
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'a-tile' + (p.hidden ? ' is-hidden' : '') + (state.selected.has(p.id) ? ' is-selected' : '');
      b.dataset.id = p.id;
      const badges = [];
      if (p.hidden) badges.push('<span class="a-badge b-hidden">Hidden</span>');
      if (p.lat == null) badges.push('<span class="a-badge b-nopin">No pin</span>');
      else if (p.gps === 'manual') badges.push('<span class="a-badge b-typed">Typed pin</span>');
      b.innerHTML = '<img alt="" loading="lazy" decoding="async">' +
        '<span class="a-mark"></span>' +
        '<span class="a-badges">' + badges.join('') + '</span>' +
        '<span class="a-place">' + esc(p.place || p.name) + '</span>';
      b.setAttribute('aria-pressed', String(state.selected.has(p.id)));
      b.setAttribute('aria-label', (p.place || p.name) + (p.hidden ? ', hidden' : ''));
      const img = b.querySelector('img');
      img.onerror = () => { img.onerror = null; img.src = thumbAlt(p); };
      img.src = thumb(p);
      frag.appendChild(b);
    });
    grid.replaceChildren(frag);
    $('#a-empty').hidden = list.length > 0;

    const allSelected = list.length > 0 && list.every(p => state.selected.has(p.id));
    $('#select-all').textContent = allSelected ? 'Select none' : 'Select all';
    renderBar();
  }

  $('#a-grid').addEventListener('click', e => {
    const t = e.target.closest('.a-tile');
    if (!t) return;
    const id = t.dataset.id;
    if (state.selected.has(id)) state.selected.delete(id); else state.selected.add(id);
    t.classList.toggle('is-selected', state.selected.has(id));
    t.setAttribute('aria-pressed', String(state.selected.has(id)));
    const list = shown();
    $('#select-all').textContent = list.length && list.every(p => state.selected.has(p.id)) ? 'Select none' : 'Select all';
    renderBar();
  });

  $('#select-all').addEventListener('click', () => {
    const list = shown();
    const allSelected = list.every(p => state.selected.has(p.id));
    list.forEach(p => { if (allSelected) state.selected.delete(p.id); else state.selected.add(p.id); });
    render();
  });

  function selectedPhotos() {
    return state.data.photos.filter(p => state.selected.has(p.id));
  }

  function renderBar() {
    const sel = selectedPhotos();
    $('#bar').hidden = sel.length === 0;
    $('#sel-count').textContent = sel.length + (sel.length === 1 ? ' photo selected' : ' photos selected');
    $('#hide').disabled = !sel.some(p => !p.hidden);
    $('#unhide').disabled = !sel.some(p => p.hidden);
  }

  $('#clear-sel').addEventListener('click', () => { state.selected.clear(); render(); });

  // ------------------------------------------------------------------
  // Hide / unhide
  // ------------------------------------------------------------------

  async function update(changes, doneText) {
    const ids = Array.from(state.selected);
    busy(true, 'Saving ' + ids.length + (ids.length === 1 ? ' photo…' : ' photos…'));
    try {
      const r = await api('update', Object.assign({ ids: ids }, changes));
      const failed = (r.failed || []).length;
      state.selected.clear();
      await loadTrip(state.trip, true);
      toast(failed ? doneText + ' ' + r.updated + '. ' + failed + ' failed: ' + r.failed[0].error
                   : doneText + ' ' + r.updated + (r.updated === 1 ? ' photo.' : ' photos.'));
      return true;
    } catch (e) {
      toast(e.message);
      return false;
    } finally {
      busy(false);
    }
  }

  $('#hide').addEventListener('click', () => update({ hide: true }, 'Hidden'));
  $('#unhide').addEventListener('click', () => update({ hide: false }, 'Back on the site:'));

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
    $('.sheet-error').hidden = true;
    $('#sheet').hidden = false;
    syncSheet();

    if (!pickMap) {
      pickMap = L.map('pick-map', { zoomControl: true }).setView([20, 0], 2);
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19, attribution: '&copy; OpenStreetMap contributors',
      }).addTo(pickMap);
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
    await update(changes, 'Updated');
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
    if (action === 'update') {
      extra.ids.forEach(id => {
        const p = demoData.photos.find(x => x.id === id);
        if (!p) return;
        if (extra.hide === true || extra.hide === false) p.hidden = extra.hide;
        if (extra.place && extra.place.mode === 'set') p.place = extra.place.value;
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
