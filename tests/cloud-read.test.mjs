import assert from "node:assert/strict";
import test from "node:test";

import { readCloudCollections } from "../js/firebase-backend.js";

function denied(message = "Missing or insufficient permissions.") {
    const error = new Error(message);
    error.code = "permission-denied";
    throw error;
}

test("cloud hikes are returned when a later peakPhotos read is denied", async () => {
    const state = await readCloudCollections({
        readProgress: async () => ({
            completedChallenges: { 1: true, 2: true, 7: true },
            completionDates: { 1: "1/1/2026", 2: "2/2/2026", 7: "7/7/2026" },
        }),
        readHikes: async () => ([
            { id: "hike_week1", name: "Week 1", weekId: 1, createdAt: 10, updatedAt: 10 },
            { id: "hike_week2", name: "Week 2", weekId: 2, createdAt: 20, updatedAt: 20 },
            { id: "hike_week7", name: "Week 7", weekId: 7, createdAt: 30, updatedAt: 30 },
        ]),
        readPeakPhotos: async () => denied(),
    });

    assert.deepEqual(state.hikes.map((hike) => hike.id).sort(), ["hike_week1", "hike_week2", "hike_week7"]);
    assert.equal(state.completedChallenges["1"], true);
    assert.deepEqual(state.peakPhotos, {});
    assert.deepEqual(state.cloudRead, { progress: true, hikes: true, peakPhotos: false });
});

test("cloud hikes are returned when the progress read fails", async () => {
    const state = await readCloudCollections({
        readProgress: async () => denied("progress denied"),
        readHikes: async () => ([
            { id: "hike_week1", name: "Week 1", weekId: 1, createdAt: 10, updatedAt: 10 },
        ]),
        readPeakPhotos: async () => ({
            2: { photo: "peak-two", updatedAt: 11 },
        }),
    });

    assert.equal(state.hikes[0].id, "hike_week1");
    assert.equal(state.peakPhotos["2"].photo, "peak-two");
    assert.deepEqual(state.cloudRead, { progress: false, hikes: true, peakPhotos: true });
});

test("a failed hikes read still throws so the account cache can be used", async () => {
    await assert.rejects(
        () => readCloudCollections({
            readProgress: async () => ({ completedChallenges: { 1: true } }),
            readHikes: async () => denied("hikes denied"),
            readPeakPhotos: async () => ({}),
        }),
        (error) => error.code === "permission-denied" && /hikes denied/.test(error.message),
    );
});

test("successful cloud reads keep peak photos and mark every read ok", async () => {
    const state = await readCloudCollections({
        readProgress: async () => ({ completedChallenges: { 2: true } }),
        readHikes: async () => ([{ id: "hike_week2", name: "Week 2", createdAt: 2, updatedAt: 2 }]),
        readPeakPhotos: async () => ({ 2: { photo: "summit", updatedAt: 3 } }),
    });
    assert.equal(state.hikes[0].name, "Week 2");
    assert.equal(state.peakPhotos["2"].photo, "summit");
    assert.deepEqual(state.cloudRead, { progress: true, hikes: true, peakPhotos: true });
});
