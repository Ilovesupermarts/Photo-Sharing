// Site settings. This file is public (GitHub Pages), so put nothing secret here:
// folder IDs and passcodes live in the Apps Script, trip slugs live in the
// links you send to family.
window.PHOTO_MAP_CONFIG = {
  // Your Apps Script web app URL (Deploy > Manage deployments > Web app URL).
  apiUrl: 'https://script.google.com/macros/s/AKfycbwUCV-YuQMfRkG8qmwspK7VlL28vb23nVv8lIJuywqguPL0kzd_8bXxkA5BweqUX3II/exec',

  // Trip to open when the link has no ?trip=. Leave empty to require one.
  defaultTrip: '',

  // Browser tab title when no trip is loaded.
  siteTitle: 'Family Photos',

  // Scrolling photo intro before the site (edit Intro/title.txt, subtitle.txt,
  // photos.txt). Set to false to turn it off. Add ?nointro to a link to skip it.
  intro: true,

  // GitHub repository ("owner/name") that select.html saves intro photos to.
  // Leave empty to work it out from the github.io address.
  repo: 'Ilovesupermarts/Photo-Sharing',
};
