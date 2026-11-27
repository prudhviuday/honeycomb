import { Map as MapLibreMap, Marker } from 'maplibre-gl';
import type { MarkerCategory } from './mapData';

const categoryIcons: Record<MarkerCategory, string> = {
  activation: '🎬',
  reward: '🎁',
  mission: '⚡',
  venue: '📍',
};

// Line glyphs follow the map controls' Lucide stroke and proportions.
const cinemaGlyphs: Record<MarkerCategory, string> = {
  activation: '<rect x="2" y="2" width="20" height="20" rx="2"/><path d="M7 2v20M17 2v20M2 7h5m-5 5h5m-5 5h5M17 7h5m-5 5h5m-5 5h5"/>',
  reward: '<rect x="3" y="8" width="18" height="4" rx="1"/><path d="M5 12v8h14v-8m-7-4v12m0-12H8a2.5 2.5 0 1 1 0-5c3 0 4 5 4 5Zm0 0h4a2.5 2.5 0 1 0 0-5c-3 0-4 5-4 5Z"/>',
  mission: '<path d="M4 7V4h3m10 0h3v3m0 10v3h-3M7 20H4v-3m0-5h16"/>',
  venue: '<path d="M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.5"/>',
};

const categorySize: Record<MarkerCategory, { w: number; h: number }> = {
  activation: { w: 40, h: 40 },
  reward: { w: 36, h: 36 },
  mission: { w: 34, h: 34 },
  venue: { w: 32, h: 32 },
};

/**
 * Create a custom HTML marker for a campaign location.
 * Gold outer glow for unscanned, charcoal with checkmark for scanned.
 */
export function createCampaignMarker(
  map: MapLibreMap,
  lng: number,
  lat: number,
  category: MarkerCategory,
  isScanned: boolean,
  onClick: () => void,
  cinemaLabel?: string,
): Marker {
  const size = categorySize[category] ?? categorySize.venue;
  // MapLibre positions the root element via `transform`, so the scalable
  // .hb-marker lives inside a wrapper to keep hover/tap scaling from moving it.
  const root = document.createElement('div');
  const el = cinemaLabel === undefined ? document.createElement('div') : document.createElement('button');
  root.appendChild(el);
  if (el instanceof HTMLButtonElement) {
    el.type = 'button';
    el.className = 'hb-marker cinema-marker';
    el.setAttribute('aria-label', cinemaLabel + (isScanned ? ', explored' : ', available'));
    if (isScanned) el.dataset.scanned = '';
    const glyph = isScanned ? '<path d="m5 12 4 4L19 6"/>' : cinemaGlyphs[category];
    el.innerHTML = `<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${glyph}</svg>`;
    el.addEventListener('click', (event) => {
      event.stopPropagation();
      onClick();
    });
    return new Marker({ element: root, anchor: 'center' }).setLngLat([lng, lat]).addTo(map);
  }
  el.className = 'hb-marker';
  el.style.width = `${size.w}px`;
  el.style.height = `${size.h}px`;
  el.innerHTML = isScanned
    ? `<div class="hb-marker-scanned">
         <span class="hb-marker-icon">${categoryIcons[category]}</span>
         <div class="hb-marker-check">✓</div>
       </div>`
    : `<div class="hb-marker-active">
         <div class="hb-marker-pulse"></div>
         <span class="hb-marker-icon">${categoryIcons[category]}</span>
       </div>`;

  root.addEventListener('click', (e) => {
    e.stopPropagation();
    onClick();
  });

  const marker = new Marker({ element: root, anchor: 'center' });
  marker.setLngLat([lng, lat]).addTo(map);
  return marker;
}

/**
 * Create a cluster marker (count badge).
 */
export function createClusterMarker(
  map: MapLibreMap,
  lng: number,
  lat: number,
  count: number,
  onClick: () => void,
): Marker {
  const el = document.createElement('div');
  el.className = 'hb-cluster';
  el.innerHTML = `<span>${count}</span>`;
  el.addEventListener('click', (e) => {
    e.stopPropagation();
    onClick();
  });

  const marker = new Marker({ element: el, anchor: 'center' });
  marker.setLngLat([lng, lat]).addTo(map);
  return marker;
}

/**
 * Create user location marker — gold/white center with accuracy circle.
 */
export function createUserMarker(
  map: MapLibreMap,
  lng: number,
  lat: number,
): { marker: Marker; el: HTMLElement } {
  const el = document.createElement('div');
  el.className = 'hb-user-loc';
  el.innerHTML = `
    <div class="hb-user-pulse"></div>
    <div class="hb-user-dot"></div>
  `;
  const marker = new Marker({ element: el, anchor: 'center' });
  marker.setLngLat([lng, lat]).addTo(map);
  return { marker, el };
}
