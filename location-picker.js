// The adjacent picker button exposes the same action to keyboard and assistive-technology users.
export function bindLocationButton(button, onTap, onHold) {
  let timer;
  let start;
  let suppressClick = false;
  function cancel() {
    clearTimeout(timer);
    start = null;
  }
  button.onpointerdown = (event) => {
    if (!event.isPrimary || event.button !== 0) return;
    cancel();
    suppressClick = false;
    start = { x: event.clientX, y: event.clientY };
    timer = setTimeout(() => {
      suppressClick = true;
      cancel();
      onHold();
    }, 550);
  };
  button.onpointermove = (event) => {
    if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 10) {
      suppressClick = true;
      cancel();
    }
  };
  button.onpointerup = button.onpointercancel = button.onpointerleave = cancel;
  window.addEventListener('blur', cancel);
  button.oncontextmenu = (event) => event.preventDefault();
  button.onclick = (event) => {
    if (!suppressClick || event.detail === 0) onTap();
    suppressClick = false;
  };
}

const coordinates = (point) => point && Number.isFinite(point.latitude) &&
  Math.abs(point.latitude) <= 90 && Number.isFinite(point.longitude) && Math.abs(point.longitude) <= 180;

function photonPlace(feature) {
  const [longitude, latitude] = feature.geometry?.coordinates ?? [];
  const p = feature.properties ?? {};
  const street = [p.housenumber, p.street].filter(Boolean).join(' ');
  const place = p.name || street || p.city;
  if (typeof place !== 'string' || !place || !coordinates({ latitude, longitude })) return null;
  const address = [...new Set([street, p.district, p.city, p.state, p.country].filter(Boolean))].join(', ');
  return { source: 'map', place: place.slice(0, 160), address: address.slice(0, 280), latitude, longitude };
}

export function attachPlacePicker({ dialog, area, search, mapsUrl, results, status, initial }) {
  let selected = coordinates(initial) ? initial : null;
  let map, leaflet, marker, debounce, request;
  let closed = false;
  function clearResults() {
    clearTimeout(debounce);
    request?.abort();
    request = null;
    results.replaceChildren();
  }
  function updateMarker(center = false) {
    if (!map) return;
    marker?.remove();
    if (!selected) return;
    const point = [selected.latitude, selected.longitude];
    marker = leaflet.marker(point, {
      icon: leaflet.divIcon({ className: 'place-pin', iconSize: [18, 18] }),
      interactive: false, keyboard: false,
    }).addTo(map);
    if (center) map.setView(point, 17);
  }
  function select(point, center) {
    clearResults();
    selected = point;
    search.value = point.place || '';
    mapsUrl.value = '';
    updateMarker(center);
    status.textContent = point.address ||
      'Pin at ' + point.latitude.toFixed(5) + ', ' + point.longitude.toFixed(5);
  }
  async function searchPlaces(query) {
    const current = new AbortController();
    request = current;
    const timeout = setTimeout(() => current.abort(), 8000);
    try {
      const url = new URL('https://photon.komoot.io/api/');
      url.searchParams.set('q', query);
      url.searchParams.set('limit', '5');
      if (map && map.getZoom() >= 7) {
        const center = map.getCenter().wrap();
        url.searchParams.set('lat', center.lat.toFixed(1));
        url.searchParams.set('lon', center.lng.toFixed(1));
      }
      const response = await fetch(url, { signal: current.signal, credentials: 'omit' });
      if (!response.ok) throw new Error('Search unavailable');
      const data = await response.json();
      if (closed || current.signal.aborted || search.value.trim() !== query) return;
      const places = data.features.map(photonPlace).filter(Boolean);
      status.textContent = places.length ? '' : 'No suggestions. Try adding a city or drop a pin.';
      for (const point of places) {
        const choice = document.createElement('button');
        choice.type = 'button';
        choice.textContent = point.place;
        if (point.address && point.address !== point.place) {
          const address = document.createElement('small');
          address.textContent = point.address;
          choice.append(address);
        }
        choice.onclick = () => select(point, true);
        results.append(choice);
      }
    } catch {
      if (!closed && request === current && search.value.trim() === query)
        status.textContent = 'Search unavailable. You can still save the typed place or drop a pin.';
    } finally {
      clearTimeout(timeout);
    }
  }
  search.addEventListener('input', () => {
    clearResults();
    selected = null;
    updateMarker();
    const query = search.value.trim();
    status.textContent = query.length >= 3 ? 'Searching…' : '';
    if (query.length >= 3) debounce = setTimeout(() => searchPlaces(query), 450);
  });
  search.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' && results.firstElementChild) {
      event.preventDefault();
      results.firstElementChild.focus();
    }
  });
  mapsUrl.addEventListener('input', () => {
    if (!selected) return;
    selected = null;
    updateMarker();
    status.textContent = '';
  });
  if (selected) status.textContent = selected.address ||
    'Pin at ' + selected.latitude.toFixed(5) + ', ' + selected.longitude.toFixed(5);
  import('./vendor/leaflet/leaflet.esm.js').then((L) => {
    if (closed || !dialog.open || !area.isConnected) return;
    leaflet = L;
    map = L.map(area, { scrollWheelZoom: false, attributionControl: true });
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors',
    }).addTo(map);
    if (selected) updateMarker(true);
    else map.fitWorld();
    map.on('click', ({ latlng }) => {
      const { lat, lng } = latlng.wrap();
      select({ source: 'map', latitude: +lat.toFixed(6), longitude: +lng.toFixed(6) }, false);
    });
  }).catch(() => {
    if (!closed) area.textContent = 'Map unavailable. You can still search or enter a place.';
  });
  dialog.addEventListener('close', () => {
    closed = true;
    clearResults();
    map?.remove();
  }, { once: true });
  return () => selected;
}
