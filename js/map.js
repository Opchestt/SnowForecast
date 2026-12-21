// Snow map: resorts as coloured dots, plus a smooth colour field around them
// so each area shows how much snow fell (or will fall) nearby.
// MapLibre GL (vendored) and OpenFreeMap's free vector basemap are loaded only
// when the map is first opened.

// Lower bound (cm) and colour of each band, light to heavy.
export const SNOW_SCALE = [
  [1, '#bfe0ff'], [5, '#86c2ff'], [10, '#4d9dfb'], [20, '#2563eb'],
  [30, '#2a37b8'], [50, '#6d28c9'], [80, '#b4259f'], [120, '#e3245f'],
];

/** Index of the band for a value, or -1 below 1 cm. */
export function snowBand(v) {
  if (v == null || !(v >= SNOW_SCALE[0][0])) return -1;
  let k = 0;
  while (k + 1 < SNOW_SCALE.length && v >= SNOW_SCALE[k + 1][0]) k++;
  return k;
}

export function snowColor(v) {
  const k = snowBand(v);
  return k < 0 ? null : SNOW_SCALE[k][1];
}

const KM_LAT = 110.57;
const KM_LON = 111.32;

/**
 * Gaussian-weighted snow field on a grid of rows (latitudes) × cols (longitudes).
 * v: weighted mean of nearby resorts; w: sum of weights (1 right at a lone resort,
 * fading to 0 away from all of them), used for opacity.
 */
export function snowField(points, rows, cols, sigmaKm) {
  const H = rows.length;
  const W = cols.length;
  const v = new Float32Array(W * H);
  const w = new Float32Array(W * H);
  const pts = points.filter((p) => p.v != null);
  if (!pts.length) return { v, w };
  const cut = 3 * sigmaKm;
  const inv = 1 / (2 * sigmaKm * sigmaKm);
  // bucket points into cells at least `cut` km wide so each pixel checks 3×3 cells
  const maxLat = Math.min(80, Math.max(...rows.map(Math.abs), ...pts.map((p) => Math.abs(p.lat))));
  const cellLat = cut / KM_LAT;
  const cellLon = cut / (KM_LON * Math.cos(maxLat * Math.PI / 180));
  const cells = new Map();
  for (const p of pts) {
    const k = `${Math.floor(p.lat / cellLat)},${Math.floor(p.lon / cellLon)}`;
    if (!cells.has(k)) cells.set(k, []);
    cells.get(k).push(p);
  }
  for (let j = 0; j < H; j++) {
    const lat = rows[j];
    const kx = KM_LON * Math.cos(lat * Math.PI / 180);
    const cy = Math.floor(lat / cellLat);
    for (let i = 0; i < W; i++) {
      const lon = cols[i];
      const cx = Math.floor(lon / cellLon);
      let sw = 0;
      let sv = 0;
      for (let a = -1; a <= 1; a++) {
        for (let b = -1; b <= 1; b++) {
          const c = cells.get(`${cy + a},${cx + b}`);
          if (!c) continue;
          for (const p of c) {
            const dy = (lat - p.lat) * KM_LAT;
            const dx = (lon - p.lon) * kx;
            const d2 = dx * dx + dy * dy;
            if (d2 > cut * cut) continue;
            const g = Math.exp(-d2 * inv);
            sw += g;
            sv += g * p.v;
          }
        }
      }
      const k = j * W + i;
      w[k] = sw;
      v[k] = sw > 0 ? sv / sw : 0;
    }
  }
  return { v, w };
}

let loading = null;

/** Load MapLibre GL once, on demand. */
export function loadMapLibre() {
  if (window.maplibregl) return Promise.resolve(window.maplibregl);
  const add = (tag, attrs) => new Promise((resolve, reject) => {
    const el = Object.assign(document.createElement(tag), attrs);
    el.onload = resolve;
    el.onerror = () => {
      el.remove();
      reject(new Error('地圖元件載入失敗'));
    };
    document.head.append(el);
  });
  loading ??= Promise.all([
    add('link', { rel: 'stylesheet', href: 'vendor/maplibre/maplibre-gl.css' }),
    add('script', { src: 'vendor/maplibre/maplibre-gl.js' }),
  ]).then(() => window.maplibregl, (err) => {
    loading = null;
    throw err;
  });
  return loading;
}

const STYLE = (dark) => `https://tiles.openfreemap.org/styles/${dark ? 'dark' : 'positron'}`;
const BLANK = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';
const LOCALE = {
  'CooperativeGesturesHandler.WindowsHelpText': '按住 Ctrl 再捲動滑鼠來縮放地圖',
  'CooperativeGesturesHandler.MacHelpText': '按住 ⌘ 再捲動來縮放地圖',
  'CooperativeGesturesHandler.MobileHelpText': '用兩指移動地圖',
  'NavigationControl.ZoomIn': '放大',
  'NavigationControl.ZoomOut': '縮小',
  'AttributionControl.ToggleAttribution': '地圖資料來源',
  'Popup.Close': '關閉',
};
const DRY = ['<', ['get', 'v'], 1];
const COLOR = ['step', ['get', 'v'], SNOW_SCALE[0][1], ...SNOW_SCALE.slice(1).flat()];

export class SnowMap {
  /**
   * @param gl MapLibre GL
   * @param el container element
   * @param opts.popup (id) => HTML for a resort's popup
   * @param opts.onPick (id) => void, from a [data-pick] button in a popup
   */
  constructor(gl, el, { popup, onPick }) {
    this.gl = gl;
    this.el = el;
    this.points = [];
    this.view = null;
    this.current = null;
    this.popupHtml = popup;
    this.dark = window.matchMedia?.('(prefers-color-scheme: dark)');
    const map = new gl.Map({
      container: el,
      style: STYLE(this.dark?.matches),
      center: [138, 38],
      zoom: 4,
      minZoom: 2,
      maxZoom: 12,
      dragRotate: false,
      pitchWithRotate: false,
      touchPitch: false,
      cooperativeGestures: true, // the page keeps scrolling past the map
      attributionControl: { compact: true },
      locale: LOCALE,
    });
    this.map = map;
    el.snowMap = this; // handy when debugging from the console
    map.touchZoomRotate.disableRotation();
    map.addControl(new gl.NavigationControl({ showCompass: false }), 'top-left');
    map.on('style.load', () => this.addLayers());
    map.on('moveend', () => this.schedule());
    this.dark?.addEventListener?.('change', () => {
      this.ready = false; // our layers come back on the new style's style.load
      map.setStyle(STYLE(this.dark.matches), { diff: false });
    });
    map.on('click', (e) => {
      const p = this.nearest(e.point);
      if (p) this.openPopup(p);
    });
    map.on('mousemove', (e) => {
      map.getCanvas().style.cursor = this.nearest(e.point) ? 'pointer' : '';
    });
    el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-pick]');
      if (!b) return;
      this.popup?.remove();
      onPick(b.dataset.pick);
    });
  }

  /** The resort dot closest to a screen point, within reach of a finger. */
  nearest(pt) {
    let best = null;
    let bd = 22 * 22;
    for (const p of this.points) {
      const q = this.map.project([p.lon, p.lat]);
      const d = (q.x - pt.x) ** 2 + (q.y - pt.y) ** 2;
      if (d < bd) {
        bd = d;
        best = p;
      }
    }
    return best;
  }

  openPopup(p) {
    this.popup?.remove();
    this.popup = new this.gl.Popup({ maxWidth: '290px', focusAfterOpen: true })
      .setLngLat([p.lon, p.lat]).setHTML(this.popupHtml(p.id)).addTo(this.map);
  }

  geojson() {
    return {
      type: 'FeatureCollection',
      features: this.points.map((p) => ({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [p.lon, p.lat] },
        properties: { id: p.id, name: p.name, v: p.v ?? -1, label: p.v != null && p.v >= 1 ? String(Math.round(p.v)) : '' },
      })),
    };
  }

  /** Our layers go under the basemap's place names; added again whenever the style changes. */
  addLayers() {
    const { map } = this;
    const style = map.getStyle();
    const before = style.layers.find((l) => l.type === 'symbol')?.id;
    if (style.sources.ne2_shaded) { // Natural Earth shaded relief: shows where the mountains are
      map.addLayer({
        id: 'relief', type: 'raster', source: 'ne2_shaded', maxzoom: 8,
        paint: { 'raster-opacity': this.dark?.matches ? 0.18 : 0.32 },
      }, style.layers.find((l) => l.id === 'water')?.id ?? before);
    }
    map.addSource('snow-field', { type: 'image', url: BLANK, coordinates: [[0, 1], [1, 1], [1, 0], [0, 0]] });
    map.addLayer({
      id: 'snow-field', type: 'raster', source: 'snow-field',
      paint: { 'raster-fade-duration': 0, 'raster-resampling': 'linear' },
    }, before);
    map.addSource('snow-pts', { type: 'geojson', data: this.geojson() });
    const radius = (dry, wet) => ['case', DRY, dry, wet];
    map.addLayer({
      id: 'snow-cur', type: 'circle', source: 'snow-pts', filter: ['==', ['get', 'id'], this.current ?? ''],
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 3, 8, 7, 11, 10, 14],
        'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': '#ff5a4e', 'circle-stroke-width': 3,
      },
    });
    map.addLayer({
      id: 'snow-pts', type: 'circle', source: 'snow-pts',
      layout: { 'circle-sort-key': ['get', 'v'] },
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 3, radius(2, 3.5), 6, radius(3, 5.5), 9, radius(4.5, 8)],
        'circle-color': ['case', DRY, '#ffffff', COLOR],
        'circle-stroke-color': ['case', DRY, '#8494a6', '#ffffff'],
        'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 3, 0.8, 7, 1.5],
      },
    });
    const dark = this.dark?.matches;
    map.addLayer({
      id: 'snow-num', type: 'symbol', source: 'snow-pts', filter: ['!', DRY],
      layout: {
        'text-field': ['step', ['zoom'], ['get', 'label'], 8.5,
          ['format', ['get', 'label'], {}, '\n', {}, ['get', 'name'], { 'font-scale': 0.78 }]],
        'text-font': ['Noto Sans Bold'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 3, 11, 8, 14],
        'text-variable-anchor': ['left', 'right', 'top', 'bottom'],
        'text-radial-offset': 0.7,
        'text-justify': 'auto',
        'symbol-sort-key': ['-', 0, ['get', 'v']], // the snowiest resorts get their label first
      },
      paint: {
        'text-color': dark ? '#ffffff' : '#0d1b33',
        'text-halo-color': dark ? 'rgba(13,18,24,.9)' : 'rgba(255,255,255,.92)',
        'text-halo-width': 1.6,
      },
    });
    this.ready = true;
    this.schedule();
  }

  /** Call after the container was hidden or resized. */
  resize() {
    this.map.resize();
    this.schedule();
  }

  /**
   * points: [{ id, lat, lon, v, name }]; view: { key, bounds: [[south, west], [north, east]] },
   * refitted only when the key changes.
   */
  setData(points, view, currentId) {
    const { map } = this;
    if (view && view.key !== this.view) {
      this.view = view.key;
      const [[s, w], [n, e]] = view.bounds;
      map.fitBounds([[w, s], [e, n]], { padding: 12, animate: false });
      this.popup?.remove();
    }
    this.points = points;
    this.current = currentId;
    if (this.ready && map.getLayer('snow-cur')) {
      map.getSource('snow-pts')?.setData(this.geojson());
      map.setFilter('snow-cur', ['==', ['get', 'id'], currentId ?? '']);
    }
    this.schedule();
  }

  schedule() {
    cancelAnimationFrame(this.raf);
    this.raf = requestAnimationFrame(() => this.render());
  }

  /** Draw the colour field for the current view (plus a margin for panning) at half resolution. */
  render() {
    const { map } = this;
    const src = this.ready && map.getSource('snow-field');
    if (!src) return;
    const cv = map.getContainer();
    const sx = cv.clientWidth;
    const sy = cv.clientHeight;
    if (!sx || !sy || !this.points.length) return;
    const pad = 0.25;
    const x0 = -sx * pad;
    const y0 = -sy * pad;
    const x1 = sx * (1 + pad);
    const y1 = sy * (1 + pad);
    const W = Math.ceil((x1 - x0) / 2);
    const H = Math.ceil((y1 - y0) / 2);
    const at = (x, y) => map.unproject([x, y]);
    const rows = Array.from({ length: H }, (_, j) => at(0, y0 + (j + 0.5) * (y1 - y0) / H).lat);
    const cols = Array.from({ length: W }, (_, i) => at(x0 + (i + 0.5) * (x1 - x0) / W, 0).lng);
    const c = map.getCenter();
    const kmPerPx = 40075 * Math.cos(c.lat * Math.PI / 180) / (512 * 2 ** map.getZoom());
    const sigma = Math.max(12, 10 * kmPerPx); // wider when zoomed out, so regions read as areas
    const { v, w } = snowField(this.points, rows, cols, sigma);
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    const img = ctx.createImageData(W, H);
    const rgb = SNOW_SCALE.map(([, hex]) => [1, 3, 5].map((o) => parseInt(hex.slice(o, o + 2), 16)));
    const alpha = this.dark?.matches ? 0.62 : 0.66;
    for (let k = 0; k < W * H; k++) {
      const band = snowBand(v[k]);
      if (band < 0 || w[k] < 0.02) continue;
      const [r, g, b] = rgb[band];
      img.data[k * 4] = r;
      img.data[k * 4 + 1] = g;
      img.data[k * 4 + 2] = b;
      img.data[k * 4 + 3] = Math.round(Math.min(1, w[k]) * alpha * 255);
    }
    ctx.putImageData(img, 0, 0);
    const corner = (x, y) => {
      const ll = at(x, y);
      return [ll.lng, ll.lat];
    };
    src.updateImage({ url: canvas.toDataURL(), coordinates: [corner(x0, y0), corner(x1, y0), corner(x1, y1), corner(x0, y1)] });
  }
}
