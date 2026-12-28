import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
    ACTIVE_RECORDING_KEY,
    BACKGROUND_NOTE_AFTER_MS,
    BACKGROUND_RECORDING_NOTE,
    RECORDING_MAX_AGE_MS,
    TRACK_MAX_ACCURACY_M,
    TRACK_MIN_MOVE_KM,
    clearActiveRecording,
    decideTrackPoint,
    elapsedSeconds,
    fixIsStale,
    parseRecordingSnapshot,
    readActiveRecording,
    recordingResumePlan,
    writeActiveRecording,
} from "../js/recording.js";

test("elapsed time follows the wall clock across a hidden gap", () => {
    const start = 1_700_000_000_000;
    assert.equal(elapsedSeconds(start, start + 10 * 60 * 1000), 600);
    assert.equal(elapsedSeconds(start, start + 1500), 1);
    assert.equal(elapsedSeconds(start, start - 5), 0);
    assert.equal(elapsedSeconds("nope", start), 0);
});

test("returning to a visible page rearms GPS and keeps a paused hike paused", () => {
    const hidden = recordingResumePlan({
        tracking: true,
        paused: false,
        visibility: "visible",
        hiddenMs: 30_000,
    });
    assert.equal(hidden.refreshClock, true);
    assert.equal(hidden.rearmWatch, true);
    assert.equal(hidden.requestFix, true);
    assert.equal(hidden.wakeLock, true);
    assert.equal(hidden.backgroundNote, true);

    const flicker = recordingResumePlan({
        tracking: true,
        paused: false,
        visibility: "visible",
        hiddenMs: BACKGROUND_NOTE_AFTER_MS - 1,
    });
    assert.equal(flicker.backgroundNote, false);
    assert.equal(flicker.rearmWatch, true);

    const paused = recordingResumePlan({
        tracking: false,
        paused: true,
        visibility: "visible",
        hiddenMs: 30_000,
    });
    assert.equal(paused.refreshClock, false);
    assert.equal(paused.wakeLock, false);
    assert.equal(paused.requestFix, false);
    assert.equal(paused.backgroundNote, false);
    assert.equal(paused.rearmWatch, true);

    const stillHidden = recordingResumePlan({
        tracking: true,
        paused: false,
        visibility: "hidden",
        hiddenMs: 30_000,
    });
    assert.equal(stillHidden.wakeLock, false);
    assert.equal(stillHidden.rearmWatch, false);
    assert.equal(stillHidden.refreshClock, false);
});

test("an in-progress track survives a reload and a saved hike does not stay active", () => {
    const stores = [memoryStore(), memoryStore()];
    const now = 1_700_000_100_000;
    const state = {
        positions: [[22.28, 114.15], [22.281, 114.151]],
        distance: 0.14,
        startTime: now - 125_000,
        duration: 125,
        tracking: true,
        paused: false,
    };
    const written = writeActiveRecording(stores, state, now);
    assert.equal(written.stored, true);
    assert.equal(stores[0].getItem(ACTIVE_RECORDING_KEY), written.json);
    assert.equal(stores[1].getItem(ACTIVE_RECORDING_KEY), written.json);

    const restored = readActiveRecording(stores, now + 5000);
    assert.equal(restored.tracking, true);
    assert.equal(restored.paused, false);
    assert.deepEqual(restored.positions, state.positions);
    assert.equal(restored.distance, 0.14);
    assert.equal(restored.startTime, state.startTime);
    assert.equal(elapsedSeconds(restored.startTime, now + 5000), 130);

    assert.equal(readActiveRecording(stores, now + RECORDING_MAX_AGE_MS + 1), null);
    assert.equal(parseRecordingSnapshot("{", now), null);
    assert.equal(parseRecordingSnapshot(JSON.stringify({ v: 1, savedAt: now + 120_000, tracking: true }), now), null);

    writeActiveRecording(stores, { tracking: false, paused: false }, now);
    assert.equal(stores[0].getItem(ACTIVE_RECORDING_KEY), null);
    assert.equal(readActiveRecording(stores, now), null);

    writeActiveRecording(stores, { ...state, tracking: false, paused: true, duration: 80 }, now);
    const paused = readActiveRecording([memoryStore(), stores[1]], now + 1000);
    assert.equal(paused.paused, true);
    assert.equal(paused.tracking, false);
    assert.equal(paused.duration, 80);
    clearActiveRecording(stores);
    assert.equal(readActiveRecording(stores, now), null);
});

test("a missing GPS fix is treated as stale", () => {
    assert.equal(fixIsStale(0, 10_000), true);
    assert.equal(fixIsStale(1_000, 9_000), true);
    assert.equal(fixIsStale(1_000, 8_999), false);
});

test("the page rearms recording when it becomes visible again", () => {
    const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
    const boot = readFileSync(new URL("../js/boot.js", import.meta.url), "utf8");
    const docs = readFileSync(new URL("../docs/CLOUD_SIGNIN.md", import.meta.url), "utf8");

    assert.match(html, /visibilitychange/);
    assert.match(html, /pagehide/);
    assert.match(html, /navigator\.wakeLock/);
    assert.match(html, /restoreActiveRecording/);
    assert.match(html, /armPositionWatch/);
    assert.match(html, /id="recording-status"/);
    assert.match(html, /#view-map,\s*\n\s*#view-record \{\s*\n\s*touch-action: auto;/);
    assert.match(boot, /recordingSession/);
    assert.match(boot, /decideTrackPoint/);
    assert.match(boot, /ACTIVE_RECORDING_KEY|recording\.js/);
    assert.match(html, /--you-are-here:\s*#007aff/);
    assert.match(html, /function mapLocationIcon\(\) \{\s*return locationDotIcon\('var\(--you-are-here\)'\);/);
    assert.match(html, /icon: mapLocationIcon\(\)/);
    assert.match(html, /function hikerIcon\(\) \{\s*return locationDotIcon\('var\(--you-are-here\)'\);/);
    assert.match(html, /decideTrackPoint/);
    assert.match(docs, /hk100_active_recording_v1/);
    assert.match(docs, /iPhone Safari/);
    assert.match(docs, /18 hours/);
    assert.match(BACKGROUND_RECORDING_NOTE, /track already recorded is kept/);
    assert.doesNotMatch(html, /sportiva/i);
});

test("a recorded fix keeps a real step and drops a jump, a scribble, and a coarse fix", () => {
    assert.equal(TRACK_MAX_ACCURACY_M, 100);
    assert.equal(TRACK_MIN_MOVE_KM, 0.003);

    const coarse = decideTrackPoint(
        { latitude: 22.28, longitude: 114.15, accuracy: 1500, timestamp: 1_000 },
        null
    );
    assert.equal(coarse.accept, false);
    assert.equal(coarse.reason, "accuracy");

    const first = decideTrackPoint(
        { latitude: 22.28, longitude: 114.15, accuracy: 12, timestamp: 2_000 },
        null
    );
    assert.equal(first.accept, true);
    assert.equal(first.reason, "first");
    assert.equal(decideTrackPoint(
        { latitude: 22.28, longitude: 114.15, accuracy: 100, timestamp: 2_000 },
        null
    ).accept, true);
    assert.equal(decideTrackPoint(
        { latitude: 22.28, longitude: 114.15, timestamp: 2_000 },
        null
    ).reason, "first");
    assert.equal(decideTrackPoint({ latitude: 120, longitude: 114.15 }, null).reason, "invalid");

    const anchor = { latitude: 22.28, longitude: 114.15, accuracy: 12, timestamp: 10_000 };
    const jitter = decideTrackPoint(
        { latitude: 22.28001, longitude: 114.15, accuracy: 12, timestamp: 11_000 },
        anchor
    );
    assert.equal(jitter.accept, false);
    assert.equal(jitter.reason, "jitter");
    assert.ok(jitter.distanceKm < TRACK_MIN_MOVE_KM);

    const step = decideTrackPoint(
        { latitude: 22.28012, longitude: 114.15, accuracy: 15, timestamp: 18_000 },
        anchor
    );
    assert.equal(step.accept, true);
    assert.equal(step.reason, "move");
    assert.ok(step.distanceKm > TRACK_MIN_MOVE_KM);

    const spike = decideTrackPoint(
        { latitude: 22.282, longitude: 114.15, accuracy: 20, timestamp: 12_000 },
        anchor
    );
    assert.equal(spike.accept, false);
    assert.equal(spike.reason, "spike");

    const afterLock = decideTrackPoint(
        { latitude: 22.2872, longitude: 114.15, accuracy: 18, timestamp: 10_000 + 10 * 60 * 1000 },
        anchor
    );
    assert.equal(afterLock.accept, true);
    assert.equal(afterLock.reason, "move");

    const stale = decideTrackPoint(
        { latitude: 22.281, longitude: 114.15, accuracy: 8, timestamp: 8_000 },
        anchor
    );
    assert.equal(stale.accept, false);
    assert.equal(stale.reason, "stale");

    const restored = { latitude: 22.28, longitude: 114.15, timestamp: null };
    const resumed = decideTrackPoint(
        { latitude: 22.282, longitude: 114.15, accuracy: 10, timestamp: 12_000 },
        restored
    );
    assert.equal(resumed.accept, true);

    let keptAnchor = null;
    const kept = [];
    const fixes = [
        { latitude: 22.28, longitude: 114.15, accuracy: 800, timestamp: 0 },
        { latitude: 22.28, longitude: 114.15, accuracy: 12, timestamp: 1_000 },
        { latitude: 22.28001, longitude: 114.15, accuracy: 12, timestamp: 2_000 },
        { latitude: 22.28012, longitude: 114.15, accuracy: 12, timestamp: 8_000 },
        { latitude: 22.282, longitude: 114.15, accuracy: 15, timestamp: 9_000 },
        { latitude: 22.28022, longitude: 114.15, accuracy: 12, timestamp: 16_000 },
    ];
    for (const fix of fixes) {
        const decision = decideTrackPoint(fix, keptAnchor);
        if (!decision.accept) continue;
        kept.push([fix.latitude, fix.longitude]);
        keptAnchor = fix;
    }
    assert.deepEqual(kept, [
        [22.28, 114.15],
        [22.28012, 114.15],
        [22.28022, 114.15],
    ]);
});

function memoryStore(initial = {}) {
    const map = new Map(Object.entries(initial));
    return {
        getItem(key) {
            return map.has(key) ? map.get(key) : null;
        },
        setItem(key, value) {
            map.set(key, String(value));
        },
        removeItem(key) {
            map.delete(key);
        },
    };
}
