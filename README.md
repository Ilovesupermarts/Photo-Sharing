# Family Photo Map

A private holiday photo site for family. Photos stay in a Google Drive folder,
each one gets a pin on a map and a readable place name, and relatives open a
single link with no sign-in.

- **Photos and captions:** Google Drive (your existing storage)
- **Backend:** Google Apps Script web app (`apps-script/Code.gs`) returning JSON
- **Frontend:** static page on GitHub Pages (Leaflet 1.9.4 + OpenStreetMap)

Preview the site with sample data: open `index.html?demo=1`.

---

## 1. Drive folder

1. Make one folder per trip and put the original photos in it. Photos sent
   through WhatsApp or Messenger lose their GPS data, so use the originals.
2. Share the folder: **Share → General access → Anyone with the link → Viewer**.
   This is required for the images to load on the site.
3. Copy the folder ID, the part after `/folders/` in its URL.

## 2. Apps Script

1. Open your script at <https://script.google.com>. It uses two files:
   - **Config**: your settings, from [`apps-script/Config.gs`](apps-script/Config.gs).
     Set it up once.
   - **App**: the code, from [`apps-script/App.gs`](apps-script/App.gs). To update
     later, delete App and add it again with the new code.

   Make sure no other script file (such as an old `Code.gs`) is left in the
   project, or the settings will clash.
2. Edit `TRIPS` in Config:
   ```js
   const TRIPS = {
     'kyoto-2026-x8k2': { folderId: '1Q_5s…', title: 'Kyoto Holiday', passcode: '' },
   };
   ```
   The slug (`kyoto-2026-x8k2`) goes in the link you send to family, so add a
   few random characters. Set `passcode` if you want relatives to type one
   word once; leave it empty for link-only access.
3. Optional: add your home to `PRIVACY_ZONES` so photos taken there get no pin.
4. **Services (+)**: make sure **Drive API** is added and set to **v3**.
5. Run **`warmUp`** once from the toolbar and approve the permissions. It looks
   up every place name and logs a summary. Run it again after adding photos.
6. **Deploy → Manage deployments → ✏️ Edit → Version: New version → Deploy.**
   Editing your existing deployment keeps the same `/exec` URL. Settings:
   *Execute as: Me*, *Who has access: Anyone*.
7. Optional: run **`installHourlyWarmUp`** so new photos and captions show up
   on their own within an hour.

Check it works: open `<exec URL>?trip=kyoto-2026-x8k2` in a browser and you
should see JSON.

## 3. GitHub Pages

1. `js/config.js`: set `apiUrl` to your `/exec` URL (already filled in).
2. Repository **Settings → Pages → Deploy from a branch →** pick the branch
   and `/ (root)`.
3. Send family the link: `https://<user>.github.io/<repo>/?trip=kyoto-2026-x8k2`

The repository is public, so it contains no folder IDs, trip slugs or
passcodes. Those stay in the Apps Script.

---

## Captions and places: the Description field

Edit a photo's **Description** in Drive (file details panel):

| Description | Result |
|---|---|
| `Amazing sunset views` | Caption only; place name is looked up automatically |
| `Kiyomizu-dera \| Amazing sunset views` | Your place name + caption |
| `Kiyomizu-dera \|` | Your place name, no caption |
| `@34.9948, 135.7850 \| Kiyomizu-dera \| Caption` | Manual pin for photos with no GPS |
| `@34.9948, 135.7850 \| Kiyomizu-dera` | Manual pin + place name |
| `34.9948, 135.7850` | Manual pin (paste straight from Google Maps) |

Manual pins show in purple. Captions appear on the site within 10 minutes. To
see them at once, run `clearTripCache` in the script editor.

## Scrolling intro

Before the site opens, visitors scroll through full-screen photos while the
title and story appear word by word. To change it, edit the files in `Intro/`:

| File | What it holds |
|---|---|
| `Intro/title.txt` | The big title |
| `Intro/subtitle.txt` | The story text. Each sentence gets its own screen. |
| `Intro/photos.txt` | Which photos to show, one per line, top to bottom |

Resize new photos to about 2400px on the long side so the intro loads quickly
(the ones in `Intro/web/` are resized copies).

### Picking intro photos: `select.html`

Upload originals to the `Intro/` folder, then open
`https://<user>.github.io/<repo>/select.html`:

1. It shows every photo in `Intro/`. Tap them in the order you want; each
   gets a number (1, 2, 3…). Tap again to remove one; use ‹ › in the tray to
   reorder.
2. **Save to web folder** resizes each photo to 2400px on the long side and
   saves it as `Intro/web/01.jpg`, `02.jpg`… in that order, rewrites
   `Intro/photos.txt` to match, and removes leftover numbered copies.
3. On the live site it saves as one commit through the GitHub API. Paste a
   fine-grained token (this repository only, **Contents: Read and write**).
   The site updates about a minute later.
   On a computer with Chrome or Edge you can instead pick a local copy's
   `Intro` folder ("Use a folder on this computer"), then commit and push.
   **Download the files instead** works anywhere.

Next time it opens with the current selection already numbered. The
repository name comes from `repo` in `js/config.js`. Add `?nointro` to a link to skip
the intro, or set `intro: false` in `js/config.js` to turn it off. Links to a
single photo always skip it.

## Features

- **Map:** a pin for every photo, numbered clusters where many photos were
  taken in one spot, and a dashed route in time order that breaks at overnight
  gaps and long journeys.
- **Place names:** Apps Script's built-in Google geocoder in English, looked up
  once per ~100 m square and stored permanently, with neighbourhood or
  landmark detail ("Higashiyama Ward, Kyoto").
- **Three modes:** Split (map 32% + photos), Photos (full-screen gallery) and
  Map (full map + filmstrip). Wide screens show map and photos side by side.
- **Gapless grid:** landscape photos run full width at 3:2, two portraits pair
  up at 3:4, and a lone portrait runs full width at 4:5. The layout uses the
  EXIF dimensions and rotation before images load.
- **Day filter:** All / Day 1 / Day 2… chips, and day headings in the gallery.
- **Viewer:** the full-size photo with place, date, caption and a live
  mini-map. Swipe left or right to move between photos; for portrait photos
  the map can expand. The phone's Back button closes the viewer.
- **For family:** each photo has its own link (Share photo), plus Download
  original and Open in Google Maps buttons.
- **Fast:** the script caches each trip and the browser keeps the last copy,
  so repeat visits open instantly. Grid images are sized to the screen;
  full-size images load only in the viewer.

## Script helper functions (run from the Apps Script editor)

| Function | Use |
|---|---|
| `warmUp` | Build every trip now, with no time limit on place lookups |
| `installHourlyWarmUp` | Rebuild every hour automatically |
| `clearTripCache` | Show caption edits immediately |
| `clearPlaceNames` | Re-run every place-name lookup |
| `testFetch` | Log the first trip's JSON |

## Things to know

- The image URLs (`drive.google.com/thumbnail`, falling back to
  `lh3.googleusercontent.com`) work today but aren't official Google APIs. If
  they break, change `imgUrl` in `js/app.js`.
- Capture times are the camera's local time. If a family member's phone clock
  was set to another time zone, their photos will sort slightly out of order.
- The privacy model is "secret link". Anyone who has the link (and the
  passcode, if set) can see the trip.

## Admin page

`admin.html` lets you, from your phone:

- **Hide / Unhide** photos. Hidden photos disappear from the family site but
  stay in Drive (stored as app data on the file, so nothing is deleted).
- **Delete** hidden photos: choose *Hidden* in the Show menu, select photos and
  tap Delete. They move to the Google Drive bin (restorable for 30 days). Only
  photos that are already hidden can be deleted, and in My Drive only the
  file's owner can move it to the bin.
- **Edit location** of one or many photos at once: set a place name, move the
  pin (tap the map or paste coordinates), or go back to the automatic
  name / the photo's own GPS. Changes are written into each photo's Drive
  Description using the formats above, so captions are kept.
- **Find a place by name**: type e.g. "Hoshakuzan Kozenji Temple" and the
  pin drops on the Google match, with alternatives to tap.
- Tap a photo to see it full screen (swipe between photos, tap to zoom).
- Filter by day, and by visible / hidden / no location.

Setup: in the Config file set `ADMIN_PASSWORD = 'your-password'`, save, and
deploy a new version. Then open `https://<user>.github.io/<repo>/admin.html`.
The password is checked by the script; it is never stored in this repository.
Preview without a backend: `admin.html?demo=1`.
