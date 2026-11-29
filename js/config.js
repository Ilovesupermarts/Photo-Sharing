// Site settings. This file is public (GitHub Pages), so put nothing secret here:
// folder IDs and passcodes live in the Apps Script, trip slugs live in the
// links you send to family.
window.PHOTO_MAP_CONFIG = {
  // Your Apps Script web app URL (Deploy > Manage deployments > Web app URL).
  apiUrl: 'https://script.google.com/macros/s/AKfycbzjVUChFwK9xAg95q9V6TRq9DDaPDwkD8OfGJHDpTzPAOLWBqxcEHFa6sXd02kwpmyL/exec',

  // Trip to open when the link has no ?trip=. Leave empty to require one.
  defaultTrip: '',

  // Browser tab title when no trip is loaded.
  siteTitle: 'Family Photos',

  // Scrolling photo intro before the site (edit Intro/title.txt, subtitle.txt,
  // photos.txt). Set to false to turn it off. Add ?nointro to a link to skip it.
  intro: true,
};
