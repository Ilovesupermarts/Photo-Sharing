// Sample trip for previewing the site without the Apps Script: open ?demo=1.
// Photos are generated placeholder images.
(function () {
  function art(label, w, h, hue) {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + ' ' + h + '">' +
      '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">' +
      '<stop offset="0" stop-color="hsl(' + hue + ',55%,62%)"/>' +
      '<stop offset="1" stop-color="hsl(' + ((hue + 40) % 360) + ',45%,28%)"/></linearGradient></defs>' +
      '<rect width="100%" height="100%" fill="url(#g)"/>' +
      '<circle cx="' + w * 0.72 + '" cy="' + h * 0.3 + '" r="' + Math.min(w, h) * 0.12 + '" fill="rgba(255,255,255,0.35)"/>' +
      '<path d="M0 ' + h * 0.78 + ' L' + w * 0.3 + ' ' + h * 0.5 + ' L' + w * 0.55 + ' ' + h * 0.7 + ' L' + w * 0.8 + ' ' + h * 0.45 + ' L' + w + ' ' + h * 0.65 + ' V' + h + ' H0Z" fill="rgba(0,0,0,0.25)"/>' +
      '<text x="50%" y="46%" font-family="sans-serif" font-size="' + Math.round(Math.min(w, h) / 12) + '" fill="rgba(255,255,255,0.9)" text-anchor="middle">' + label + '</text>' +
      '</svg>';
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }

  const L = [3, 2], P = [3, 4];
  const rows = [
    // date/time,             lat,      lng,      shape, place,                    region,                   caption, hue
    ['2026-11-14T10:05:00', 34.9671, 135.7727, L, 'Fushimi Inari, Kyoto', 'Kyoto, Japan', 'Thousands of torii gates. We walked about halfway up the mountain.', 10],
    ['2026-11-14T10:40:00', 34.9668, 135.7795, P, 'Fushimi Inari, Kyoto', 'Kyoto, Japan', '', 20],
    ['2026-11-14T10:52:00', 34.9665, 135.7799, P, 'Fushimi Inari, Kyoto', 'Kyoto, Japan', 'Fox statues everywhere', 30],
    ['2026-11-14T13:15:00', 34.9948, 135.7850, L, 'Kiyomizu-dera, Kyoto', 'Kyoto, Japan', 'Amazing sunset views over Kyoto. Quite crowded but totally worth the walk!', 25],
    ['2026-11-14T14:02:00', 34.9984, 135.7810, P, 'Higashiyama, Kyoto', 'Kyoto, Japan', '', 200],
    ['2026-11-14T18:30:00', 35.0037, 135.7751, L, 'Gion, Kyoto', 'Kyoto, Japan', 'Dinner on Pontocho alley', 280],
    ['2026-11-15T09:10:00', 35.0170, 135.6713, P, 'Arashiyama Bamboo Forest', 'Kyoto, Japan', '', 110],
    ['2026-11-15T09:25:00', 35.0158, 135.6729, P, 'Arashiyama Bamboo Forest', 'Kyoto, Japan', 'Got there at 8am to beat the crowds', 120],
    ['2026-11-15T11:00:00', 35.0094, 135.6778, L, 'Togetsukyo Bridge, Kyoto', 'Kyoto, Japan', '', 190],
    ['2026-11-15T15:45:00', 35.0394, 135.7292, P, 'Kinkaku-ji, Kyoto', 'Kyoto, Japan', 'The Golden Pavilion', 45],
    ['2026-11-15T16:20:00', null, null, L, '', '', 'Matcha break (phone had location off)', 90],
    ['2026-11-16T10:00:00', 34.6851, 135.8430, L, 'Nara Park', 'Nara, Japan', 'The deer bow if you bow first', 60],
    [null, 34.6890, 135.8398, P, 'Todai-ji, Nara', 'Nara, Japan', 'Undated scan from the film camera', 35],
    ['2026-11-16T14:30:00', 34.6890, 135.8398, L, 'Todai-ji, Nara', 'Nara, Japan', '', 15],
  ];

  const photos = rows.map(function (r, i) {
    const w = r[3][0] * 800, h = r[3][1] * 800;
    return {
      id: 'demo-' + (i + 1),
      name: 'IMG_' + (4100 + i) + '.JPG',
      w: w, h: h,
      takenAt: r[0],
      date: r[0] ? r[0].slice(0, 10) : '2026-11-16',
      lat: r[1], lng: r[2],
      gps: r[1] == null ? null : (i === 12 ? 'manual' : 'exif'),
      place: r[4], region: r[5], caption: r[6],
      src: art(r[4] || 'Photo ' + (i + 1), w / 4, h / 4, r[7]),
    };
  });

  window.PHOTO_MAP_DEMO = {
    trip: {
      slug: 'demo', title: 'Kyoto Holiday', count: photos.length,
      start: '2026-11-14', end: '2026-11-16', generatedAt: 'demo', complete: true,
    },
    photos: photos,
  };
})();
