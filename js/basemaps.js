/* Map styles shared by the family site and the admin page.
 *   map        CARTO Voyager: a quiet, warm, paper-like street map
 *   satellite  Esri World Imagery with place-name labels on top
 * The CARTO key is sent with every tile request, so it is public by nature,
 * like the rest of this site. The choice is remembered on this device and
 * applies to every map on the page. */
(function () {
  'use strict';

  const KEY = 'pm_basemap';
  const CARTO_KEY = 'cb1_5ivn_1_6edda1e392ce184998e2fb34';
  const STYLES = {
    map: {
      label: 'Map',
      // {r} becomes @2x on high-density screens for sharp labels.
      make: () => L.tileLayer('https://basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png?key=' + CARTO_KEY, {
        maxNativeZoom: 20,
        maxZoom: 20,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions">CARTO</a>',
      }),
    },
    satellite: {
      label: 'Satellite',
      make: () => L.layerGroup([
        L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
          maxNativeZoom: 18,
          maxZoom: 20,
          attribution: 'Imagery &copy; Esri, Maxar, Earthstar Geographics',
        }),
        L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}', {
          maxNativeZoom: 18,
          maxZoom: 20,
        }),
      ]),
    },
  };

  let current = 'map';
  try { if (localStorage.getItem(KEY) === 'satellite') current = 'satellite'; } catch (e) { /* ignore */ }

  const entries = []; // { map, layer }

  function apply(entry) {
    if (entry.layer) entry.map.removeLayer(entry.layer);
    entry.layer = STYLES[current].make().addTo(entry.map);
  }

  function set(style) {
    if (!STYLES[style] || style === current) return;
    current = style;
    try { localStorage.setItem(KEY, style); } catch (e) { /* ignore */ }
    entries.forEach(apply);
    document.querySelectorAll('.basemap-btn').forEach(updateButton);
  }

  function other() { return current === 'map' ? 'satellite' : 'map'; }

  function updateButton(btn) {
    const next = other();
    btn.textContent = STYLES[next].label;
    btn.setAttribute('aria-label', 'Switch to ' + STYLES[next].label.toLowerCase() + ' view');
    btn.classList.toggle('to-satellite', next === 'satellite');
  }

  const Toggle = L.Control.extend({
    onAdd: function () {
      const btn = L.DomUtil.create('button', 'basemap-btn');
      btn.type = 'button';
      updateButton(btn);
      L.DomEvent.disableClickPropagation(btn);
      L.DomEvent.on(btn, 'click', e => { L.DomEvent.preventDefault(e); set(other()); });
      return btn;
    },
  });

  /** Gives a Leaflet map the current style and, optionally, a toggle button. */
  function attach(map, togglePosition) {
    const entry = { map: map, layer: null };
    entries.push(entry);
    apply(entry);
    if (togglePosition) new Toggle({ position: togglePosition }).addTo(map);
  }

  window.PhotoMapBasemaps = { attach: attach, set: set, current: () => current };
})();
