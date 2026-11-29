/**
 * Family Photo Map: Google Apps Script backend.
 *
 * Lists the photos in one Drive folder per trip and returns them as JSON for
 * the static Leaflet site. Setup steps are in the repository README.
 * Settings (TRIPS, ADMIN_PASSWORD, ...) are in the Config file.
 *
 * Requirements
 *   - Services panel: add "Drive API", version v3.
 *   - Deploy > New deployment > Web app, Execute as: Me, Who has access: Anyone.
 *   - After editing this file: Deploy > Manage deployments > Edit > Version:
 *     New version. Otherwise the /exec URL keeps serving the old code.
 *
 * Request:  GET <exec URL>?trip=<slug>[&key=<passcode>][&refresh=1]
 * Response: { trip: {...}, photos: [...] }  or  { error: "<code>" }
 *
 * Admin (admin.html) sends POST requests with ADMIN_PASSWORD; see doPost.
 */

// ---------------------------------------------------------------------------
// Web endpoint
// ---------------------------------------------------------------------------

const CACHE_VERSION = 'v2';
const GEO_PREFIX = 'geo2_';
const GEO_NONE = '-';
const CACHE_CHUNK_CHARS = 30000; // 100 KB per value; leaves room for 3-byte UTF-8

function doGet(e) {
  const p = (e && e.parameter) || {};
  try {
    const slug = String(p.trip || '');
    const trip = Object.prototype.hasOwnProperty.call(TRIPS, slug) ? TRIPS[slug] : null;
    if (!trip) return json_({ error: 'not_found' });

    if (trip.passcode) {
      if (!p.key) return json_({ error: 'passcode_required' });
      if (normalizeKey_(p.key) !== normalizeKey_(trip.passcode)) {
        return json_({ error: 'bad_passcode' });
      }
    }

    const body = getManifest_(slug, {
      force: p.refresh === '1',
      budgetMs: WEB_GEOCODE_BUDGET_MS,
    });
    return ContentService.createTextOutput(body).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    console.error(err && err.stack ? err.stack : err);
    return json_({ error: 'server_error', message: String((err && err.message) || err) });
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function normalizeKey_(s) {
  return String(s || '').trim().toLowerCase();
}

// ---------------------------------------------------------------------------
// Admin endpoint (POST, used by admin.html)
// ---------------------------------------------------------------------------

/**
 * Body (JSON sent as text/plain): { password, action, trip, ... }
 *   action "trips"   list the trips
 *   action "search"  { query, bias: {s, w, n, e} } find a place by name
 *   action "list"    every photo in a trip, hidden ones included
 *   action "update"  { ids: [...], hide: true|false,
 *                      place: { mode: "keep"|"set"|"clear", value },
 *                      pin:   { mode: "keep"|"set"|"clear", lat, lng } }
 *   action "trash"   { ids: [...] } move hidden photos to the Drive bin
 */
function doPost(e) {
  try {
    if (!ADMIN_PASSWORD) return json_({ error: 'admin_disabled' });
    const req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (String(req.password || '') !== ADMIN_PASSWORD) {
      Utilities.sleep(1500); // slows down password guessing
      return json_({ error: 'bad_password' });
    }

    if (req.action === 'trips') {
      return json_({
        trips: Object.keys(TRIPS).map(function (slug) {
          return { slug: slug, title: TRIPS[slug].title || '' };
        }),
      });
    }

    if (req.action === 'search') {
      return json_(searchPlaces_(req.query, req.bias));
    }

    const slug = String(req.trip || '');
    if (!Object.prototype.hasOwnProperty.call(TRIPS, slug)) return json_({ error: 'not_found' });

    if (req.action === 'list') {
      return json_(buildManifest_(slug, WEB_GEOCODE_BUDGET_MS, true).manifest);
    }
    if (req.action === 'update') {
      return json_(applyUpdates_(slug, req));
    }
    if (req.action === 'trash') {
      return json_(trashHidden_(slug, req));
    }
    return json_({ error: 'bad_action' });
  } catch (err) {
    console.error(err && err.stack ? err.stack : err);
    return json_({ error: 'server_error', message: String((err && err.message) || err) });
  }
}

/** Writes admin changes into each photo's Drive Description and app data. */
function applyUpdates_(slug, req) {
  const trip = TRIPS[slug];
  const ids = Array.isArray(req.ids) ? req.ids.slice(0, 500) : [];
  const place = req.place || { mode: 'keep' };
  const pin = req.pin || { mode: 'keep' };

  let newLat = null;
  let newLng = null;
  if (pin.mode === 'set') {
    newLat = Number(pin.lat);
    newLng = Number(pin.lng);
    if (!isFinite(newLat) || !isFinite(newLng) || Math.abs(newLat) > 90 || Math.abs(newLng) > 180) {
      return { error: 'bad_coordinates' };
    }
  }

  const result = { updated: 0, failed: [] };
  ids.forEach(function (id) {
    try {
      const f = Drive.Files.get(String(id), { fields: 'id, parents, description', supportsAllDrives: true });
      if (!f.parents || f.parents.indexOf(trip.folderId) === -1) {
        throw new Error('This photo is not in the trip folder');
      }

      const changes = {};
      if (req.hide === true || req.hide === false) {
        changes.appProperties = { pmHidden: req.hide ? '1' : '0' };
      }

      if (place.mode !== 'keep' || pin.mode !== 'keep') {
        const d = parseDescription_(f.description);
        if (place.mode === 'set') d.place = cleanPlace_(place.value);
        if (place.mode === 'clear') d.place = '';
        if (pin.mode === 'set') { d.lat = newLat; d.lng = newLng; }
        if (pin.mode === 'clear') { d.lat = null; d.lng = null; }
        const text = formatDescription_(d);
        if (text !== String(f.description || '').trim()) changes.description = text;
      }

      if (Object.keys(changes).length) Drive.Files.update(changes, f.id);
      result.updated++;
    } catch (err) {
      result.failed.push({ id: String(id), error: String((err && err.message) || err) });
    }
  });

  CacheService.getScriptCache().remove(cacheKey_(slug));
  return result;
}

/**
 * Moves photos to the Drive bin (restorable from there for 30 days). Only
 * photos that are already hidden, and in the trip folder, are accepted.
 */
function trashHidden_(slug, req) {
  const trip = TRIPS[slug];
  const ids = Array.isArray(req.ids) ? req.ids.slice(0, 500) : [];
  const result = { trashed: 0, failed: [] };
  ids.forEach(function (id) {
    try {
      const f = Drive.Files.get(String(id), { fields: 'id, parents, appProperties', supportsAllDrives: true });
      if (!f.parents || f.parents.indexOf(trip.folderId) === -1) {
        throw new Error('This photo is not in the trip folder');
      }
      if (!isHidden_(f)) throw new Error('Only hidden photos can be deleted. Hide it first.');
      Drive.Files.update({ trashed: true }, f.id);
      result.trashed++;
    } catch (err) {
      result.failed.push({ id: String(id), error: String((err && err.message) || err) });
    }
  });
  CacheService.getScriptCache().remove(cacheKey_(slug));
  return result;
}

/**
 * Finds places by name with the Google geocoder, like typing into Google Maps.
 * bias: optional box {s, w, n, e} that favours results near the trip.
 */
function searchPlaces_(query, bias) {
  const q = String(query || '').trim().slice(0, 200);
  if (q.length < 2) return { results: [] };
  let g = Maps.newGeocoder().setLanguage('en');
  const box = bias ? [bias.s, bias.w, bias.n, bias.e] : [];
  if (box.length === 4 && box.every(function (x) { return typeof x === 'number' && isFinite(x); })) {
    g = g.setBounds(bias.s, bias.w, bias.n, bias.e);
  }
  const res = g.geocode(q);
  if (res.status === 'ZERO_RESULTS') return { results: [] };
  if (res.status !== 'OK') return { error: 'search_failed', message: String(res.status) };
  return {
    results: (res.results || []).slice(0, 5).map(function (r) {
      const loc = (r.geometry && r.geometry.location) || {};
      const address = r.formatted_address || '';
      return { name: address.split(',')[0], address: address, lat: loc.lat, lng: loc.lng };
    }).filter(function (r) { return typeof r.lat === 'number' && typeof r.lng === 'number'; }),
  };
}

function cleanPlace_(s) {
  return String(s || '').split('|').join('/').trim().slice(0, 150);
}

/** The reverse of parseDescription_. */
function formatDescription_(d) {
  const round = function (x) { return Math.round(x * 1e6) / 1e6; };
  const coords = d.lat !== null ? '@' + round(d.lat) + ', ' + round(d.lng) : '';
  const place = d.place || '';
  const caption = d.caption || '';
  if (coords) {
    if (!place && !caption) return coords;
    if (!caption) return coords + ' | ' + place;
    return coords + ' | ' + place + ' | ' + caption;
  }
  if (place) return caption ? place + ' | ' + caption : place + ' |';
  // A caption that would be misread as a place or a coordinate gets a leading "|".
  if (caption.indexOf('|') !== -1 || parseCoords_(caption)) return '| ' + caption;
  return caption;
}

// ---------------------------------------------------------------------------
// Manifest building and caching
// ---------------------------------------------------------------------------

/** Returns the trip's JSON string, from cache when fresh. */
function getManifest_(slug, opts) {
  if (!opts.force) {
    const cached = readCache_(slug);
    if (cached) return cached;
  }

  // One build at a time, so two visitors don't geocode the same photos twice.
  const lock = LockService.getScriptLock();
  const locked = lock.tryLock(30 * 1000);
  try {
    if (locked && !opts.force) {
      const cached = readCache_(slug);
      if (cached) return cached; // someone else just built it
    }
    // Without the lock, still answer, but skip new geocoding.
    const built = buildManifest_(slug, locked ? opts.budgetMs : 0);
    const body = JSON.stringify(built.manifest);
    // An unfinished build (places still to look up) is cached briefly so the
    // next visit carries on where this one stopped.
    writeCache_(slug, body, built.complete ? CACHE_SECONDS : 60);
    return body;
  } finally {
    if (locked) lock.releaseLock();
  }
}

/**
 * Lists the folder and turns each image into a photo record.
 * budgetMs: time allowed for new geocoding; null means unlimited.
 * forAdmin: include hidden photos and the raw location details.
 */
function buildManifest_(slug, budgetMs, forAdmin) {
  const trip = TRIPS[slug];
  const started = Date.now();

  const folder = Drive.Files.get(trip.folderId, { fields: 'name', supportsAllDrives: true });
  const files = listImages_(trip.folderId);

  const props = PropertiesService.getScriptProperties();
  const geoCache = props.getProperties(); // one read for every stored lookup
  const newGeo = {};
  let complete = true;

  const visible = forAdmin ? files : files.filter(function (f) { return !isHidden_(f); });

  const photos = visible.map(function (f) {
    const meta = f.imageMediaMetadata || {};
    const desc = parseDescription_(f.description);

    // Position: a coordinate typed in the Description wins over EXIF.
    let lat = null;
    let lng = null;
    let gps = null;
    if (desc.lat !== null) {
      lat = desc.lat; lng = desc.lng; gps = 'manual';
    } else if (isValidLocation_(meta.location)) {
      lat = meta.location.latitude; lng = meta.location.longitude; gps = 'exif';
    }
    if (lat !== null && inPrivacyZone_(lat, lng)) {
      lat = null; lng = null; gps = null;
    }

    // Place name: looked up once per ~100 m square, stored forever.
    let auto = null;
    if (lat !== null) {
      const key = geoKey_(lat, lng);
      let stored = Object.prototype.hasOwnProperty.call(newGeo, key) ? newGeo[key] : geoCache[key];
      if (stored === undefined) {
        if (budgetMs === null || Date.now() - started < budgetMs) {
          stored = reverseGeocode_(lat, lng); // null on a temporary failure
          if (stored !== null) newGeo[key] = stored;
        } else {
          complete = false;
        }
      }
      if (stored && stored !== GEO_NONE) {
        try { auto = JSON.parse(stored); } catch (err) { auto = null; }
      }
    }

    // Dimensions as displayed: rotation counts quarter turns.
    let w = meta.width || null;
    let h = meta.height || null;
    if (w && h && meta.rotation && meta.rotation % 2 === 1) {
      const t = w; w = h; h = t;
    }

    const photo = {
      id: f.id,
      name: f.name,
      w: w,
      h: h,
      takenAt: normalizeExifDate_(meta.time), // camera local time, no zone; null if unknown
      date: null, // filled in below
      lat: lat,
      lng: lng,
      gps: gps, // 'exif' | 'manual' | null
      place: desc.place || (auto ? auto.s : ''),
      region: auto ? auto.f : '',
      caption: desc.caption,
    };
    if (forAdmin) {
      photo.hidden = isHidden_(f);
      photo.typedPlace = desc.place;
      photo.autoPlace = auto ? auto.s : '';
      photo.exifLat = isValidLocation_(meta.location) ? meta.location.latitude : null;
      photo.exifLng = isValidLocation_(meta.location) ? meta.location.longitude : null;
    }
    return photo;
  });

  if (Object.keys(newGeo).length) props.setProperties(newGeo); // merges

  sortPhotos_(photos);

  const dates = photos.map(function (p) { return p.date; }).filter(Boolean).sort();
  const manifest = {
    trip: {
      slug: slug,
      title: trip.title || folder.name,
      count: photos.length,
      start: dates[0] || null,
      end: dates[dates.length - 1] || null,
      generatedAt: new Date().toISOString(),
      complete: complete,
    },
    photos: photos,
  };
  return { manifest: manifest, complete: complete };
}

function listImages_(folderId) {
  const files = [];
  let pageToken = null;
  do {
    const params = {
      q: "'" + folderId + "' in parents and mimeType contains 'image/' and trashed = false",
      fields: 'nextPageToken, files(id, name, description, appProperties, imageMediaMetadata(time, location, width, height, rotation))',
      pageSize: 1000,
      supportsAllDrives: true,
      includeItemsFromAllDrives: true,
    };
    if (pageToken) params.pageToken = pageToken;
    const res = Drive.Files.list(params);
    if (res.items && !res.files) {
      throw new Error('The Drive service is v2. In the Services panel, switch Drive API to v3.');
    }
    (res.files || []).forEach(function (f) { files.push(f); });
    pageToken = res.nextPageToken;
  } while (pageToken);
  return files;
}

/**
 * Sorts by capture time. A photo with no EXIF time stays next to the photo
 * before it in filename order (usually the neighbouring shot from the same
 * camera) and takes that photo's day.
 */
function sortPhotos_(photos) {
  photos.sort(function (a, b) { return a.name.localeCompare(b.name, undefined, { numeric: true }); });
  let lastKey = '';
  photos.forEach(function (p, i) {
    p._order = i;
    p._key = p.takenAt || lastKey;
    lastKey = p._key;
  });
  photos.sort(function (a, b) {
    if (a._key !== b._key) return a._key < b._key ? -1 : 1;
    return a._order - b._order;
  });
  photos.forEach(function (p) {
    p.date = p._key ? p._key.slice(0, 10) : null;
    delete p._order;
    delete p._key;
  });
}

// ---------------------------------------------------------------------------
// Description parsing
// ---------------------------------------------------------------------------

/**
 * Supported Description formats (split on "|"):
 *   Caption only
 *   Place | Caption
 *   Place |                          place only
 *   @35.0116, 135.7681 | Place | Caption   manual GPS
 *   @35.0116, 135.7681 | Place
 *   35.0116, 135.7681                coordinates copied from Google Maps
 */
function parseDescription_(raw) {
  const out = { place: '', caption: '', lat: null, lng: null };
  const text = String(raw || '').trim();
  if (!text) return out;

  let parts = text.split('|').map(function (s) { return s.trim(); });
  const coords = parseCoords_(parts[0]);
  if (coords) {
    out.lat = coords.lat;
    out.lng = coords.lng;
    parts = parts.slice(1);
    // After coordinates, a single remaining part is the place name.
    if (parts.length === 1) { out.place = parts[0]; return out; }
  }
  if (parts.length === 0) return out;
  if (parts.length === 1) { out.caption = parts[0]; return out; }
  out.place = parts[0];
  out.caption = parts.slice(1).join(' | ').trim();
  return out;
}

function parseCoords_(s) {
  let t = String(s).trim();
  const typed = t.charAt(0) === '@';
  if (typed) t = t.slice(1).trim();
  const bits = t.split(',');
  if (bits.length !== 2) return null;
  const a = bits[0].trim();
  const b = bits[1].trim();
  if (!isNumber_(a) || !isNumber_(b)) return null;
  // Without "@", only accept decimals like a pasted Google Maps coordinate.
  if (!typed && (a.indexOf('.') === -1 || b.indexOf('.') === -1)) return null;
  const lat = parseFloat(a);
  const lng = parseFloat(b);
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { lat: lat, lng: lng };
}

function isNumber_(x) {
  if (!x) return false;
  for (let i = 0; i < x.length; i++) {
    const ch = x.charAt(i);
    const digit = ch >= '0' && ch <= '9';
    if (!digit && ch !== '.' && !(ch === '-' && i === 0)) return false;
  }
  return !isNaN(parseFloat(x));
}

// ---------------------------------------------------------------------------
// Location helpers
// ---------------------------------------------------------------------------

function isHidden_(f) {
  return !!(f.appProperties && f.appProperties.pmHidden === '1');
}

function isValidLocation_(loc) {
  return !!loc &&
    typeof loc.latitude === 'number' &&
    typeof loc.longitude === 'number' &&
    !(loc.latitude === 0 && loc.longitude === 0);
}

function inPrivacyZone_(lat, lng) {
  return PRIVACY_ZONES.some(function (z) {
    return distanceM_(lat, lng, z.lat, z.lng) <= (z.radiusM || 500);
  });
}

function distanceM_(lat1, lng1, lat2, lng2) {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLng = (lng2 - lng1) * rad;
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function geoKey_(lat, lng) {
  return GEO_PREFIX + lat.toFixed(3) + '_' + lng.toFixed(3);
}

/**
 * Returns a stored value: JSON {s: short label, f: full label}, GEO_NONE when
 * Google has no address there, or null on a temporary failure (retried later).
 */
function reverseGeocode_(lat, lng) {
  try {
    const res = Maps.newGeocoder().setLanguage('en').reverseGeocode(lat, lng);
    Utilities.sleep(100);
    if (res.status === 'ZERO_RESULTS') return GEO_NONE;
    if (res.status !== 'OK' || !res.results || !res.results.length) {
      console.warn('Geocode status ' + res.status + ' at ' + lat + ',' + lng);
      return null;
    }
    return JSON.stringify(labelsFromResults_(res.results));
  } catch (err) {
    console.warn('Geocode error at ' + lat + ',' + lng + ': ' + err);
    return null;
  }
}

const LANDMARK_TYPES = [
  'tourist_attraction', 'place_of_worship', 'park', 'natural_feature', 'museum',
  'amusement_park', 'zoo', 'aquarium', 'stadium', 'airport', 'university',
];

function labelsFromResults_(results) {
  const first = results[0].address_components || [];
  const all = results.reduce(function (acc, r) { return acc.concat(r.address_components || []); }, []);
  const pick = function (comps, types) {
    for (let i = 0; i < types.length; i++) {
      const c = comps.find(function (x) { return x.types.indexOf(types[i]) !== -1; });
      if (c) return c.long_name;
    }
    return '';
  };
  const uniq = function (arr) {
    return arr.filter(Boolean).filter(function (v, i, a) { return a.indexOf(v) === i; });
  };

  const city = pick(all, ['locality', 'postal_town', 'administrative_area_level_2']);
  const area = pick(first, ['neighborhood', 'sublocality_level_1', 'sublocality']);
  const region = pick(all, ['administrative_area_level_1']);
  const country = pick(all, ['country']);

  // Sometimes a result names the attraction itself.
  let landmark = '';
  const lm = results.find(function (r) {
    return (r.types || []).some(function (t) { return LANDMARK_TYPES.indexOf(t) !== -1; });
  });
  if (lm && lm.address_components && lm.address_components.length) {
    landmark = lm.address_components[0].long_name;
  }

  const full = uniq([city, region, country]).join(', ') || results[0].formatted_address || '';
  const short = uniq([landmark || area, city || region]).join(', ') || full;
  return { s: short, f: full };
}

function normalizeExifDate_(exifTime) {
  // EXIF format: "2026:11:15 16:42:03"
  const s = String(exifTime || '');
  if (s.length < 19) return null;
  const y = s.slice(0, 4);
  const mo = s.slice(5, 7);
  const d = s.slice(8, 10);
  const hh = s.slice(11, 13);
  const mi = s.slice(14, 16);
  const ss = s.slice(17, 19);
  const ok = [y, mo, d, hh, mi, ss].every(isDigits_);
  if (!ok || y === '0000') return null;
  return y + '-' + mo + '-' + d + 'T' + hh + ':' + mi + ':' + ss;
}

function isDigits_(x) {
  if (!x) return false;
  for (let i = 0; i < x.length; i++) {
    const ch = x.charAt(i);
    if (ch < '0' || ch > '9') return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Cache (CacheService values are capped at 100 KB, so split into chunks)
// ---------------------------------------------------------------------------

function cacheKey_(slug) {
  return 'm_' + CACHE_VERSION + '_' + slug;
}

function writeCache_(slug, str, ttl) {
  const base = cacheKey_(slug);
  const n = Math.max(1, Math.ceil(str.length / CACHE_CHUNK_CHARS));
  const entries = {};
  for (let i = 0; i < n; i++) {
    entries[base + '_' + i] = str.slice(i * CACHE_CHUNK_CHARS, (i + 1) * CACHE_CHUNK_CHARS);
  }
  entries[base] = String(n);
  try {
    CacheService.getScriptCache().putAll(entries, ttl);
  } catch (err) {
    console.warn('Cache write failed: ' + err);
  }
}

function readCache_(slug) {
  const cache = CacheService.getScriptCache();
  const base = cacheKey_(slug);
  const n = parseInt(cache.get(base), 10);
  if (!n) return null;
  const keys = [];
  for (let i = 0; i < n; i++) keys.push(base + '_' + i);
  const got = cache.getAll(keys);
  let out = '';
  for (let i = 0; i < n; i++) {
    if (got[keys[i]] === undefined) return null;
    out += got[keys[i]];
  }
  return out;
}

// ---------------------------------------------------------------------------
// Editor helpers: pick a function in the toolbar and press Run.
// ---------------------------------------------------------------------------

/**
 * Builds every trip with no time limit on place lookups. Run this after adding
 * a batch of photos so the first family visit is fast.
 */
function warmUp() {
  Object.keys(TRIPS).forEach(function (slug) {
    const built = buildManifest_(slug, null);
    writeCache_(slug, JSON.stringify(built.manifest), CACHE_SECONDS);
    const m = built.manifest;
    const pinned = m.photos.filter(function (p) { return p.lat !== null; }).length;
    console.log(slug + ': ' + m.trip.count + ' photos, ' + pinned + ' with a location, ' +
      (built.complete ? 'all places named' : 'some places still to look up'));
  });
}

/** Optional: runs warmUp every hour, so new photos and captions appear on their own. */
function installHourlyWarmUp() {
  ScriptApp.getProjectTriggers()
    .filter(function (t) { return t.getHandlerFunction() === 'warmUp'; })
    .forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('warmUp').timeBased().everyHours(1).create();
  console.log('warmUp will run every hour.');
}

/** Makes the next visit list Drive again (use after editing captions). */
function clearTripCache() {
  const cache = CacheService.getScriptCache();
  Object.keys(TRIPS).forEach(function (slug) { cache.remove(cacheKey_(slug)); });
  console.log('Trip cache cleared.');
}

/** Forgets every stored place name, e.g. after changing the label rules. */
function clearPlaceNames() {
  const props = PropertiesService.getScriptProperties();
  const keys = Object.keys(props.getProperties()).filter(function (k) { return k.indexOf(GEO_PREFIX) === 0; });
  keys.forEach(function (k) { props.deleteProperty(k); });
  clearTripCache();
  console.log('Removed ' + keys.length + ' stored place names.');
}

/** Logs the JSON for the first trip. */
function testFetch() {
  const slug = Object.keys(TRIPS)[0];
  const built = buildManifest_(slug, null);
  console.log(JSON.stringify(built.manifest, null, 2));
}
