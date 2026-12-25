import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
    EDITION4_PEAKS,
    scorePeaksMatchingName,
    scoreRowMatchesQuery,
    weekMatchesQuery,
    weekPeaksInListedOrder,
} from "../js/edition4-scores.js";
import {
    BROUTER_ENDPOINT,
    BROUTER_PROFILE,
    OSRM_FOOT_ENDPOINT,
    brouterRequestUrl,
    fetchWalkingRoute,
    latLngsFromGeoJson,
    osrmFootRequestUrl,
    uniqueRoutePoints,
} from "../js/routing.js";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");

test("Scores search matches Chinese hill names and stored aliases", () => {
    const byName = Object.fromEntries(EDITION4_PEAKS.map((peak) => [peak.name, peak]));
    assert.equal(scoreRowMatchesQuery(byName["大帽山"], ""), true);
    assert.equal(scoreRowMatchesQuery(byName["大帽山"], "大帽"), true);
    assert.equal(scoreRowMatchesQuery(byName["大帽山"], "鳳凰"), false);
    assert.equal(scoreRowMatchesQuery(byName["蓮花山（嶼）"], "蓮花山"), true);
    assert.equal(scoreRowMatchesQuery(byName["蓮花山（荃灣）"], "蓮花山"), true);
    assert.equal(scoreRowMatchesQuery(byName["象山（九龍）"], "象山"), true);
    assert.equal(scoreRowMatchesQuery(byName["象山（大嶼山）"], "象山"), true);
    assert.equal(scoreRowMatchesQuery(byName["萡刀屻"], "薄刀屻"), true);
    assert.equal(scoreRowMatchesQuery(byName["犂壁山"], "犁壁山"), true);
    assert.equal(scoreRowMatchesQuery(byName["羗山"], "羌山"), true);
    assert.equal(scoreRowMatchesQuery(byName["九逕山"], "九徑山"), true);
    assert.equal(scoreRowMatchesQuery(byName["鷹巢山標高柱"], "鷹巢山"), true);
    assert.equal(scoreRowMatchesQuery(byName["中狗牙嶺"], "中狗牙"), true);
    assert.equal(scoreRowMatchesQuery(byName["八仙嶺（純陽峰）"], "八仙嶺"), true);
    assert.equal(scoreRowMatchesQuery(byName["觀音山（羌山）"], "觀音山"), true);
    assert.equal(scoreRowMatchesQuery(byName["桃坑峒"], "桃花峗"), true);
});

test("Schedule search keeps weeks whose hills match Scores names and aliases", () => {
    assert.equal(weekMatchesQuery(24, "大帽山, 四方山, 妙高台, 禾秧山", ""), true);
    assert.equal(weekMatchesQuery(24, "大帽山, 四方山, 妙高台, 禾秧山", "大帽"), true);
    assert.equal(weekMatchesQuery(2, "太平山, 西高山", "大帽"), false);
    assert.equal(weekMatchesQuery(13, "蓮花山, 鱷魚朝天, 石龍拱, 下花山", "蓮花山"), true);
    assert.equal(weekMatchesQuery(26, "大東山, 二東山, 蓮花山, 鴨腳瀝", "蓮花山"), true);
    assert.equal(weekMatchesQuery(23, "大刀屻, 婆髻山", "薄刀屻"), true);
    assert.equal(weekMatchesQuery(25, "黃嶺, 八仙嶺純陽峰, 犂壁山, 屏風山", "犁壁山"), true);
    assert.equal(weekMatchesQuery(22, "靈會山, 大磡森, 羗山, 象山", "羌山"), true);
    assert.equal(weekMatchesQuery(7, "獅子山, 筆架山, 鷹巢山標高柱", "鷹巢山"), true);
    assert.equal(weekMatchesQuery(1, "打爛埕頂", "鳳凰"), false);
});

test("week hills keep Scores coordinates and the listed trail order", () => {
    const week26 = weekPeaksInListedOrder(26, "大東山, 二東山, 蓮花山, 鴨腳瀝");
    assert.deepEqual(week26.map((peak) => peak.name), ["大東山", "二東山", "蓮花山（嶼）", "鴨腳瀝"]);
    assert.equal(week26[0].lat, "22.2572881");
    assert.equal(week26[0].lng, "113.9528467");

    const week13 = weekPeaksInListedOrder(13, "蓮花山, 鱷魚朝天, 石龍拱, 下花山");
    assert.deepEqual(week13.map((peak) => peak.name), ["蓮花山（荃灣）", "鱷魚朝天", "石龍拱", "下花山"]);

    const week28 = weekPeaksInListedOrder(28, "雞公嶺, 大刀屻, 北大刀屻");
    assert.deepEqual(week28.map((peak) => peak.name), ["雞公嶺", "大刀屻", "北大刀屻"]);

    const week2 = weekPeaksInListedOrder(2, "太平山, 西高山");
    assert.deepEqual(week2.map((peak) => [peak.name, peak.lat, peak.lng]), [
        ["太平山", "22.2760385", "114.1454573"],
        ["西高山", "22.2721699", "114.1362938"],
    ]);
});

test("a Scores hill name resolves to one peak, or the first when several match", () => {
    assert.deepEqual(scorePeaksMatchingName("大帽山").map((peak) => peak.rank), [1]);
    assert.equal(scorePeaksMatchingName("大帽山")[0].lat, "22.4101175");
    assert.equal(scorePeaksMatchingName("大帽山")[0].lng, "114.124595");
    assert.deepEqual(scorePeaksMatchingName("蓮花山（嶼）").map((peak) => peak.rank), [7]);
    assert.deepEqual(scorePeaksMatchingName("蓮花山（荃灣）").map((peak) => peak.rank), [24]);
    assert.deepEqual(scorePeaksMatchingName("蓮花山").map((peak) => peak.rank), [7, 24]);
    assert.equal(scorePeaksMatchingName("蓮花山")[0].lat, "22.2659494");
    assert.deepEqual(scorePeaksMatchingName("象山").map((peak) => peak.rank), [21, 56]);
    assert.equal(scorePeaksMatchingName("象山")[0].name, "象山（九龍）");
    assert.deepEqual(scorePeaksMatchingName("薄刀屻").map((peak) => peak.rank), [37]);
    assert.deepEqual(scorePeaksMatchingName(""), []);
});

test("Map pin popups hide Go there only when that completed peak has its own photo", () => {
    const pins = html.slice(html.indexOf("function updateMapPins"), html.indexOf("function scorePeakFromRow"));
    assert.match(pins, /const isDone = weekItem \? completedChallenges\[weekItem\.id\] === true : false;/);
    assert.match(pins, /\$\{isDone && peakPhotoSrc\(peak\.id\) \? '' : `<button type="button" class="popup-go"/);
    assert.match(pins, />Go there<\/button>`\}/);
    assert.match(pins, /peakPhotoPopupHtml\(peak, isDone\)/);
    assert.doesNotMatch(pins, /\$\{isDone \? '' : `<button type="button" class="popup-go"/);
    assert.match(html, /function peakPhotoSrc/);
    assert.match(html, /return entry && entry\.photo \? safeImageSrc\(entry\.photo\) : '';/);
    const photoSrc = html.slice(html.indexOf("function peakPhotoSrc"), html.indexOf("function peakIsCompleted"));
    assert.match(photoSrc, /peakRecord\(peakId\)/);
    assert.match(html, /peakPhotos\[String\(peakId\)\]/);
    const refresh = html.slice(html.indexOf("function refreshTrackerViews"), html.indexOf("function persistTracker"));
    assert.match(refresh, /updateMapPins\(\)/);
    const savePhoto = html.slice(html.indexOf("async function savePeakPhoto"), html.indexOf("function compressPhotoFile"));
    assert.match(savePhoto, /refreshTrackerViews\(\)/);
    const release = html.slice(html.indexOf("function releaseWeekLinks"), html.indexOf("function displayCompletionDate"));
    assert.match(release, /delete completedChallenges\[id\]/);
});

test("the Scores, Schedule, and Map markup keep search, Route, and Go there", () => {
    assert.match(html, /id="score-search"/);
    assert.match(html, /id="schedule-search"/);
    assert.match(html, /Search hill name/);
    assert.match(html, /data-week-route=/);
    assert.match(html, />Route</);
    assert.match(html, /class="popup-go"/);
    assert.match(html, />Go there</);
    assert.match(html, /src="\.\/js\/routing\.js"/);
    assert.match(html, /tile\.openstreetmap\.org/);
    assert.match(html, /plannedRouteLayer = L\.polyline\(\[\], \{ color: '#c81018'/);
    assert.match(html, /historyRouteLayer = L\.polyline\(\[\], \{ color: '#10233a'/);
    assert.match(html, /trackLayer = L\.polyline\(\[\], \{ color: '#c81018'/);
    assert.doesNotMatch(html, /maps\.googleapis\.com/);
    assert.doesNotMatch(html, /sportiva/i);
    assert.match(html, /score-coord/);
    assert.match(html, /data-score-copy/);
    assert.match(html, /打卡建議位置/);
    assert.match(html, /function locateScoreHillOnMap/);
    assert.match(html, /function scorePeakFromRow/);
    assert.match(html, /closest\('\.score-name'\)/);
    assert.match(html, /scorePeaksMatchingName/);
    const locate = html.slice(html.indexOf("function locateScoreHillOnMap"), html.indexOf("function calculateDistance"));
    assert.match(locate, /switchTab\('map'\)/);
    assert.match(locate, /map\.setView\(\[lat, lng\], 15/);
    assert.match(locate, /openPopup/);
    const scoresClick = html.slice(html.indexOf("const edition4List"), html.indexOf("function updateProgressRing"));
    assert.match(scoresClick, /data-score-copy/);
    assert.match(scoresClick, /locateScoreHillOnMap/);
    assert.ok(scoresClick.indexOf("data-score-copy") < scoresClick.indexOf("locateScoreHillOnMap"));
});

test("BRouter requests stay on the free hiking profile and GeoJSON becomes map points", () => {
    assert.equal(BROUTER_ENDPOINT, "https://brouter.de/brouter");
    assert.equal(BROUTER_PROFILE, "hiking-mountain");
    const url = brouterRequestUrl([
        { lat: 22.2760385, lng: 114.1454573 },
        { lat: 22.2760385, lng: 114.1454573 },
        { lat: 22.2721699, lng: 114.1362938 },
    ]);
    assert.match(url, /^https:\/\/brouter\.de\/brouter\?/);
    assert.match(url, /profile=hiking-mountain/);
    assert.match(url, /format=geojson/);
    assert.equal(url.includes("key="), false);
    assert.equal(OSRM_FOOT_ENDPOINT, "https://routing.openstreetmap.de/routed-foot/route/v1/foot");
    const osrmUrl = osrmFootRequestUrl([
        { lat: 22.2760385, lng: 114.1454573 },
        { lat: 22.2721699, lng: 114.1362938 },
    ]);
    assert.match(osrmUrl, /^https:\/\/routing\.openstreetmap\.de\/routed-foot\/route\/v1\/foot\//);
    assert.equal(osrmUrl.includes("key="), false);
    assert.deepEqual(
        uniqueRoutePoints([
            { lat: "22.2760385", lng: "114.1454573" },
            { lat: 22.2760385, lng: 114.1454573 },
            { lat: 22.2721699, lng: 114.1362938 },
        ]).map((point) => [point.lat, point.lng]),
        [[22.2760385, 114.1454573], [22.2721699, 114.1362938]],
    );

    const latlngs = latLngsFromGeoJson({
        type: "FeatureCollection",
        features: [{
            type: "Feature",
            geometry: {
                type: "LineString",
                coordinates: [[114.1454573, 22.2760385], [114.14, 22.274], [114.1362938, 22.2721699]],
            },
        }],
    });
    assert.deepEqual(latlngs, [[22.2760385, 114.1454573], [22.274, 114.14], [22.2721699, 114.1362938]]);
    assert.deepEqual(latLngsFromGeoJson({ features: [] }), []);
});

test("a failed walking lookup does not invent a straight line", async () => {
    const failed = await fetchWalkingRoute(
        [{ lat: 22.2760385, lng: 114.1454573 }, { lat: 22.2721699, lng: 114.1362938 }],
        async () => ({ ok: false, json: async () => ({}) }),
    );
    assert.equal(failed.ok, false);
    assert.deepEqual(failed.latlngs, []);

    const empty = await fetchWalkingRoute(
        [{ lat: 22.2760385, lng: 114.1454573 }, { lat: 22.2721699, lng: 114.1362938 }],
        async () => ({ ok: true, json: async () => ({ type: "FeatureCollection", features: [] }) }),
    );
    assert.equal(empty.ok, false);
    assert.deepEqual(empty.latlngs, []);

    const routed = await fetchWalkingRoute(
        [{ lat: 22.2760385, lng: 114.1454573 }, { lat: 22.2721699, lng: 114.1362938 }],
        async (url) => {
            assert.match(String(url), /brouter\.de\/brouter/);
            return {
                ok: true,
                json: async () => ({
                    type: "FeatureCollection",
                    features: [{
                        properties: { "track-length": "1410" },
                        geometry: {
                            type: "LineString",
                            coordinates: [[114.1454573, 22.2760385], [114.139, 22.273], [114.1362938, 22.2721699]],
                        },
                    }],
                }),
            };
        },
    );
    assert.equal(routed.ok, true);
    assert.equal(routed.latlngs.length, 3);
    assert.equal(routed.distanceMeters, 1410);

    const fallback = await fetchWalkingRoute(
        [{ lat: 22.2760385, lng: 114.1454573 }, { lat: 22.2721699, lng: 114.1362938 }],
        async (url) => {
            if (String(url).includes("brouter.de")) {
                return { ok: false, json: async () => ({}) };
            }
            assert.match(String(url), /routing\.openstreetmap\.de\/routed-foot/);
            return {
                ok: true,
                json: async () => ({
                    code: "Ok",
                    routes: [{
                        distance: 1411.6,
                        geometry: {
                            type: "LineString",
                            coordinates: [[114.1454573, 22.2760385], [114.14, 22.274], [114.1362938, 22.2721699]],
                        },
                    }],
                }),
            };
        },
    );
    assert.equal(fallback.ok, true);
    assert.equal(fallback.latlngs.length, 3);
    assert.equal(fallback.distanceMeters, 1411.6);
});
