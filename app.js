/* global L */
const ui = {
  controls: document.querySelector(".controls"),
  toggleBtn: document.getElementById("toggle-controls"),
  statusEl: document.getElementById("status"),
  searchInput: document.getElementById("search-input"),
  searchBtn: document.getElementById("search-btn"),
  locateBtn: document.getElementById("locate-btn"),
  setLocationBtn: document.getElementById("set-location-btn"),
};

const config = {
  fallbackLocation: {
    lat: -33.8732,
    lon: 151.2069,
    label: "Sydney CBD",
  },
  zoom: {
    initial: 13,
    fallback: 14,
    user: 15,
  },
  overpass: {
    endpoints: [
      "https://overpass-api.de/api/interpreter",
      "https://overpass.kumi.systems/api/interpreter",
      "https://overpass.nchc.org.tw/api/interpreter",
    ],
    radiusMeters: 2000,
    timeoutMs: 12000,
  },
  locate: {
    enableHighAccuracy: true,
    timeout: 15000,
    maximumAge: 60000,
  },
  nominatim: {
    url: "https://nominatim.openstreetmap.org/search",
    timeoutMs: 9000,
  },
  mapSearchDelayMs: 450,
};

const state = {
  userLocation: null,
  userMarker: null,
  userAccuracy: null,
  ignoreNextMove: false,
  mapSearchTimeout: null,
  overpassController: null,
  overpassRequestId: 0,
  searchController: null,
  searchRequestId: 0,
  manualLocation: false,
  lastPlaces: [],
};

const cache = {
  entries: new Map(),
  maxEntries: 40,
  ttlMs: 5 * 60 * 1000,
  gridPrecision: 3,
  reuseDistanceMeters: Math.max(250, config.overpass.radiusMeters * 0.25),
};

const map = L.map("map", {
  zoomControl: false,
  scrollWheelZoom: true,
});

L.control
  .zoom({
    position: "bottomright",
  })
  .addTo(map);

L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
  attribution: "&copy; OpenStreetMap contributors",
  maxZoom: 19,
}).addTo(map);

const toiletLayer = L.layerGroup().addTo(map);

map.setView([config.fallbackLocation.lat, config.fallbackLocation.lon], config.zoom.initial);

function setStatus(message) {
  if (!ui.statusEl) return;
  ui.statusEl.textContent = message;
}

function isTinyScreen() {
  return window.matchMedia("(max-width: 420px)").matches;
}

function syncToggleLabel() {
  if (!ui.toggleBtn) return;
  const isOpen = ui.controls && ui.controls.classList.contains("is-open");
  ui.toggleBtn.textContent = isOpen ? "Close" : "Places to Go";
}

function openControls() {
  if (!ui.controls) return;
  ui.controls.classList.add("is-open");
  syncToggleLabel();
  if (ui.searchInput) {
    ui.searchInput.focus();
  }
}

function closeControls() {
  if (!ui.controls) return;
  if (isTinyScreen()) {
    ui.controls.classList.remove("is-open");
  }
  syncToggleLabel();
}

function setManualLocationActive(isActive) {
  state.manualLocation = isActive;
  if (ui.setLocationBtn) {
    ui.setLocationBtn.classList.toggle("is-active", isActive);
    ui.setLocationBtn.setAttribute("aria-pressed", String(isActive));
    ui.setLocationBtn.textContent = isActive ? "Tap map to set" : "Set your location";
  }
  if (isActive) {
    setStatus("Location-setting mode: search, then tap the map to set and exit.");
  }
}

function formatDistance(meters) {
  if (!Number.isFinite(meters)) return "Distance unavailable";
  if (meters < 1000) return `${Math.round(meters)} m away`;
  return `${(meters / 1000).toFixed(2)} km away`;
}

function haversineDistance(lat1, lon1, lat2, lon2) {
  const R = 6371e3;
  const phi1 = (lat1 * Math.PI) / 180;
  const phi2 = (lat2 * Math.PI) / 180;
  const deltaPhi = ((lat2 - lat1) * Math.PI) / 180;
  const deltaLambda = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(deltaPhi / 2) * Math.sin(deltaPhi / 2) +
    Math.cos(phi1) * Math.cos(phi2) *
      Math.sin(deltaLambda / 2) * Math.sin(deltaLambda / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

function buildDetails(tags, distance) {
  return {
    name: tags.name ? String(tags.name) : "Public toilet",
    distance: formatDistance(distance),
    address: formatAddress(tags),
    access: formatTag(tags, "access"),
    wheelchair: formatTag(tags, "wheelchair"),
    hours: formatTag(tags, "opening_hours"),
    venue: formatVenue(tags, tags.name),
  };
}

function formatTag(tags, key, fallback = "Not specified") {
  if (!tags || !Object.prototype.hasOwnProperty.call(tags, key)) return fallback;
  const value = String(tags[key]).trim();
  return value.length ? value : fallback;
}

function formatVenue(tags, facilityName) {
  if (!tags) return null;
  const blocked = new Set(["yes", "no", "true", "false", "public toilet", "toilets"]);
  if (facilityName) {
    blocked.add(String(facilityName).trim().toLowerCase());
  }

  const candidates = [
    tags.operator,
    tags.brand,
    tags["brand:en"],
    tags["brand:short"],
    tags["located_in"],
    tags.inside,
    tags["addr:housename"],
    tags["addr:place"],
  ];

  for (const candidate of candidates) {
    if (!candidate) continue;
    const value = String(candidate).trim();
    if (!value) continue;
    if (blocked.has(value.toLowerCase())) continue;
    return value;
  }
  return null;
}

function formatAddress(tags) {
  if (!tags) return null;
  const full = tags["addr:full"] ? String(tags["addr:full"]).trim() : "";
  if (full) return full;

  const parts = [
    [tags["addr:housenumber"], tags["addr:street"]].filter(Boolean).join(" ").trim(),
    tags["addr:place"],
    tags["addr:city"],
    tags["addr:state"],
    tags["addr:postcode"],
    tags["addr:country"],
  ]
    .filter(Boolean)
    .map((value) => String(value).trim())
    .filter((value) => value.length > 0);

  return parts.length ? parts.join(", ") : null;
}

function escapeHtml(value) {
  const str = String(value ?? "");
  return str.replace(/[&<>"']/g, (char) => {
    switch (char) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      case "'":
        return "&#39;";
      default:
        return char;
    }
  });
}

function cacheKey(lat, lon) {
  return `${lat.toFixed(cache.gridPrecision)}:${lon.toFixed(cache.gridPrecision)}:${
    config.overpass.radiusMeters
  }`;
}

function getCachedPlaces(lat, lon) {
  const key = cacheKey(lat, lon);
  const entry = cache.entries.get(key);
  if (!entry) return null;
  if (Date.now() - entry.timestamp > cache.ttlMs) {
    cache.entries.delete(key);
    return null;
  }
  const distance = haversineDistance(lat, lon, entry.lat, entry.lon);
  if (distance > cache.reuseDistanceMeters) {
    return null;
  }
  entry.timestamp = Date.now();
  return entry;
}

function setCachedPlaces(lat, lon, places) {
  const key = cacheKey(lat, lon);
  cache.entries.set(key, {
    lat,
    lon,
    places,
    timestamp: Date.now(),
  });

  if (cache.entries.size <= cache.maxEntries) return;

  let oldestKey = null;
  let oldestTimestamp = Infinity;
  for (const [entryKey, entry] of cache.entries) {
    if (entry.timestamp < oldestTimestamp) {
      oldestTimestamp = entry.timestamp;
      oldestKey = entryKey;
    }
  }

  if (oldestKey) {
    cache.entries.delete(oldestKey);
  }
}

function addToiletMarker(place) {
  const coords = L.latLng(place.lat, place.lon);
  const distance =
    state.userLocation &&
    haversineDistance(state.userLocation.lat, state.userLocation.lon, place.lat, place.lon);
  const details = buildDetails(place.tags || {}, distance);

  const marker = L.marker(coords, {
    icon: L.divIcon({
      className: "toilet-marker",
      html: "<div class='marker-dot'></div>",
      iconSize: L.point(18, 18),
    }),
  }).addTo(toiletLayer);

  const lines = [
    `<strong>${escapeHtml(details.name)}</strong>`,
    escapeHtml(details.distance),
  ];

  if (details.address) {
    lines.push(escapeHtml(details.address));
  }

  if (details.venue) {
    lines.push(`Located in: ${escapeHtml(details.venue)}`);
  }

  if (details.access !== "Not specified") {
    lines.push(`Access: ${escapeHtml(details.access)}`);
  }
  if (details.wheelchair !== "Not specified") {
    lines.push(`Wheelchair: ${escapeHtml(details.wheelchair)}`);
  }
  if (details.hours !== "Not specified") {
    lines.push(`Opening hours: ${escapeHtml(details.hours)}`);
  }

  const dest = `${place.lat},${place.lon}`;
  const googleUrl = new URL("https://www.google.com");
  googleUrl.pathname = "/maps/dir/";
  googleUrl.searchParams.set("api", "1");
  googleUrl.searchParams.set("destination", dest);
  googleUrl.searchParams.set("travelmode", "walking");
  if (state.userLocation) {
    googleUrl.searchParams.set(
      "origin",
      `${state.userLocation.lat},${state.userLocation.lon}`
    );
  }

  const appleUrl = new URL("https://maps.apple.com");
  appleUrl.pathname = "/";
  appleUrl.searchParams.set("daddr", dest);
  appleUrl.searchParams.set("dirflg", "w");

  lines.push(
    `<div class="popup-actions">` +
      `<a class="dir-link" href="${googleUrl.toString()}" target="_blank" rel="noopener noreferrer">Google Maps</a>` +
      ` · ` +
      `<a class="dir-link" href="${appleUrl.toString()}" target="_blank" rel="noopener noreferrer">Apple Maps</a>` +
    `</div>`
  );

  const popupHtml = lines.join("<br>");
  marker.bindPopup(popupHtml, { closeButton: false });
}


function renderMarkers(places) {
  toiletLayer.clearLayers();
  state.lastPlaces = Array.isArray(places) ? places : [];
  if (!places.length) return;

  places.forEach(addToiletMarker);
}

function isAbortError(error) {
  return error && error.name === "AbortError";
}

async function fetchWithTimeout(url, options, timeoutMs, signal) {
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), timeoutMs);

  if (signal) {
    if (signal.aborted) {
      controller.abort();
    } else {
      signal.addEventListener("abort", () => controller.abort(), { once: true });
    }
  }

  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    window.clearTimeout(timeoutId);
  }
}

function getEndpointOrder() {
  const endpoints = [...config.overpass.endpoints];
  const start = Math.floor(Math.random() * endpoints.length);
  return endpoints.slice(start).concat(endpoints.slice(0, start));
}

function normalizePlaces(elements) {
  if (!Array.isArray(elements)) return [];

  return elements
    .map((element) => {
      if (element.type === "node") {
        return {
          lat: element.lat,
          lon: element.lon,
          tags: element.tags || {},
        };
      }
      if (element.center) {
        return {
          lat: element.center.lat,
          lon: element.center.lon,
          tags: element.tags || {},
        };
      }
      return null;
    })
    .filter((place) =>
      place && Number.isFinite(place.lat) && Number.isFinite(place.lon)
    );
}

async function fetchOverpass(query, signal) {
  const payload = new URLSearchParams({ data: query }).toString();
  let lastError = null;

  for (const endpoint of getEndpointOrder()) {
    try {
      const response = await fetchWithTimeout(
        endpoint,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
            Accept: "application/json",
          },
          body: payload,
        },
        config.overpass.timeoutMs,
        signal
      );

      if (!response.ok) {
        lastError = new Error(`Overpass error ${response.status}`);
        continue;
      }

      const data = await response.json();
      if (data && data.elements) {
        return data;
      }
      lastError = new Error("Invalid Overpass response");
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      lastError = error;
    }
  }

  throw lastError || new Error("Overpass error");
}

async function fetchToilets(lat, lon) {
  const requestId = ++state.overpassRequestId;
  if (state.overpassController) {
    state.overpassController.abort();
  }
  const controller = new AbortController();
  state.overpassController = controller;

  const cachedEntry = getCachedPlaces(lat, lon);
  if (cachedEntry) {
    renderMarkers(cachedEntry.places);
    return;
  }

  setStatus("Searching for facilities...");

  const query = `
    [out:json][timeout:25];
    (
      node["amenity"="toilets"](around:${config.overpass.radiusMeters},${lat},${lon});
      way["amenity"="toilets"](around:${config.overpass.radiusMeters},${lat},${lon});
      relation["amenity"="toilets"](around:${config.overpass.radiusMeters},${lat},${lon});
    );
    out center tags;
  `;

  try {
    const data = await fetchOverpass(query, controller.signal);
    if (requestId !== state.overpassRequestId) return;

    const places = normalizePlaces(data.elements);
    setCachedPlaces(lat, lon, places);
    renderMarkers(places);
    setStatus(`${places.length} facilities found`);
  } catch (error) {
    if (isAbortError(error)) return;
    console.error(error);
    if (requestId !== state.overpassRequestId) return;
    setStatus("Could not load facilities. Try again in a moment.");
  }
}

function setUserLocation(lat, lon, label = "Your location") {
  state.userLocation = { lat, lon };

  if (state.userMarker) {
    state.userMarker.setLatLng([lat, lon]);
  } else {
    state.userMarker = L.circleMarker([lat, lon], {
      radius: 8,
      color: "#2b78ff",
      fillColor: "#2b78ff",
      fillOpacity: 0.85,
    }).addTo(map);
  }
  state.userMarker.bindPopup(label);

  if (state.lastPlaces.length) {
    renderMarkers(state.lastPlaces);
  }
}

function clearUserAccuracy() {
  if (state.userAccuracy) {
    map.removeLayer(state.userAccuracy);
    state.userAccuracy = null;
  }
}

function centerMap(lat, lon, zoom = config.zoom.user) {
  state.ignoreNextMove = true;
  map.setView([lat, lon], zoom, { animate: true });
}

function scheduleMapSearch() {
  if (state.mapSearchTimeout) {
    window.clearTimeout(state.mapSearchTimeout);
  }
  state.mapSearchTimeout = window.setTimeout(() => {
    state.mapSearchTimeout = null;
    const center = map.getCenter();
    fetchToilets(center.lat, center.lng);
  }, config.mapSearchDelayMs);
}

function fallbackToDefault(message) {
  setStatus(message);
  centerMap(config.fallbackLocation.lat, config.fallbackLocation.lon, config.zoom.fallback);
  fetchToilets(config.fallbackLocation.lat, config.fallbackLocation.lon);
}

function locateUser({ userInitiated = false } = {}) {
  if (!navigator.geolocation) {
    fallbackToDefault("Location not supported. Using default map.");
    return;
  }

  if (!window.isSecureContext) {
    fallbackToDefault("Location requires HTTPS. Using default map.");
    return;
  }

  setStatus(userInitiated ? "Finding your location..." : "Locating you...");
  navigator.geolocation.getCurrentPosition(
    (position) => {
      const { latitude, longitude, accuracy } = position.coords;
      setUserLocation(latitude, longitude);

      if (state.userAccuracy && Number.isFinite(accuracy)) {
        state.userAccuracy.setLatLng([latitude, longitude]);
        state.userAccuracy.setRadius(accuracy);
      } else if (Number.isFinite(accuracy)) {
        state.userAccuracy = L.circle([latitude, longitude], {
          radius: accuracy,
          color: "#2b78ff",
          fillColor: "#2b78ff",
          fillOpacity: 0.12,
          weight: 1,
        }).addTo(map);
      }

      centerMap(latitude, longitude, config.zoom.user);
      fetchToilets(latitude, longitude);
      setStatus("Using your current location");
      setManualLocationActive(false);
      closeControls();
    },
    (error) => {
      if (error && error.code === 1) {
        fallbackToDefault("Location permission denied. Using default map.");
      } else if (error && error.code === 2) {
        fallbackToDefault("Location unavailable. Using default map.");
      } else if (error && error.code === 3) {
        fallbackToDefault("Location timed out. Using default map.");
      } else {
        fallbackToDefault("Location failed. Using default map.");
      }
    },
    config.locate
  );
}

async function searchLocation() {
  const query = ui.searchInput ? ui.searchInput.value.trim() : "";
  if (!query) return;

  const requestId = ++state.searchRequestId;
  if (state.searchController) {
    state.searchController.abort();
  }
  const controller = new AbortController();
  state.searchController = controller;

  setStatus("Searching for that place...");

  try {
    const url = new URL(config.nominatim.url);
    url.searchParams.set("q", query);
    url.searchParams.set("format", "json");
    url.searchParams.set("limit", "1");

    const response = await fetchWithTimeout(
      url.toString(),
      { headers: { Accept: "application/json" } },
      config.nominatim.timeoutMs,
      controller.signal
    );

    if (!response.ok) {
      throw new Error(`Nominatim error ${response.status}`);
    }

    const results = await response.json();
    if (requestId !== state.searchRequestId) return;

    if (!Array.isArray(results) || results.length === 0) {
      setStatus("No results found. Try a different search.");
      return;
    }

    const result = results[0];
    const lat = Number.parseFloat(result.lat);
    const lon = Number.parseFloat(result.lon);

    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      setStatus("Search failed. Please try again.");
      return;
    }

    centerMap(lat, lon, config.zoom.user);
    fetchToilets(lat, lon);
    if (state.manualLocation) {
      setStatus("Location-setting mode: tap the map to set and exit.");
    } else {
      setStatus(`Showing results near ${result.display_name}`);
    }
    closeControls();
  } catch (error) {
    if (isAbortError(error)) return;
    console.error(error);
    if (requestId !== state.searchRequestId) return;
    setStatus("Search failed. Please try again.");
  }
}

map.on("moveend", () => {
  if (state.ignoreNextMove) {
    state.ignoreNextMove = false;
    return;
  }
  scheduleMapSearch();
});

map.on("click", (event) => {
  if (!state.manualLocation) return;
  const { lat, lng } = event.latlng || {};
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
  clearUserAccuracy();
  setUserLocation(lat, lng, "Selected location");
  setStatus("Using your selected location");
  setManualLocationActive(false);
  closeControls();
});

if (ui.searchBtn) {
  ui.searchBtn.addEventListener("click", searchLocation);
}

if (ui.searchInput) {
  ui.searchInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      searchLocation();
    }
  });
}

if (ui.locateBtn) {
  ui.locateBtn.addEventListener("click", () => {
    locateUser({ userInitiated: true });
  });
}

if (ui.setLocationBtn) {
  ui.setLocationBtn.addEventListener("click", () => {
    setManualLocationActive(!state.manualLocation);
  });
}

if (ui.toggleBtn) {
  ui.toggleBtn.addEventListener("click", () => {
    if (ui.controls && ui.controls.classList.contains("is-open")) {
      closeControls();
    } else {
      openControls();
    }
  });
}

window.addEventListener("load", () => {
  map.invalidateSize();
  locateUser();
});

// Inject styles for custom markers.
const markerStyle = document.createElement("style");
markerStyle.textContent = `
  .toilet-marker .marker-dot {
    width: 16px;
    height: 16px;
    background: #e8794a;
    border-radius: 50%;
    border: 2px solid #fff;
    box-shadow: 0 6px 12px rgba(0, 0, 0, 0.18);
  }
`;
document.head.appendChild(markerStyle);
