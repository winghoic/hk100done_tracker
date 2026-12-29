import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createIndexedDbPhotoStore, createTrackerSync } from "../js/cloud-sync.js";
import {
    applyUiEdits,
    cloudDocumentPlan,
    collectStatePhotos,
    hikePhotoList,
    hydrateStatePhotos,
    mergeByRecency,
    normalizeState,
    shrinkHikeForCloud,
    shrinkPeakPhotoForCloud,
    stampState,
    stripStatePhotos,
} from "../js/sync-model.js";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const rules = readFileSync(new URL("../firestore.rules", import.meta.url), "utf8");
const backend = readFileSync(new URL("../js/firebase-backend.js", import.meta.url), "utf8");

test("peak photos are stored per peak, not per schedule week or hike", () => {
    const state = normalizeState({
        completedChallenges: { 2: true },
        hikes: [{
            id: "hike_week2",
            name: "Peak pair",
            photo: "hike-one",
            photos: ["hike-two"],
            weekId: 2,
            createdAt: 1,
        }],
        peakPhotos: {
            2: { photo: "taiping", updatedAt: 10 },
            3: { photo: "sai-ko", updatedAt: 11 },
            99: { photo: "ignored-week", updatedAt: 12 },
            0: { photo: "bad", updatedAt: 1 },
            101: { photo: "bad", updatedAt: 1 },
        },
    });

    assert.equal(state.peakPhotos["2"].photo, "taiping");
    assert.equal(state.peakPhotos["3"].photo, "sai-ko");
    assert.equal(state.peakPhotos["99"].photo, "ignored-week");
    assert.equal(state.peakPhotos["0"], undefined);
    assert.equal(state.peakPhotos["101"], undefined);
    assert.deepEqual(hikePhotoList(state.hikes[0]), ["hike-one", "hike-two"]);
});

test("saving a peak photo does not rewrite hike photos, and two peaks can differ", () => {
    const previous = stampState({}, {
        completedChallenges: { 2: true },
        completionDates: { 2: "2/2/2026" },
        hikes: [{ id: "hike_1", name: "Ridge", photo: "keep-me", photos: ["also-keep"], createdAt: 1 }],
        peakPhotos: {},
    }, 100);
    const next = stampState(previous, {
        completedChallenges: { 2: true },
        completionDates: { 2: "2/2/2026" },
        hikes: [{ id: "hike_1", name: "Ridge", photo: "keep-me", photos: ["also-keep"], createdAt: 1 }],
        peakPhotos: {
            2: { photo: "peak-two" },
            3: { photo: "peak-three" },
        },
    }, 200);

    assert.equal(next.hikes[0].updatedAt, previous.hikes[0].updatedAt);
    assert.deepEqual(hikePhotoList(next.hikes[0]), ["keep-me", "also-keep"]);
    assert.equal(next.peakPhotos["2"].photo, "peak-two");
    assert.equal(next.peakPhotos["3"].photo, "peak-three");
    assert.equal(next.peakPhotos["2"].updatedAt, 200);
    assert.equal(next.peakPhotos["3"].updatedAt, 200);

    const edited = applyUiEdits(previous, previous, {
        completedChallenges: { 2: true },
        completionDates: { 2: "2/2/2026" },
        hikes: previous.hikes,
        peakPhotos: { 2: { photo: "peak-two" } },
    });
    assert.equal(edited.peakPhotos["2"].photo, "peak-two");
    assert.deepEqual(hikePhotoList(edited.hikes[0]), ["keep-me", "also-keep"]);
});

test("removing a peak photo writes a tombstone so an older copy cannot restore it", () => {
    const previous = stampState({}, {
        peakPhotos: { 4: { photo: "summit" } },
        hikes: [],
    }, 100);
    const removed = stampState(previous, { peakPhotos: { 4: { photo: null } }, hikes: [] }, 200);
    assert.equal(removed.peakPhotos["4"].photo, null);
    assert.equal(removed.peakPhotos["4"].updatedAt, 200);
    const restored = mergeByRecency(previous, removed);
    assert.equal(restored.peakPhotos["4"].photo, null);
});

test("cloud peak photos use one document per peak and do not drop hike photos", () => {
    const hikePhoto = "h".repeat(1000);
    const state = normalizeState({
        completedChallenges: { 2: true },
        hikes: [{ id: "hike_keep", photo: hikePhoto, createdAt: 1 }],
        peakPhotos: {
            2: { photo: "p".repeat(1000), updatedAt: 5 },
            3: { photo: "q".repeat(1000), updatedAt: 6 },
        },
    });
    const plan = cloudDocumentPlan("ada", ["hike_keep"], state, ["9"]);
    assert.equal(plan.progress.peakPhotos, undefined);
    assert.deepEqual(plan.peakPhotos.map((entry) => entry.path), [
        ["users", "ada", "peakPhotos", "2"],
        ["users", "ada", "peakPhotos", "3"],
    ]);
    assert.equal(plan.peakPhotos[0].data.photo, "p".repeat(1000));
    assert.deepEqual(plan.deletePeakPhotoPaths, [["users", "ada", "peakPhotos", "9"]]);
    assert.equal(plan.hikes[0].data.photo, hikePhoto);
    assert.equal(plan.hikes[0].data.photoOmitted, false);

    const oversized = shrinkPeakPhotoForCloud({ photo: "x".repeat(900000), updatedAt: 8 }, 1000);
    assert.equal(oversized.photo, null);
    assert.equal(oversized.photoOmitted, true);
    const hikeKept = shrinkHikeForCloud({
        id: "hike_keep",
        photo: hikePhoto,
        createdAt: 1,
    });
    assert.equal(hikeKept.photo, hikePhoto);
    assert.equal(hikeKept.photoOmitted, false);

    const omittedMerge = mergeByRecency(
        { peakPhotos: { 2: { photo: null, photoOmitted: true, updatedAt: 50 } }, hikes: [] },
        { peakPhotos: { 2: { photo: "local-peak", updatedAt: 40 } }, hikes: [] },
    );
    assert.equal(omittedMerge.peakPhotos["2"].photo, "local-peak");
    assert.equal(omittedMerge.peakPhotos["2"].photoOmitted, false);
});

test("guest mode keeps peak photos on this device across a reload", async () => {
    const storage = memoryStorage();
    const sync = createTrackerSync({
        config: { enabled: false },
        storage,
        createBackend: async () => null,
        now: () => 1_700_000_000_000,
    });
    await sync.start();
    await sync.saveEdit(
        { completedChallenges: {}, completionDates: {}, hikes: [], peakPhotos: {} },
        {
            completedChallenges: { 2: true },
            completionDates: { 2: "2/2/2026" },
            hikes: [{ id: "hike_1", name: "Guest ridge", photo: "history-photo", createdAt: 5 }],
            peakPhotos: { 2: { photo: "guest-peak" } },
        },
    );
    const stored = JSON.parse(storage.getItem("hk100_guest_v1"));
    assert.equal(stored.peakPhotos["2"].photo, "guest-peak");
    assert.equal(stored.hikes[0].photo, "history-photo");

    const reloaded = createTrackerSync({
        config: { enabled: false },
        storage,
        createBackend: async () => null,
    });
    await reloaded.start();
    assert.equal(reloaded.snapshot().state.peakPhotos["2"].photo, "guest-peak");
    assert.equal(reloaded.snapshot().state.hikes[0].photo, "history-photo");
});

test("photos already in localStorage move to IndexedDB and still reload", async () => {
    const hikePhoto = "data:image/jpeg;base64,aaaahike";
    const peakPhoto = "data:image/jpeg;base64,aaaapeak";
    const storage = memoryStorage({
        hk100_guest_v1: JSON.stringify({
            completedChallenges: { 2: true },
            completionDates: { 2: "2/2/2026" },
            hikes: [{ id: "hike_1", name: "Guest ridge", photo: hikePhoto, createdAt: 5 }],
            peakPhotos: { 2: { photo: peakPhoto, updatedAt: 6 } },
        }),
    });
    const photoStore = memoryPhotoStore();
    const sync = createTrackerSync({
        config: { enabled: false },
        storage,
        photoStore,
        createBackend: async () => null,
    });
    await sync.start();
    assert.equal(sync.snapshot().state.hikes[0].photo, hikePhoto);
    assert.equal(sync.snapshot().state.peakPhotos["2"].photo, peakPhoto);
    const stored = JSON.parse(storage.getItem("hk100_guest_v1"));
    assert.equal(stored.hikes[0].photo, null);
    assert.equal(stored.peakPhotos["2"].photo, null);
    assert.equal(stored.peakPhotos["2"].updatedAt, 6);
    assert.deepEqual(collectStatePhotos(sync.snapshot().state), {
        hikes: { hike_1: [hikePhoto] },
        peaks: { 2: peakPhoto },
    });
    assert.deepEqual(await photoStore.read("hk100_guest_v1"), {
        hikes: { hike_1: [hikePhoto] },
        peaks: { 2: peakPhoto },
    });

    const reloaded = createTrackerSync({
        config: { enabled: false },
        storage,
        photoStore,
        createBackend: async () => null,
    });
    await reloaded.start();
    assert.equal(reloaded.snapshot().state.hikes[0].photo, hikePhoto);
    assert.equal(reloaded.snapshot().state.peakPhotos["2"].photo, peakPhoto);
});

test("a failed IndexedDB copy leaves the localStorage photos in place", async () => {
    const peakPhoto = "data:image/jpeg;base64,keep-local";
    const storage = memoryStorage({
        hk100_guest_v1: JSON.stringify({
            peakPhotos: { 2: { photo: peakPhoto, updatedAt: 6 } },
            hikes: [],
        }),
    });
    const photoStore = memoryPhotoStore({ failWrite: true });
    const sync = createTrackerSync({
        config: { enabled: false },
        storage,
        photoStore,
        createBackend: async () => null,
    });
    await sync.start();
    assert.equal(sync.snapshot().state.peakPhotos["2"].photo, peakPhoto);
    assert.equal(JSON.parse(storage.getItem("hk100_guest_v1")).peakPhotos["2"].photo, peakPhoto);
});

test("saving photos larger than localStorage succeeds when IndexedDB is available", async () => {
    const storage = quotaStorage(8000);
    const photoStore = memoryPhotoStore();
    const sync = createTrackerSync({
        config: { enabled: false },
        storage,
        photoStore,
        createBackend: async () => null,
        now: () => 1_700_000_000_000,
    });
    await sync.start();
    const peakPhotos = {};
    for (let id = 1; id <= 100; id += 1) {
        peakPhotos[id] = { photo: `peak-${id}-${"p".repeat(80)}` };
    }
    const hikePhoto = `hike-${"h".repeat(400)}`;
    await sync.saveEdit(
        { completedChallenges: {}, completionDates: {}, hikes: [], peakPhotos: {} },
        {
            completedChallenges: { 2: true },
            completionDates: { 2: "2/2/2026" },
            hikes: [{ id: "hike_1", name: "Guest ridge", photo: hikePhoto, createdAt: 5 }],
            peakPhotos,
        },
    );
    assert.equal(sync.snapshot().state.hikes[0].photo, hikePhoto);
    assert.equal(Object.keys(sync.snapshot().state.peakPhotos).length, 100);
    assert.equal(sync.snapshot().state.peakPhotos["100"].photo, peakPhotos[100].photo);
    const stored = JSON.parse(storage.getItem("hk100_guest_v1"));
    assert.equal(stored.hikes[0].photo, null);
    assert.equal(stored.peakPhotos["1"].photo, null);
    assert.ok(storage.getItem("hk100_guest_v1").length < 8000);

    const reloaded = createTrackerSync({
        config: { enabled: false },
        storage,
        photoStore,
        createBackend: async () => null,
    });
    await reloaded.start();
    assert.equal(reloaded.snapshot().state.hikes[0].photo, hikePhoto);
    assert.equal(reloaded.snapshot().state.peakPhotos["50"].photo, peakPhotos[50].photo);
    assert.equal(reloaded.snapshot().state.peakPhotos["100"].photo, peakPhotos[100].photo);
});

test("without IndexedDB, a photo that does not fit in localStorage is still refused", async () => {
    const storage = quotaStorage(1800);
    const sync = createTrackerSync({
        config: { enabled: false },
        storage,
        createBackend: async () => null,
        now: () => 1_700_000_000_000,
    });
    await sync.start();
    await assert.rejects(
        () => sync.saveEdit(
            { completedChallenges: {}, completionDates: {}, hikes: [], peakPhotos: {} },
            {
                completedChallenges: {},
                completionDates: {},
                hikes: [{ id: "hike_1", name: "Guest ridge", photo: "x".repeat(2000), createdAt: 5 }],
                peakPhotos: {},
            },
        ),
        (error) => error && error.code === "quota-exceeded",
    );
    assert.equal(sync.snapshot().state.hikes.length, 0);
});

test("signed-in cache photos move to IndexedDB and survive a reload", async () => {
    const hikePhoto = "data:image/jpeg;base64,cachedhike";
    const peakPhoto = "data:image/jpeg;base64,cachedpeak";
    const storage = memoryStorage({
        hk100_user_v1_ada: JSON.stringify({
            hikes: [{ id: "cached", name: "Cached ridge", photo: hikePhoto, createdAt: 9, updatedAt: 9 }],
            peakPhotos: { 2: { photo: peakPhoto, updatedAt: 10 } },
        }),
    });
    const photoStore = memoryPhotoStore();
    const backend = signedInBackend({
        hikes: [{ id: "cached", name: "Cached ridge", photo: hikePhoto, createdAt: 9, updatedAt: 9 }],
        peakPhotos: { 2: { photo: peakPhoto, updatedAt: 10 } },
    });
    const sync = createTrackerSync({
        config: {
            enabled: true,
            apiKey: "test-api-key",
            authDomain: "demo.firebaseapp.com",
            projectId: "demo",
            appId: "1:2:web:abc",
        },
        storage,
        photoStore,
        createBackend: async () => backend,
        now: () => 1_700_000_000_000,
    });
    await sync.start();
    await sync.whenIdle();
    await sync.signInWithGoogle();
    await sync.whenIdle();
    assert.equal(sync.snapshot().state.hikes[0].photo, hikePhoto);
    assert.equal(sync.snapshot().state.peakPhotos["2"].photo, peakPhoto);
    const cached = JSON.parse(storage.getItem("hk100_user_v1_ada"));
    assert.equal(cached.hikes[0].photo, null);
    assert.equal(cached.peakPhotos["2"].photo, null);
    assert.equal((await photoStore.read("hk100_user_v1_ada")).peaks["2"], peakPhoto);

    const reloaded = createTrackerSync({
        config: {
            enabled: true,
            apiKey: "test-api-key",
            authDomain: "demo.firebaseapp.com",
            projectId: "demo",
            appId: "1:2:web:abc",
        },
        storage,
        photoStore,
        createBackend: async () => signedInBackend({
            hikes: [{ id: "cached", name: "Cached ridge", createdAt: 9, updatedAt: 9, photo: null, photoOmitted: true }],
            peakPhotos: { 2: { photo: null, photoOmitted: true, updatedAt: 10 } },
        }),
        now: () => 1_700_000_000_000,
    });
    await reloaded.start();
    await reloaded.whenIdle();
    await reloaded.signInWithGoogle();
    await reloaded.whenIdle();
    assert.equal(reloaded.snapshot().state.hikes[0].photo, hikePhoto);
    assert.equal(reloaded.snapshot().state.peakPhotos["2"].photo, peakPhoto);
});

test("strip and hydrate keep hike and peak photo bytes out of the metadata copy", () => {
    const state = normalizeState({
        hikes: [{ id: "hike_1", photo: "one", photos: ["two"], createdAt: 1 }],
        peakPhotos: { 3: { photo: "peak", updatedAt: 4 } },
    });
    const stripped = stripStatePhotos(state);
    assert.equal(stripped.hikes[0].photo, null);
    assert.equal(stripped.peakPhotos["3"].photo, null);
    const restored = hydrateStatePhotos(stripped, collectStatePhotos(state));
    assert.deepEqual(hikePhotoList(restored.hikes[0]), ["one", "two"]);
    assert.equal(restored.peakPhotos["3"].photo, "peak");
    assert.equal(createIndexedDbPhotoStore(null), null);
});

test("History asks which route peak a conquest photo belongs to, and the Map only displays it", () => {
    assert.match(html, /id="peak-photo-input"/);
    assert.match(html, /function peakPhotoPopupHtml/);
    assert.match(html, /function startHikePeakPhotoUpload/);
    assert.match(html, /Which peak is this photo for\?/);
    assert.match(html, /Add peak photo/);
    assert.match(html, /data-hike-action="peak-photo"/);
    assert.doesNotMatch(html, /data-peak-upload=/);
    assert.doesNotMatch(html, /data-peak-remove=/);
    assert.doesNotMatch(html, /Upload photo/);
    assert.doesNotMatch(html, /Replace photo/);
    const popupFn = html.slice(html.indexOf("function peakPhotoPopupHtml"), html.indexOf("function handleMapPopupClick"));
    assert.doesNotMatch(popupFn, /upload|Remove photo|Replace photo/i);
    const popupPhotoCss = html.slice(html.indexOf(".popup-peak-photo img"), html.indexOf(".hike-peak-photos"));
    assert.match(popupPhotoCss, /object-fit:\s*contain/);
    assert.match(popupPhotoCss, /max-width:\s*100%/);
    assert.match(popupPhotoCss, /max-height:\s*220px/);
    assert.doesNotMatch(popupPhotoCss, /object-fit:\s*cover/);
    assert.doesNotMatch(popupPhotoCss, /max-height:\s*84px/);
    assert.match(html, /MAX_WIDTH = 800/);
    assert.match(html, /toDataURL\('image\/jpeg', 0\.6\)/);
    assert.match(html, /hk100_photos_v1/);
    assert.match(html, /indexedDB/);
    assert.match(html, /class="popup-go"/);
    assert.match(html, /tile\.openstreetmap\.org/);
    assert.match(rules, /match \/peakPhotos\/\{peakId\}/);
    assert.match(backend, /users", uid, "peakPhotos"/);
    assert.doesNotMatch(html, /sportiva/i);
});

function memoryStorage(initial = {}) {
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
        dump() {
            return Object.fromEntries(map);
        },
    };
}

function quotaStorage(limit, initial = {}) {
    const inner = memoryStorage(initial);
    return {
        getItem(key) {
            return inner.getItem(key);
        },
        setItem(key, value) {
            const next = { ...inner.dump(), [key]: String(value) };
            const size = Object.values(next).reduce((sum, item) => sum + item.length, 0);
            if (size > limit) {
                const error = new Error("quota");
                error.name = "QuotaExceededError";
                error.code = 22;
                throw error;
            }
            inner.setItem(key, value);
        },
        removeItem(key) {
            inner.removeItem(key);
        },
        dump() {
            return inner.dump();
        },
    };
}

function memoryPhotoStore({ failWrite = false } = {}) {
    const map = new Map();
    return {
        async available() {
            return true;
        },
        async read(key) {
            return map.has(key) ? structuredClone(map.get(key)) : { hikes: {}, peaks: {} };
        },
        async write(key, photos) {
            if (failWrite) throw new Error("IndexedDB write failed");
            map.set(key, structuredClone(photos));
        },
        async clear(key) {
            map.delete(key);
        },
    };
}

function signedInBackend(cloud) {
    const account = {
        uid: "ada",
        displayName: "Ada Lovelace",
        email: "ada@example.com",
        photoURL: "",
        providerId: "google.com",
    };
    return {
        current: null,
        listener: null,
        emit(user) {
            this.listener?.(user);
        },
        async completeRedirect() {
            return { error: null };
        },
        onAuthStateChanged(callback) {
            this.listener = callback;
            queueMicrotask(() => callback(this.current));
            return () => {
                if (this.listener === callback) this.listener = null;
            };
        },
        async signInWithGoogle() {
            this.current = account;
            this.emit(this.current);
        },
        async signOut() {
            this.current = null;
            this.emit(null);
        },
        async readCloud() {
            return cloud;
        },
        async writeBackup() {},
        async writeState() {},
    };
}
