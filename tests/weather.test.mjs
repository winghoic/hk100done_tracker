import assert from "node:assert/strict";
import test from "node:test";

import { hikeFromGpx } from "../js/gpx.js";
import {
    archiveHourUrl,
    currentWeatherUrl,
    describeWeatherCode,
    firstTrackPoint,
    forecastHourUrl,
    formatWeatherReading,
    lookupHikeWeather,
    weatherFromCurrentResponse,
    weatherFromHourlyResponse,
} from "../js/weather.js";

const START = Date.parse("2024-03-01T00:10:00Z");

function hikeAt(start = START) {
    const imported = hikeFromGpx(`<gpx><trk><name>大帽山</name><trkseg>
        <trkpt lat="22.410117" lon="114.124595"><time>2024-03-01T00:10:00Z</time></trkpt>
        <trkpt lat="22.420000" lon="114.140000"><time>2024-03-01T02:10:00Z</time></trkpt>
    </trkseg></trk></gpx>`, { id: "hike_weather", now: 50 });
    assert.equal(imported.ok, true);
    assert.equal(imported.startedAt, start);
    assert.equal(imported.hike.weather, "--");
    return imported;
}

function jsonResponse(body, ok = true) {
    return { ok, json: async () => body };
}

function hourlyBody(time, temp, code) {
    return {
        hourly: {
            time: [time, "2024-03-01T01:00"],
            temperature_2m: [temp, 99],
            weather_code: [code, 0],
        },
    };
}

test("weather labels match a live recording", () => {
    const cases = [
        [0, "Clear", "fa-sun"],
        [2, "Partly Cloudy", "fa-cloud-sun"],
        [3, "Partly Cloudy", "fa-cloud-sun"],
        [45, "Foggy", "fa-smog"],
        [61, "Rain", "fa-cloud-rain"],
        [73, "Snow", "fa-snowflake"],
        [95, "Thunderstorm", "fa-cloud-bolt"],
        [80, "Clear", "fa-sun"],
    ];
    for (const [code, desc, icon] of cases) {
        assert.deepEqual(describeWeatherCode(code), { desc, icon });
        assert.equal(formatWeatherReading(18.4, code).text, `18.4°C, ${desc}`);
    }
    assert.equal(formatWeatherReading(0, 0).text, "0°C, Clear");
    assert.equal(formatWeatherReading(null, 0), null);
    assert.equal(weatherFromCurrentResponse({}), null);
    assert.equal(weatherFromCurrentResponse({
        current_weather: { temperature: 20.8, weathercode: 53 },
    }).text, "20.8°C, Rain");
});

test("hourly weather uses the hour closest to the track start", () => {
    const body = {
        hourly: {
            time: ["2024-03-01T00:00", "2024-03-01T01:00"],
            temperature_2m: [16.2, 17.5],
            weather_code: [1, 61],
        },
    };
    assert.equal(weatherFromHourlyResponse(body, Date.parse("2024-03-01T00:10:00Z")).text, "16.2°C, Partly Cloudy");
    assert.equal(weatherFromHourlyResponse(body, Date.parse("2024-03-01T00:50:00Z")).text, "17.5°C, Rain");
    assert.equal(weatherFromHourlyResponse(body, Date.parse("2024-03-01T00:30:00Z")).text, "16.2°C, Partly Cloudy");
    assert.equal(weatherFromHourlyResponse(body, Date.parse("2024-03-01T06:00:00Z")), null);
    assert.equal(weatherFromHourlyResponse({ hourly: { time: ["2024-03-01T00:00"], temperature_2m: [null], weather_code: [0] } }, START), null);
});

test("a dated GPX loads the start hour from the forecast API, then the free archive", async () => {
    const imported = hikeAt();
    assert.deepEqual(firstTrackPoint(imported.hike), { lat: 22.410117, lng: 114.124595 });
    assert.match(forecastHourUrl(22.410117, 114.124595, START), /^https:\/\/api\.open-meteo\.com\/v1\/forecast\?/);
    assert.match(forecastHourUrl(22.410117, 114.124595, START), /hourly=temperature_2m,weather_code/);
    assert.match(forecastHourUrl(22.410117, 114.124595, START), /start_date=2024-03-01/);
    assert.match(forecastHourUrl(22.410117, 114.124595, START), /timezone=UTC/);
    assert.match(archiveHourUrl(22.410117, 114.124595, START), /^https:\/\/archive-api\.open-meteo\.com\/v1\/archive\?/);

    const forecastCalls = [];
    const fromForecast = await lookupHikeWeather(imported.hike, {
        startedAt: imported.startedAt,
        fetch: async (url) => {
            forecastCalls.push(url);
            assert.match(url, /latitude=22\.410117/);
            assert.doesNotMatch(url, /22\.42/);
            return jsonResponse(hourlyBody("2024-03-01T00:00", 16.2, 1));
        },
    });
    assert.equal(fromForecast.text, "16.2°C, Partly Cloudy");
    assert.equal(forecastCalls.length, 1);
    assert.match(forecastCalls[0], /api\.open-meteo\.com\/v1\/forecast/);

    const archiveCalls = [];
    const fromArchive = await lookupHikeWeather(imported.hike, {
        startedAt: imported.startedAt,
        fetch: async (url) => {
            archiveCalls.push(url);
            if (url.includes("archive-api")) return jsonResponse(hourlyBody("2024-03-01T00:00", 15, 45));
            return jsonResponse({ error: true, reason: "Parameter 'start_date' is out of allowed range" }, false);
        },
    });
    assert.equal(fromArchive.text, "15°C, Foggy");
    assert.equal(archiveCalls.length, 2);
    assert.match(archiveCalls[1], /archive-api\.open-meteo\.com/);
});

test("a GPX with no times uses the same current-weather call as recording", async () => {
    const imported = hikeFromGpx(`<gpx><rte><name>Planned</name>
        <rtept lat="22.10" lon="114.10"/>
        <rtept lat="22.20" lon="114.20"/>
    </rte></gpx>`, { id: "hike_now", now: 10 });
    assert.equal(imported.startedAt, null);
    const calls = [];
    const reading = await lookupHikeWeather(imported.hike, {
        startedAt: imported.startedAt,
        fetch: async (url) => {
            calls.push(url);
            return jsonResponse({ current_weather: { temperature: 26, weathercode: 0 } });
        },
    });
    assert.equal(reading.text, "26°C, Clear");
    assert.deepEqual(calls, [currentWeatherUrl(22.1, 114.1)]);
    assert.match(calls[0], /current_weather=true/);
    assert.doesNotMatch(calls[0], /archive-api/);
});

test("weather lookup falls back to current conditions, then leaves the hike blank", async () => {
    const imported = hikeAt();
    const calls = [];
    const reading = await lookupHikeWeather(imported.hike, {
        startedAt: imported.startedAt,
        fetch: async (url) => {
            calls.push(url);
            if (url.includes("current_weather")) {
                return jsonResponse({ current_weather: { temperature: 21, weathercode: 3 } });
            }
            return jsonResponse({ error: true }, false);
        },
    });
    assert.equal(reading.text, "21°C, Partly Cloudy");
    assert.equal(calls.length, 3);
    assert.match(calls[2], /current_weather=true/);

    const failed = await lookupHikeWeather(imported.hike, {
        startedAt: imported.startedAt,
        fetch: async () => {
            throw new Error("offline");
        },
    });
    assert.equal(failed, null);
    assert.equal(await lookupHikeWeather({ points: [] }, { fetch: async () => { throw new Error("nope"); } }), null);
});
