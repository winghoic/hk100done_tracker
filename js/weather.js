// Recording stores one Open-Meteo current reading from the first GPS fix.
// GPX import uses that same reading, and the same condition labels, at the
// first track point. When the file has a start time, the hour comes from
// Open-Meteo's forecast window or its free public archive. No API key.

const FORECAST_ORIGIN = "https://api.open-meteo.com/v1/forecast";
const ARCHIVE_ORIGIN = "https://archive-api.open-meteo.com/v1/archive";
const HOUR_MS = 60 * 60 * 1000;

export function describeWeatherCode(code) {
    const value = Number(code);
    if (value >= 1 && value <= 3) return { desc: "Partly Cloudy", icon: "fa-cloud-sun" };
    if (value >= 45 && value <= 48) return { desc: "Foggy", icon: "fa-smog" };
    if (value >= 51 && value <= 67) return { desc: "Rain", icon: "fa-cloud-rain" };
    if (value >= 71 && value <= 77) return { desc: "Snow", icon: "fa-snowflake" };
    if (value >= 95) return { desc: "Thunderstorm", icon: "fa-cloud-bolt" };
    return { desc: "Clear", icon: "fa-sun" };
}

export function formatWeatherReading(temp, code) {
    if (temp == null || temp === "") return null;
    const temperature = Number(temp);
    if (!Number.isFinite(temperature)) return null;
    const { desc, icon } = describeWeatherCode(code);
    return { text: `${temperature}°C, ${desc}`, icon, desc, temperature };
}

export function currentWeatherUrl(lat, lng) {
    return `${FORECAST_ORIGIN}?latitude=${lat}&longitude=${lng}&current_weather=true`;
}

export function forecastHourUrl(lat, lng, epochMs) {
    return `${FORECAST_ORIGIN}?${hourlyQuery(lat, lng, epochMs)}`;
}

export function archiveHourUrl(lat, lng, epochMs) {
    return `${ARCHIVE_ORIGIN}?${hourlyQuery(lat, lng, epochMs)}`;
}

export function weatherFromCurrentResponse(data) {
    const current = data && data.current_weather;
    if (!current || current.temperature == null) return null;
    const code = current.weathercode != null ? current.weathercode : current.weather_code;
    return formatWeatherReading(current.temperature, code);
}

export function weatherFromHourlyResponse(data, epochMs) {
    const hourly = data && data.hourly;
    const times = hourly && Array.isArray(hourly.time) ? hourly.time : null;
    if (!times || !Number.isFinite(epochMs)) return null;
    const temps = Array.isArray(hourly.temperature_2m) ? hourly.temperature_2m : [];
    const codes = Array.isArray(hourly.weather_code)
        ? hourly.weather_code
        : (Array.isArray(hourly.weathercode) ? hourly.weathercode : []);
    let best = -1;
    let bestDelta = Infinity;
    for (let index = 0; index < times.length; index += 1) {
        const stamp = parseOpenMeteoTime(times[index]);
        if (!Number.isFinite(stamp)) continue;
        const delta = Math.abs(stamp - epochMs);
        if (delta < bestDelta) {
            bestDelta = delta;
            best = index;
        }
    }
    if (best < 0 || bestDelta > 3 * HOUR_MS) return null;
    return formatWeatherReading(temps[best], codes[best]);
}

export function firstTrackPoint(hike) {
    const points = Array.isArray(hike?.points) ? hike.points : [];
    for (const point of points) {
        const pair = pairLatLng(point);
        if (pair) return { lat: pair[0], lng: pair[1] };
    }
    return null;
}

export async function lookupCurrentWeather(lat, lng, fetchImpl = globalThis.fetch) {
    const res = await fetchImpl(currentWeatherUrl(lat, lng));
    const data = await res.json();
    return weatherFromCurrentResponse(data);
}

export async function lookupHikeWeather(hike, options = {}) {
    const point = firstTrackPoint(hike);
    if (!point) return null;
    const fetchImpl = typeof options.fetch === "function" ? options.fetch : globalThis.fetch;
    const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : 8000;
    const startedAt = finiteInstant(options.startedAt);
    if (startedAt != null) {
        const forecast = await fetchJson(fetchImpl, forecastHourUrl(point.lat, point.lng, startedAt), timeoutMs);
        const fromForecast = weatherFromHourlyResponse(forecast, startedAt);
        if (fromForecast) return fromForecast;
        const archive = await fetchJson(fetchImpl, archiveHourUrl(point.lat, point.lng, startedAt), timeoutMs);
        const fromArchive = weatherFromHourlyResponse(archive, startedAt);
        if (fromArchive) return fromArchive;
    }
    try {
        const current = await fetchJson(fetchImpl, currentWeatherUrl(point.lat, point.lng), timeoutMs);
        return weatherFromCurrentResponse(current);
    } catch {
        return null;
    }
}

function hourlyQuery(lat, lng, epochMs) {
    return `latitude=${lat}&longitude=${lng}&hourly=temperature_2m,weather_code&start_date=${utcDateString(epochMs)}&end_date=${utcDateString(epochMs)}&timezone=UTC`;
}

function utcDateString(epochMs) {
    const date = new Date(epochMs);
    const pad = (value) => String(value).padStart(2, "0");
    return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

function parseOpenMeteoTime(value) {
    const text = String(value || "").trim();
    if (!text) return NaN;
    if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(text)) return Date.parse(text);
    return Date.parse(`${text}Z`);
}

function finiteInstant(value) {
    const time = Number(value);
    if (!Number.isFinite(time) || time <= 0) return null;
    return time;
}

async function fetchJson(fetchImpl, url, timeoutMs) {
    if (typeof fetchImpl !== "function") return null;
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller && timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
        const res = await fetchImpl(url, controller ? { signal: controller.signal } : undefined);
        if (!res || res.ok === false) return null;
        const data = await res.json();
        if (!data || data.error) return null;
        return data;
    } catch {
        return null;
    } finally {
        if (timer) clearTimeout(timer);
    }
}

function pairLatLng(point) {
    let lat;
    let lng;
    if (Array.isArray(point) && point.length >= 2) {
        lat = Number(point[0]);
        lng = Number(point[1]);
    } else if (point && typeof point === "object") {
        lat = Number(point.lat);
        lng = Number(point.lng);
    } else {
        return null;
    }
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
    return [lat, lng];
}
