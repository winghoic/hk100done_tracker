// Free OpenStreetMap walking routes for a static GitHub Pages site.
// Primary: BRouter hiking-mountain (paths and trails, no API key, CORS *).
// Fallback: FOSSGIS OSRM foot at routing.openstreetmap.de, also keyless with CORS *.

export const BROUTER_ENDPOINT = "https://brouter.de/brouter";
export const BROUTER_PROFILE = "hiking-mountain";
export const OSRM_FOOT_ENDPOINT = "https://routing.openstreetmap.de/routed-foot/route/v1/foot";

export function uniqueRoutePoints(points) {
    const cleaned = [];
    for (const point of Array.isArray(points) ? points : []) {
        const lat = Number(point?.lat);
        const lng = Number(point?.lng);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
        const prev = cleaned[cleaned.length - 1];
        if (prev && prev.lat === lat && prev.lng === lng) continue;
        cleaned.push({ lat, lng, name: point?.name ? String(point.name) : "" });
    }
    return cleaned;
}

export function brouterRequestUrl(points) {
    const lonlats = uniqueRoutePoints(points)
        .map((point) => `${point.lng},${point.lat}`)
        .join("|");
    const params = new URLSearchParams({
        lonlats,
        profile: BROUTER_PROFILE,
        alternativeidx: "0",
        format: "geojson",
    });
    return `${BROUTER_ENDPOINT}?${params.toString()}`;
}

export function osrmFootRequestUrl(points) {
    const coords = uniqueRoutePoints(points)
        .map((point) => `${point.lng},${point.lat}`)
        .join(";");
    return `${OSRM_FOOT_ENDPOINT}/${coords}?overview=full&geometries=geojson`;
}

export function latLngsFromGeoJson(payload) {
    const features = Array.isArray(payload?.features) ? payload.features : [];
    const line = features.find((feature) => feature?.geometry?.type === "LineString")
        || (payload?.geometry?.type === "LineString" ? payload : null)
        || (payload?.routes?.[0]?.geometry?.type === "LineString"
            ? { geometry: payload.routes[0].geometry }
            : null);
    const coords = line?.geometry?.coordinates;
    if (!Array.isArray(coords) || coords.length < 2) return [];
    const latlngs = [];
    for (const pair of coords) {
        const lng = Number(pair?.[0]);
        const lat = Number(pair?.[1]);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
        latlngs.push([lat, lng]);
    }
    return latlngs.length >= 2 ? latlngs : [];
}

export function routeDistanceMeters(payload) {
    const features = Array.isArray(payload?.features) ? payload.features : [];
    const props = features[0]?.properties || payload?.properties || {};
    const meters = Number(props["track-length"] ?? props.distance ?? payload?.routes?.[0]?.distance);
    return Number.isFinite(meters) ? meters : null;
}

function wait(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

async function readJsonRoute(fetchImpl, url) {
    let response;
    try {
        response = await fetchImpl(url, {
            method: "GET",
            headers: { Accept: "application/geo+json, application/json" },
        });
    } catch {
        return { ok: false, reason: "network", latlngs: [], distanceMeters: null };
    }

    if (!response || !response.ok) {
        return { ok: false, reason: "http", latlngs: [], distanceMeters: null };
    }

    let payload;
    try {
        payload = await response.json();
    } catch {
        return { ok: false, reason: "parse", latlngs: [], distanceMeters: null };
    }

    if (payload?.code && payload.code !== "Ok") {
        return { ok: false, reason: "no-route", latlngs: [], distanceMeters: null };
    }

    const latlngs = latLngsFromGeoJson(payload);
    if (latlngs.length < 2) {
        return { ok: false, reason: "no-route", latlngs: [], distanceMeters: null };
    }

    return {
        ok: true,
        reason: "",
        latlngs,
        distanceMeters: routeDistanceMeters(payload),
    };
}

export async function fetchWalkingRoute(points, fetchImpl = fetch) {
    const waypoints = uniqueRoutePoints(points);
    if (waypoints.length < 2) {
        return { ok: false, reason: "need-two-points", latlngs: [], distanceMeters: null };
    }

    const brouterUrl = brouterRequestUrl(waypoints);
    let result = await readJsonRoute(fetchImpl, brouterUrl);
    if (!result.ok) {
        await wait(400);
        result = await readJsonRoute(fetchImpl, brouterUrl);
    }
    if (!result.ok) {
        result = await readJsonRoute(fetchImpl, osrmFootRequestUrl(waypoints));
    }
    if (!result.ok) return result;
    return { ...result, waypoints };
}

if (typeof window !== "undefined") {
    window.hk100Routing = {
        fetchWalkingRoute,
        uniqueRoutePoints,
        brouterRequestUrl,
        osrmFootRequestUrl,
        latLngsFromGeoJson,
        profile: BROUTER_PROFILE,
        endpoint: BROUTER_ENDPOINT,
        fallbackEndpoint: OSRM_FOOT_ENDPOINT,
    };
}
