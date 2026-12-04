import type { FeatureCollection } from 'geojson';
import type { ExpressionSpecification, FilterSpecification, GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';
import { city } from '../../city.config';
import { alertForDeparture } from './alerts';
import { calendar, convert, getJson, loadAlerts } from './client';
import { poleHash } from './text';
import { hhmm, upcoming, zonedNow } from './time';
import type { BoardRow, StopData } from './types';
import { busCount, cumulative, vehiclesAt, type Vehicle, type VehicleData } from './vehicles';

const dark = () => document.documentElement.dataset.theme === 'dark';
const styleUrl = () => `https://tiles.openfreemap.org/styles/${dark() ? 'dark' : 'positron'}`;

function boundsOf(geo: FeatureCollection): [number, number, number, number] {
  const b: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const f of geo.features) {
    if (f.geometry.type !== 'Point') continue;
    const [x, y] = f.geometry.coordinates as [number, number];
    b[0] = Math.min(b[0], x);
    b[1] = Math.min(b[1], y);
    b[2] = Math.max(b[2], x);
    b[3] = Math.max(b[3], y);
  }
  return b;
}

/** Nazivi u OpenFreeMap stilovima su preblijedi; ovdje im je kontrast prema podlozi iznad 4.5:1. */
function legibleLabels(map: MapLibreMap) {
  const [text, halo] = dark() ? ['#b4bbc4', '#0c0c0c'] : ['#454d56', '#ffffff'];
  for (const layer of map.getStyle().layers) {
    if (layer.type !== 'symbol' || !layer.layout?.['text-field']) continue;
    map.setPaintProperty(layer.id, 'text-color', text);
    map.setPaintProperty(layer.id, 'text-halo-color', halo);
    map.setPaintProperty(layer.id, 'text-opacity', 1);
  }
}

/** Nazivi ispisani na karti u odabranom jeziku. */
const localized = (geo: FeatureCollection): FeatureCollection => ({
  ...geo,
  features: geo.features.map((f) => (f.properties?.label ? { ...f, properties: { ...f.properties, label: convert(f.properties.label) } } : f)),
});

function addLayers(map: MapLibreMap, geo: FeatureCollection, full: boolean) {
  if (map.getSource('net')) return;
  map.addSource('net', { type: 'geojson', data: localized(geo) });
  map.addLayer({
    id: 'routes', type: 'line', source: 'net', filter: ['==', ['get', 'kind'], 'line'],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': ['get', 'color'], 'line-width': ['interpolate', ['linear'], ['zoom'], 9, 2, 14, full ? 4 : 5] },
  });
  map.addLayer({
    id: 'walk', type: 'line', source: 'net', filter: ['==', ['get', 'kind'], 'walk'],
    paint: { 'line-color': dark() ? '#b4bbc4' : '#565e68', 'line-width': 4, 'line-dasharray': [1, 1] },
  });
  map.addLayer({
    id: 'here', type: 'circle', source: 'net', filter: ['==', ['get', 'kind'], 'here'],
    paint: { 'circle-radius': 8, 'circle-color': '#1d4ed8', 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 3 },
  });
  map.addLayer({
    id: 'stops', type: 'circle', source: 'net', filter: ['==', ['get', 'kind'], 'stop'],
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 1, 12, 3.5, 15, 7],
      'circle-color': '#ffffff',
      'circle-stroke-color': ['get', 'color'],
      'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 9, 0.5, 12, 2],
    },
  });
}

/** Karta stanice: pločice s brojem stajališta (ili logom ako je stajalište jedno), uvijek vidljive. */
function addPoles(map: MapLibreMap) {
  if (map.getLayer('stop-pins')) return;
  map.setLayoutProperty('stops', 'visibility', 'none');
  map.addLayer({
    id: 'stop-pins', type: 'symbol', source: 'net', filter: ['==', ['get', 'kind'], 'stop'],
    layout: { 'icon-image': 'pole-0-', 'icon-anchor': 'bottom', 'icon-allow-overlap': true, 'icon-ignore-placement': true },
  });
  paintPoles(map);
  reparse(map, 'stop-pins');
}

function addLabels(map: MapLibreMap) {
  if (map.getLayer('labels')) return;
  map.addLayer({
    id: 'labels', type: 'symbol', source: 'net', filter: ['!=', ['coalesce', ['get', 'label'], ''], ''],
    layout: {
      'text-field': ['get', 'label'], 'text-font': ['Noto Sans Bold'], 'text-size': 14, 'text-max-width': 9,
      'text-variable-anchor': ['top', 'bottom', 'left', 'right'], 'text-radial-offset': 1.2,
    },
    paint: { 'text-color': dark() ? '#ffffff' : '#16191d', 'text-halo-color': dark() ? '#0c0c0c' : '#ffffff', 'text-halo-width': 2 },
  });
}

function paintPoles(map: MapLibreMap) {
  if (!map.getLayer('stop-pins')) return;
  // Na voznom redu su istaknuta stajališta smjera, na stanici ono iz adrese. Jedino stajalište je uvijek istaknuto.
  const fixed = map.getContainer().dataset.on;
  const ids = (fixed ?? location.hash.replace(poleHash(''), '')).split(' ');
  const on: ExpressionSpecification = ['in', ['get', 'pole'], ['literal', ['', ...ids]]];
  map.setLayoutProperty('stop-pins', 'icon-image', ['concat', 'pole-', ['case', on, '1', '0'], '-', ['get', 'num']]);
}

/** MapLibre se u skrivenom elementu postavi na 400×300 i tako ostane, pa se čeka da element dobije veličinu. */
function whenSized(el: HTMLElement): Promise<void> {
  if (el.clientWidth) return Promise.resolve();
  return new Promise((resolve) => {
    const ro = new ResizeObserver(() => {
      if (!el.clientWidth) return;
      ro.disconnect();
      resolve();
    });
    ro.observe(el);
  });
}

/** Nakon toliko ms bez karte (npr. ad-blocker zaustavi dio skripte) nudi se ponovni pokušaj. */
const MAP_TIMEOUT = 20000;

/** Poruka da karta nije stigla, s gumbom koji ponovno učitava stranicu. */
function mapFailed(note: Element) {
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.className = 'map-retry';
  retry.textContent = 'Pokušaj ponovno';
  retry.addEventListener('click', () => location.reload());
  const box = document.createElement('span');
  box.append('Karta se nije učitala. ', retry);
  note.replaceChildren(box);
}

export async function mountMap(el: HTMLElement, given?: FeatureCollection) {
  const note = el.querySelector('.map-note');
  // Ako se karta zaglavi, ne piše zauvijek "učitava"; stigne li kasnije, note.remove() makne i ovu poruku.
  const timer = setTimeout(() => { if (note?.isConnected) mapFailed(note); }, MAP_TIMEOUT);
  try {
    const [gl, worker, , geo] = await Promise.all([
      import('maplibre-gl'),
      import('maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url'),
      import('maplibre-gl/dist/maplibre-gl.css'),
      given ?? getJson<FeatureCollection>(el.dataset.src!),
    ]);
    gl.setWorkerUrl(worker.default);
    await whenSized(el);
    const full = el.classList.contains('full');
    const poles = el.classList.contains('poles');
    const bounds = boundsOf(geo);
    const map = new gl.Map({
      container: el, style: styleUrl(), bounds, fitBoundsOptions: { padding: given ? { top: 50, right: 60, bottom: 70, left: 60 } : poles ? { top: 45, right: 70, bottom: 60, left: 70 } : 40, maxZoom: 16.5 },
      cooperativeGestures: !full, attributionControl: { compact: true },
      locale: {
        'CooperativeGesturesHandler.WindowsHelpText': 'Za zumiranje drži Ctrl i okreći kotačić',
        'CooperativeGesturesHandler.MacHelpText': 'Za zumiranje drži ⌘ i okreći kotačić',
        'CooperativeGesturesHandler.MobileHelpText': 'Kartu pomiči s dva prsta',
        'GeolocateControl.FindMyLocation': 'Moja lokacija',
        'GeolocateControl.LocationNotAvailable': 'Lokacija nije dostupna',
        'AttributionControl.ToggleAttribution': 'Izvor karte',
        'Map.Title': 'Karta',
        'NavigationControl.ZoomIn': 'Povećaj',
        'NavigationControl.ZoomOut': 'Smanji',
        'NavigationControl.ResetBearing': 'Okreni kartu prema sjeveru',
        'FullscreenControl.Enter': 'Cijeli zaslon',
        'FullscreenControl.Exit': 'Izađi iz cijelog zaslona',
      },
    });
    clearTimeout(timer);
    note?.remove();
    const settings = full ? wireSettings(map, el) : null;
    map.addControl(new gl.NavigationControl({ showCompass: full, visualizePitch: full }), 'top-right');
    if (full) {
      map.addControl(new gl.FullscreenControl({ container: el }), 'top-right');
      map.addControl(new gl.GeolocateControl({ trackUserLocation: true }), 'top-right');
    }

    map.on('styleimagemissing', (e) => {
      const m = /^pole-([01])-(\d*)$/.exec(e.id);
      if (!m || map.hasImage(e.id)) return;
      const { image, ratio } = pinImage({ plate: 30, on: m[1] === '1', text: m[2] });
      map.addImage(e.id, image, { pixelRatio: ratio });
    });
    map.on('style.load', () => {
      legibleLabels(map);
      addLayers(map, geo, full);
      if (poles) addPoles(map);
      else addStopPins(map);
      if (given) addLabels(map);
    });
    // Na uskoj karti otvorena napomena o izvoru prekriva stajališta; ostaje gumb (i).
    if (poles && el.clientWidth < 500) map.once('load', () => {
      const box = el.querySelector('.maplibregl-ctrl-attrib');
      box?.classList.remove('maplibregl-compact-show');
      box?.removeAttribute('open');
    });
    if (poles) addEventListener('hashchange', () => paintPoles(map));
    addEventListener('jezikchange', () => map.getSource<GeoJSONSource>('net')?.setData(localized(geo)));
    addEventListener('themechange', () => map.setStyle(styleUrl()));

    // Stanica svugdje otvara najbliže polaske.
    const show = (at: [number, number], props: Record<string, string>) => openStop(map, gl.Popup, at, props);
    for (const layer of ['stops', 'stop-pins']) {
      map.on('click', layer, (e) => {
        const f = e.features?.[0];
        if (f?.geometry.type !== 'Point') return;
        // Bus iznad stanice ima svoj oblačić.
        if (map.getLayer('buses') && map.queryRenderedFeatures(e.point, { layers: ['buses'] }).length) return;
        if (poles && el.dataset.on === undefined) {
          if (f.properties.pole) location.hash = poleHash(f.properties.pole);
          return;
        }
        show(f.geometry.coordinates as [number, number], f.properties as Record<string, string>);
      });
      map.on('mouseenter', layer, () => { map.getCanvas().style.cursor = 'pointer'; });
      map.on('mouseleave', layer, () => { map.getCanvas().style.cursor = ''; });
    }

    const wanted = new URLSearchParams(location.search).get('stanica');
    const target = wanted && geo.features.find((f) => f.properties?.kind === 'stop' && f.properties.slug === wanted);
    if (target && target.geometry.type === 'Point') {
      const at = target.geometry.coordinates as [number, number];
      map.jumpTo({ center: at, zoom: 15 });
      map.once('load', () => show(at, target.properties as Record<string, string>));
    }

    if (full) wireFilter(map, wireBuses(map, gl.Popup, settings!), settings!);
  } catch (e) {
    console.error(e);
    clearTimeout(timer);
    if (note) mapFailed(note);
  }
}

/**
 * /karta: bez odabira samo busevi i stanice. Gumb linije ili klik na bus ostavlja tu liniju:
 * trasu, njezine stanice i buseve. Klik na prazno mjesto poništava odabir koji je došao s busa.
 */
function wireFilter(map: MapLibreMap, buses: Buses, settings: Settings) {
  const buttons = [...document.querySelectorAll<HTMLButtonElement>('[data-line]')];
  let fromBus = false;
  const apply = () => {
    const slug = buttons.find((b) => b.getAttribute('aria-pressed') === 'true')?.dataset.line;
    for (const b of buttons) b.classList.toggle('off', !!slug && b.dataset.line !== slug);
    buses.show(slug);
    if (!map.getLayer('routes')) return;
    const onLine: ExpressionSpecification = ['in', `,${slug},`, ['concat', ',', ['get', 'lines'], ',']];
    const routes: FilterSpecification = slug
      ? ['all', ['==', ['get', 'kind'], 'line'], ['==', ['get', 'slug'], slug]]
      : ['all', ['==', ['get', 'kind'], 'line'], ['literal', settings.on.routes]];
    const stops: FilterSpecification = slug
      ? ['all', ['==', ['get', 'kind'], 'stop'], onLine]
      : ['==', ['get', 'kind'], 'stop'];
    map.setFilter('routes', routes);
    map.setFilter('stops', stops);
    if (map.getLayer('stop-pins')) map.setFilter('stop-pins', stops);
  };
  const select = (slug: string | undefined, bus = false) => {
    fromBus = bus && !!slug;
    for (const x of buttons) x.setAttribute('aria-pressed', String(x.dataset.line === slug));
    apply();
  };
  for (const b of buttons) {
    b.addEventListener('click', () => select(b.getAttribute('aria-pressed') === 'true' ? undefined : b.dataset.line));
  }
  buses.onPick = (slug) => select(slug, true);
  map.on('click', (e) => {
    if (!fromBus) return;
    const layers = ['buses', 'stops', 'stop-pins'].filter((id) => map.getLayer(id));
    if (!map.queryRenderedFeatures(e.point, { layers }).length) select(undefined);
  });
  map.on('style.load', apply);
  settings.onChange.push(apply);
}

/* ---------- postavke karte na /karta ---------- */

type LayerKey = 'buses' | 'stops' | 'routes';

interface Settings {
  on: Record<LayerKey, boolean>;
  onChange: (() => void)[];
  /** Brojač buseva u kutu karte. */
  counter: HTMLElement;
}

const SETTINGS_KEY = 'karta-slojevi';

/** Sloj -> slojevi MapLibrea koje skriva. Trase se ne skrivaju ovdje: bez odabrane linije ih filtrira wireFilter. */
const LAYER_IDS: Record<LayerKey, string[]> = { buses: ['buses'], stops: ['stops', 'stop-pins'], routes: [] };

/** Zupčanik s panelom slojeva i brojač buseva, kao na kartama vozila uživo. */
function wireSettings(map: MapLibreMap, root: HTMLElement): Settings {
  const on: Record<LayerKey, boolean> = { buses: true, stops: true, routes: false };
  try {
    Object.assign(on, JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}'));
  } catch { /* privatni način rada */ }
  const settings: Settings = { on, onChange: [], counter: el('div', 'map-counter') };

  const visibility = () => {
    for (const key of Object.keys(LAYER_IDS) as LayerKey[]) {
      for (const id of LAYER_IDS[key]) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on[key] ? 'visible' : 'none');
    }
  };
  map.on('style.load', visibility);

  // Brojač: ikona busa i broj buseva na karti.
  settings.counter.setAttribute('role', 'status');
  root.append(settings.counter);

  const gear = el('button', 'map-gear');
  gear.type = 'button';
  gear.title = 'Postavke karte';
  gear.setAttribute('aria-label', 'Postavke karte');
  gear.setAttribute('aria-expanded', 'false');
  gear.append(svgIcon('M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z'));
  const gearBox = el('div', 'maplibregl-ctrl map-gear-ctrl', gear);
  map.addControl({ onAdd: () => gearBox, onRemove: () => gearBox.remove() }, 'top-right');

  const close = el('button', 'map-panel-close', '×');
  close.type = 'button';
  close.setAttribute('aria-label', 'Zatvori postavke');
  const tile = (key: LayerKey, label: string, pic: HTMLElement) => {
    const b = el('button', 'map-layer', pic, el('span', '', label));
    b.type = 'button';
    b.setAttribute('aria-pressed', String(on[key]));
    b.addEventListener('click', () => {
      on[key] = !on[key];
      b.setAttribute('aria-pressed', String(on[key]));
      try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(on)); } catch { /* ne pamti se */ }
      visibility();
      for (const f of settings.onChange) f();
    });
    return b;
  };
  const busPic = el('span', 'map-layer-pic map-layer-bus', el('b', '', '8'));
  const stopPic = el('span', 'map-layer-pic', stopIcon());
  const routePic = el('span', 'map-layer-pic map-layer-route', svgIcon('M6 21a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM18 8a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM8.5 18.5H15a3.5 3.5 0 0 0 0-7H9a3 3 0 0 1 0-6h6.5'));
  const title = el('h2', '', 'Postavke karte');
  title.id = 'map-panel-title';
  const panel = el('div', 'map-panel', el('div', 'map-panel-head', title, close),
    el('h3', '', 'Slojevi'),
    tile('buses', 'Busevi', busPic),
    tile('stops', 'Stanice', stopPic),
    tile('routes', 'Trase svih linija', routePic),
    el('p', 'map-panel-note', 'Trasa odabrane linije vidi se uvijek. Položaji buseva su procjena prema voznom redu.'));
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-labelledby', 'map-panel-title');
  panel.hidden = true;
  root.append(panel);

  const toggle = (open: boolean) => {
    panel.hidden = !open;
    gear.setAttribute('aria-expanded', String(open));
    root.classList.toggle('panel-open', open);
    (open ? close : gear).focus();
  };
  gear.addEventListener('click', () => toggle(gear.getAttribute('aria-expanded') !== 'true'));
  close.addEventListener('click', () => toggle(false));
  panel.addEventListener('keydown', (e) => { if (e.key === 'Escape') toggle(false); });
  return settings;
}

function svgIcon(d: string) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', d);
  svg.append(path);
  return svg;
}

/* ---------- stanice na /karta ---------- */

const STOP_BLUE = '#1f4fd0';
/** Natpis BUS / БУС iz public/icon.svg (32 × 32). */
const LOGO = 'M4.600 5.500h2.800a2.100 2.100 0 0 1 0 4.200H4.600h3.200a2.200 2.200 0 0 1 0 4.400H4.600zM13.200 4.500v6.800a2.800 2.800 0 0 0 5.600 0V4.500M27.400 7.200c-.4-1.100-1.300-1.700-2.500-1.700-1.600 0-2.700.8-2.700 2.100 0 2.900 5.500 1.500 5.500 4.400 0 1.300-1.100 2.100-2.700 2.100-1.500 0-2.600-.7-3-1.900M10 18.500H4.600v8.100h3a2.400 2.400 0 0 0 0-4.800h-3M13 17.600l3.100 5.500M19.200 17.600l-3.800 7.500c-.5 1-1.100 1.500-2.300 1.500M27.600 20.400a3 3 0 0 0-2.500-1.900c-1.900 0-3 1.700-3 4s1.100 4.100 3 4.100a3 3 0 0 0 2.500-1.900';
/** Stanice su točke dok je karta daleko, a pribadače kad se približi. */
const PIN_ZOOM = 13.5;

/** Pločica stanice sa šiljkom: logo BUS/БУС ili broj stajališta; istaknuta je žuta. */
function pinImage({ plate = 24, on = false, text = '' } = {}) {
  const ratio = 2;
  const w = plate + 4;
  const h = plate + 12;
  const [fill, ink] = on ? ['#ffc61a', '#16191d'] : [STOP_BLUE, '#ffffff'];
  const ctx = document.createElement('canvas').getContext('2d')!;
  ctx.canvas.width = w * ratio;
  ctx.canvas.height = h * ratio;
  ctx.scale(ratio, ratio);
  const x = 2;
  const y = 2;
  ctx.beginPath();
  ctx.roundRect(x, y, plate, plate, 3);
  ctx.moveTo(w / 2 - 5, y + plate);
  ctx.lineTo(w / 2, h - 1.5);
  ctx.lineTo(w / 2 + 5, y + plate);
  ctx.closePath();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.35)';
  ctx.shadowBlur = 3;
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.lineWidth = 1.5;
  ctx.lineJoin = 'round';
  ctx.strokeStyle = on ? '#16191d' : '#ffffff';
  ctx.stroke();
  // Ponovno ispuni, da se rub između pločice i šiljka ne vidi.
  ctx.fillRect(w / 2 - 4, y + plate - 2, 8, 3);
  if (text) {
    ctx.fillStyle = ink;
    ctx.font = `700 ${Math.round(plate * 0.62)}px Inter, 'Segoe UI', Roboto, Arial, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, w / 2, y + plate / 2 + 1);
  } else {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(plate / 32, plate / 32);
    ctx.strokeStyle = ink;
    ctx.lineWidth = 2.4;
    ctx.stroke(new Path2D(LOGO));
    ctx.restore();
  }
  return { image: ctx.getImageData(0, 0, w * ratio, h * ratio), ratio };
}

function addStopPins(map: MapLibreMap) {
  if (map.getLayer('stop-pins')) return;
  map.setPaintProperty('stops', 'circle-color', STOP_BLUE);
  map.setPaintProperty('stops', 'circle-stroke-color', '#ffffff');
  map.setPaintProperty('stops', 'circle-radius', ['interpolate', ['linear'], ['zoom'], 9, 1.5, PIN_ZOOM, 4.5]);
  map.setPaintProperty('stops', 'circle-stroke-width', ['interpolate', ['linear'], ['zoom'], 9, 0.5, PIN_ZOOM, 1.5]);
  map.setLayerZoomRange('stops', 0, PIN_ZOOM);
  if (!map.hasImage('stop-pin')) {
    const { image, ratio } = pinImage();
    map.addImage('stop-pin', image, { pixelRatio: ratio });
  }
  map.addLayer({
    id: 'stop-pins', type: 'symbol', source: 'net', minzoom: PIN_ZOOM, filter: ['==', ['get', 'kind'], 'stop'],
    layout: { 'icon-image': 'stop-pin', 'icon-anchor': 'bottom', 'icon-allow-overlap': true, 'icon-ignore-placement': true },
  });
  reparse(map, 'stop-pins');
}

/**
 * Simbolni sloj dodan na izvor koji se još učitava MapLibre ponekad ne obradi (ostane prazan)
 * dok mu se nešto ne promijeni. Nakon prvog smirivanja karte filter se postavi ponovno, omotan u 'all'.
 */
function reparse(map: MapLibreMap, id: string) {
  map.once('idle', () => {
    const f = map.getLayer(id) && map.getFilter(id);
    if (f) map.setFilter(id, ['all', f] as FilterSpecification);
  });
}

const DEPARTURES = 5;

/** Oblačić stanice: najbliži polasci s tog stajališta. */
function openStop(map: MapLibreMap, Popup: typeof import('maplibre-gl').Popup, at: [number, number], props: Record<string, string>) {
  const { slug, name, pole, num, side } = props as { slug: string; name: string; pole: string; num: string; side: string };
  const href = `/stanica/${slug}${pole ? poleHash(pole) : ''}`;
  const title = el('a', '', name);
  title.href = href;
  const head = el('div', 'dark-card-head', stopIcon(), el('span', '', title, ...(side ? [el('span', 'dark-card-side', side)] : [])));
  const body = el('div', 'stop-pop-body', el('p', 'stop-pop-note', 'Učitavam polaske…'));
  const box = el('div', 'dark-card stop-pop', head, body);
  const popup = new Popup({ offset: [0, -30], maxWidth: '22rem', className: 'dark-popup' }).setLngLat(at).setDOMContent(box).addTo(map);

  Promise.all([getJson<StopData>(`/data/stanica/${encodeURIComponent(slug)}.json`), loadAlerts()]).then(([data, alerts]) => {
    if (!popup.isOpen()) return;
    const rows: BoardRow[] = num ? data.rows.filter((r) => r.pole === Number(num) - 1) : data.rows;
    const now = zonedNow(city.timeZone);
    const next = upcoming(calendar, now, rows, DEPARTURES);
    const list = el('ul', 'stop-pop-rows', ...next.map((u) => {
      const line = el('b', '', u.row.line.short);
      line.setAttribute('translate', 'no');
      line.style.borderLeftColor = u.row.line.color;
      const to = el('a', '', u.row.to);
      to.href = `/linija/${u.row.line.slug}`;
      const time = el('a', 'stop-pop-time', hhmm(u.clock));
      time.href = href;
      const when = u.day > 0 ? (u.day === 1 ? 'sutra' : '') : u.wait < 60 ? `za ${u.wait} min` : '';
      // Obavijest za liniju (ovdje ili na trasi): ikona uz vrijeme, tekst je na stranici stanice.
      const alert = alertForDeparture(alerts, u.row.line.slug, slug);
      const mark = alert ? alertMark(alert.header, alert.severity, href) : el('span', '');
      return el('li', '', line, to, el('span', 'stop-pop-wait', when), mark, time);
    }));
    // Linije koje staju ovdje, a nisu među najbližim polascima.
    const shown = new Set(next.map((u) => u.row.line.slug));
    const others = [...new Map(rows.map((r) => [r.line.slug, r.line])).values()].filter((l) => !shown.has(l.slug));
    const more = el('div', 'stop-pop-lines', ...others.map((l) => {
      const a = el('a', '', l.short);
      a.href = `/linija/${l.slug}/stanica/${slug}`;
      a.setAttribute('translate', 'no');
      a.style.borderLeftColor = l.color;
      return a;
    }));
    body.replaceChildren(
      el('p', 'stop-pop-note', next.length ? 'Najbliži polasci:' : 'Nema polazaka u idućih 7 dana.'),
      ...(next.length ? [list] : []),
      ...(next.length && others.length ? [el('p', 'stop-pop-note stop-pop-others', 'Ostale linije na ovoj stanici:'), more] : []),
    );
  }).catch(() => {
    body.replaceChildren(el('p', 'stop-pop-note', 'Polasci se nisu učitali.'));
  });
}

/** Trokut obavijesti u oblačiću; vodi na stanicu, gdje je cijeli tekst. */
function alertMark(label: string, severity: string, href: string) {
  const a = el('a', `stop-pop-alert alert-${severity}`);
  a.href = href;
  a.title = label;
  a.setAttribute('aria-label', `Obavijest: ${label}`);
  a.setAttribute('translate', 'no'); // tekst obavijesti ostaje kakav je napisan
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const tri = document.createElementNS(SVG, 'path');
  tri.setAttribute('d', 'M12 3.5 22 20.5H2z');
  tri.setAttribute('fill', 'currentColor');
  tri.setAttribute('stroke', 'currentColor');
  tri.setAttribute('stroke-width', '2');
  tri.setAttribute('stroke-linejoin', 'round');
  const bar = document.createElementNS(SVG, 'path');
  bar.setAttribute('d', 'M12 10v4.5');
  bar.setAttribute('stroke', '#fff');
  bar.setAttribute('stroke-width', '2.2');
  bar.setAttribute('stroke-linecap', 'round');
  const dot = document.createElementNS(SVG, 'circle');
  dot.setAttribute('cx', '12');
  dot.setAttribute('cy', '17.4');
  dot.setAttribute('r', '1.25');
  dot.setAttribute('fill', '#fff');
  svg.append(tri, bar, dot);
  a.append(svg);
  return a;
}

/** Logo stranice (BUS / БУС) kao ikona stanice. */
function stopIcon() {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 32 32');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'stop-pop-icon');
  const rect = document.createElementNS(SVG, 'rect');
  rect.setAttribute('width', '32');
  rect.setAttribute('height', '32');
  rect.setAttribute('rx', '4');
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', LOGO);
  svg.append(rect, path);
  return svg;
}

/* ---------- busevi ---------- */

interface Buses {
  show(slug: string | undefined): void;
  onPick?: (slug: string) => void;
}

/** Bus: bijeli krug s obrubom u boji linije i strelicom u smjeru vožnje. Broj linije je poseban tekst, da se ne okreće. */
function busImage(color: string) {
  const ratio = 2;
  const size = 50 * ratio;
  const c = size / 2;
  const r = 14.5 * ratio;
  const ring = 3.5 * ratio;
  const ctx = document.createElement('canvas').getContext('2d')!;
  ctx.canvas.width = ctx.canvas.height = size;
  // Strelica iznad kruga; slika se okreće prema smjeru vožnje.
  ctx.beginPath();
  ctx.moveTo(c, c - r - ring / 2 - 8.5 * ratio);
  ctx.lineTo(c + 7 * ratio, c - r);
  ctx.lineTo(c - 7 * ratio, c - r);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1.5 * ratio;
  ctx.lineJoin = 'round';
  ctx.stroke();
  ctx.fill();
  ctx.beginPath();
  ctx.arc(c, c, r, 0, 2 * Math.PI);
  ctx.shadowColor = 'rgba(0, 0, 0, 0.4)';
  ctx.shadowBlur = 4 * ratio;
  ctx.shadowOffsetY = 1 * ratio;
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.lineWidth = ring;
  ctx.strokeStyle = color;
  ctx.stroke();
  return { image: ctx.getImageData(0, 0, size, size), ratio };
}

const nowMinutes = () => {
  const at = new Date();
  const now = zonedNow(city.timeZone, at);
  return { date: now.date, minutes: now.minutes + (at.getSeconds() + at.getMilliseconds() / 1000) / 60 };
};

const SVG = 'http://www.w3.org/2000/svg';
const ICONS = {
  bus: 'M5 4h14v13H5zM5 11h14M8 17v3M16 17v3',
  prev: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
  next: 'M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10z',
  end: 'M6 21V4M6 4h11l-2 4 2 4H6',
};

function icon(name: keyof typeof ICONS, cls = '') {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  if (cls) svg.setAttribute('class', cls);
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, ...kids: (Node | string)[]) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  e.append(...kids);
  return e;
}

/** Oblačić busa: linija i odredište, kad stiže na sljedeću stanicu, prošla, sljedeća i zadnja stanica. */
function busCard(data: VehicleData, v: Vehicle): { key: string; node: HTMLElement } {
  const [, , , , times, stops] = data.trips[v.trip]!;
  const at = (k: number) => ({ name: data.stops[stops[k]!]!, m: times[k * 2]! });
  const prev = at(v.leg);
  const last = stops.length - 1;
  const next = at(Math.min(v.leg + 1, last));
  const end = at(last);
  const wait = Math.ceil(next.m - v.t);
  const strip = wait <= 0 ? `Stiže na stanicu ${next.name}` : `Sljedeća stanica za ${wait} min`;
  const key = `${v.trip}|${v.leg}|${strip}`;

  const short = el('b', '', v.line.short);
  short.setAttribute('translate', 'no');
  const head = el('div', 'dark-card-head', icon('bus'), short, el('span', 'bus-card-arrow', '›'), el('span', '', v.headsign));
  const bar = wait <= 0
    ? el('p', 'bus-card-strip', 'Stiže na stanicu ', el('b', '', next.name))
    : el('p', 'bus-card-strip', 'Sljedeća stanica za ', el('b', '', `${wait} min`));
  bar.style.background = v.line.color;
  bar.style.color = v.line.text;
  const row = (name: keyof typeof ICONS, label: string, stop: { name: string; m: number }, cls = '') => {
    const li = el('li', cls, icon(name), el('span', '', el('span', 'sr-only', `${label}: `), stop.name), el('time', '', hhmm(stop.m)));
    return li;
  };
  const rows = el('ul', 'bus-card-rows',
    row('prev', 'Prošla stanica', prev),
    ...(v.leg + 1 < last ? [row('next', 'Sljedeća stanica', next, 'next')] : []),
    row('end', 'Zadnja stanica', end, v.leg + 1 >= last ? 'next' : ''));
  const link = el('a', '', 'Vozni red linije');
  link.href = `/linija/${v.line.slug}`;
  const foot = el('p', 'bus-card-foot', el('span', '', 'Procjena prema voznom redu, ne GPS'), link);
  return { key, node: el('div', 'dark-card bus-card', head, bar, rows, foot) };
}

function wireBuses(map: MapLibreMap, Popup: typeof import('maplibre-gl').Popup, settings: Settings): Buses {
  const status = settings.counter;
  const count = el('b', '', '–');
  status.append(svgIcon(ICONS.bus), count, el('span', 'map-counter-note', 'po voznom redu'));
  status.title = 'Busevi se učitavaju…';
  const empty: FeatureCollection = { type: 'FeatureCollection', features: [] };
  let data: VehicleData | null = null;
  let cums: number[][] = [];
  let list: Vehicle[] = [];
  let slug: string | undefined;
  let open: { trip: number; slug: string; key: string; popup: InstanceType<typeof Popup> } | null = null;

  const filter = () => {
    if (map.getLayer('buses')) map.setFilter('buses', slug ? ['==', ['get', 'slug'], slug] : null);
  };

  const addLayer = () => {
    if (map.getSource('buses')) return;
    map.addSource('buses', { type: 'geojson', data: empty });
    map.addLayer({
      id: 'buses', type: 'symbol', source: 'buses',
      layout: {
        'icon-image': ['concat', 'bus-', ['get', 'color']], 'icon-rotate': ['get', 'bearing'], 'icon-rotation-alignment': 'map',
        'icon-allow-overlap': true, 'icon-ignore-placement': true,
        'text-field': ['get', 'short'], 'text-font': ['Noto Sans Bold'], 'text-size': ['case', ['>', ['length', ['get', 'short']], 2], 11, 14],
        'text-allow-overlap': true, 'text-ignore-placement': true, 'text-offset': [0, 0.1],
      },
      paint: { 'text-color': '#16191d' },
    });
    filter();
  };

  const card = (v: Vehicle) => {
    if (!open || !data) return;
    const { key, node } = busCard(data, v);
    if (key !== open.key) {
      open.key = key;
      open.popup.setDOMContent(node);
    }
    open.popup.setLngLat(v.at);
  };

  const tick = () => {
    if (!data || document.hidden) return;
    const { date, minutes } = nowMinutes();
    list = vehiclesAt(data, calendar, date, minutes, cums);
    map.getSource<GeoJSONSource>('buses')?.setData({
      type: 'FeatureCollection',
      features: list.map((v) => ({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: v.at },
        properties: { trip: v.trip, slug: v.line.slug, short: v.line.short, color: v.line.color, bearing: v.bearing },
      })),
    });
    if (open) {
      const bus = list.find((v) => v.trip === open!.trip);
      if (bus) card(bus);
      else open.popup.remove();
    }
    const short = data.lines.find((l) => l.slug === slug)?.short;
    const n = list.filter((v) => !slug || v.line.slug === slug).length;
    const text = short
      ? (n ? `Linija ${short}: ${busCount(n)} na trasi` : `Linija ${short} sada ne vozi`)
      : (n ? `Sada vozi ${busCount(n)}` : 'Sada ne vozi nijedan bus');
    if (status.title !== text) {
      status.title = text;
      status.setAttribute('aria-label', `${text}, procjena prema voznom redu`);
      count.textContent = String(n);
    }
  };

  map.on('styleimagemissing', (e) => {
    if (!e.id.startsWith('bus-#') || map.hasImage(e.id)) return;
    const { image, ratio } = busImage(e.id.slice(4));
    map.addImage(e.id, image, { pixelRatio: ratio });
  });
  map.on('style.load', () => { addLayer(); tick(); });

  const buses: Buses = {
    show(next) {
      slug = next;
      filter();
      if (open && slug && open.slug !== slug) open.popup.remove();
      tick();
    },
  };

  map.on('click', 'buses', (e) => {
    const trip = e.features?.[0]?.properties.trip as number | undefined;
    const bus = list.find((v) => v.trip === trip);
    if (!bus) return;
    buses.onPick?.(bus.line.slug);
    open?.popup.remove();
    const popup = new Popup({ offset: 22, maxWidth: '20rem', className: 'dark-popup' });
    const mine = { trip: bus.trip, slug: bus.line.slug, key: '', popup };
    open = mine;
    card(bus);
    popup.addTo(map);
    popup.on('close', () => { if (open === mine) open = null; });
  });
  map.on('mouseenter', 'buses', () => { map.getCanvas().style.cursor = 'pointer'; });
  map.on('mouseleave', 'buses', () => { map.getCanvas().style.cursor = ''; });

  getJson<VehicleData>('/data/vozila.json').then((d) => {
    data = d;
    cums = d.shapes.map(cumulative);
    tick();
    setInterval(tick, 1000);
    document.addEventListener('visibilitychange', tick);
  }).catch((e) => {
    console.error(e);
    status.title = 'Busevi se nisu učitali.';
    count.textContent = '!';
  });
  return buses;
}
