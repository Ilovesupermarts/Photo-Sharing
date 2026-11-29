/**
 * Family Photo Map: your settings.
 *
 * This file holds only settings. The code lives in the App file, so a future
 * update means replacing App and leaving this file alone.
 */

// ---------------------------------------------------------------------------
// Settings. Edit these, then Save and deploy a new version.
// ---------------------------------------------------------------------------

/**
 * One entry per trip. The slug is the part of the link you send to family
 * (https://<you>.github.io/<repo>/?trip=<slug>), so make it hard to guess:
 * add a few random characters, e.g. "kyoto-2026-x8k2".
 *
 *   folderId  the ID at the end of the Drive folder URL
 *   title     optional, defaults to the folder name
 *   passcode  optional; if set, visitors must type it once (case-insensitive)
 *
 * Folder IDs live only here, never in the public GitHub repository, and the
 * site can only ask for slugs listed here.
 */
const TRIPS = {
  'kyoto-2026-CHANGE-ME': {
    folderId: 'PASTE_YOUR_FOLDER_ID_HERE',
    title: '',
    passcode: '',
  },
};

/**
 * Photos taken inside these circles get no pin and no place name, so the map
 * never shows where you live. Example:
 *   { lat: 1.3521, lng: 103.8198, radiusM: 500 }
 */
const PRIVACY_ZONES = [];

/**
 * Password for the admin page (admin.html), where you can hide photos and
 * edit locations. Leave empty to switch the admin page off.
 */
const ADMIN_PASSWORD = '';

/** How long a built trip stays cached before Drive is listed again. */
const CACHE_SECONDS = 10 * 60;

/** Time a web request may spend on new place-name lookups before replying. */
const WEB_GEOCODE_BUDGET_MS = 20 * 1000;
