import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createTrackerSync } from "../js/cloud-sync.js";
import { readCloudCollections } from "../js/firebase-backend.js";
import { firebaseConfig } from "../js/firebase-config.js";
import {
    applyUiEdits,
    cloudDocumentPlan,
    createHikeId,
    encodeFirestoreValue,
    explainAuthError,
    hikeWeekIds,
    isFirebaseConfigReady,
    mergeByRecency,
    normalizeState,
    planAccountLoad,
    readGuestState,
    hikePhotoAddBlock,
    hikePhotoList,
    MAX_HIKE_PHOTOS,
    shrinkHikeForCloud,
    stampState,
    toFirebaseAppConfig,
    userStorageKey,
} from "../js/sync-model.js";

const READY = {
    enabled: true,
    apiKey: "test-api-key",
    authDomain: "demo.firebaseapp.com",
    projectId: "demo",
    appId: "1:2:web:abc",
};

test("blank and placeholder Firebase config stays disabled", () => {
    assert.equal(isFirebaseConfigReady({ enabled: false, apiKey: "", authDomain: "", projectId: "", appId: "" }), false);
    assert.equal(isFirebaseConfigReady({ ...READY, enabled: false }), false);
    assert.equal(isFirebaseConfigReady({ ...READY, apiKey: "YOUR_API_KEY" }), false);
    assert.equal(isFirebaseConfigReady({ ...READY, projectId: "" }), false);
    assert.equal(isFirebaseConfigReady(READY), true);
    assert.deepEqual(toFirebaseAppConfig({ ...READY, storageBucket: "" }).storageBucket, undefined);
    assert.equal(toFirebaseAppConfig(READY).projectId, "demo");
});

test("legacy guest keys are adopted and new guest data is kept separate from a user cache", () => {
    const storage = memoryStorage({
        "hk100_progress_default-app-id": JSON.stringify({
            completedChallenges: { 1: true },
            completionDates: { 1: "1/1/2026" },
        }),
        "hk100_history_default-app-id": JSON.stringify([
            { id: "local_20", name: "Probe Hike", distance: "3.50", duration: 120, weekId: 1, points: [[22.2, 114.2]] },
        ]),
    });
    const guest = readGuestState(storage);
    assert.equal(guest.completedChallenges["1"], true);
    assert.equal(guest.hikes[0].name, "Probe Hike");
    assert.deepEqual(guest.hikes[0].points, [[22.2, 114.2]]);
    assert.notEqual(userStorageKey("ada"), userStorageKey("grace"));
    assert.equal(userStorageKey("ada").includes("hk100_guest_v1"), false);
});

test("hikes sort by time and cloud documents cannot contain nested arrays", () => {
    const state = normalizeState({
        hikes: [
            { id: "hike_b", name: "Older", createdAt: 10, points: [[22.1, 114.1]] },
            { id: "hike_a", name: "Newer", createdAt: 50, points: [{ lat: 22.3, lng: 114.3 }] },
        ],
    });
    assert.deepEqual(state.hikes.map((hike) => hike.name), ["Newer", "Older"]);
    assert.deepEqual(state.hikes[0].points, [[22.3, 114.3]]);
    const encoded = encodeFirestoreValue(state);
    assert.deepEqual(encoded.hikes[0].points, [{ lat: 22.3, lng: 114.3 }]);
    assert.equal(encoded.hikes.some((hike) => hike.points.some((point) => Array.isArray(point))), false);
    const plan = cloudDocumentPlan("ada", ["hike_old"], state);
    assert.deepEqual(plan.progressPath, ["users", "ada", "tracker", "progress"]);
    assert.deepEqual(plan.deleteHikePaths, [["users", "ada", "hikes", "hike_old"]]);
    assert.equal(createHikeId(123, 0.5).startsWith("hike_123_"), true);
});

test("a hike keeps a single schedule week and can store several", () => {
    const legacy = normalizeState({
        hikes: [{ id: "hike_old", name: "One week", weekId: 4, createdAt: 1 }],
    });
    assert.equal(legacy.hikes[0].weekId, 4);
    assert.deepEqual(legacy.hikes[0].weekIds, [4]);
    assert.deepEqual(hikeWeekIds({ weekId: "23" }), [23]);

    const several = normalizeState({
        hikes: [{ id: "hike_long", name: "Two weeks", weekIds: ["6", 5, 5], createdAt: 2 }],
    });
    assert.equal(several.hikes[0].weekId, 5);
    assert.deepEqual(several.hikes[0].weekIds, [5, 6]);
    assert.deepEqual(encodeFirestoreValue(several.hikes[0]).weekIds, [5, 6]);

    const messy = normalizeState({
        hikes: [{ id: "hike_messy", name: "Messy", weekId: "5", weekIds: [0, 32, 5.5, true, "6"], createdAt: 4 }],
    });
    assert.deepEqual(messy.hikes[0].weekIds, [5, 6]);
    assert.equal(messy.hikes[0].weekId, 5);

    const cleared = normalizeState({
        hikes: [{ id: "hike_free", name: "Free", weekId: null, weekIds: [], createdAt: 3 }],
    });
    assert.equal(cleared.hikes[0].weekId, null);
    assert.deepEqual(cleared.hikes[0].weekIds, []);

    const before = stampState({}, {
        hikes: [{ id: "hike_1", name: "Ridge", weekId: 5, weekIds: [5], createdAt: 1 }],
    }, 100);
    const after = stampState(before, {
        hikes: [{ id: "hike_1", name: "Ridge", weekId: 5, weekIds: [5, 6], createdAt: 1 }],
    }, 200);
    assert.deepEqual(after.hikes[0].weekIds, [5, 6]);
    assert.equal(after.hikes[0].weekId, 5);
    assert.equal(after.hikes[0].updatedAt, 200);

    const same = stampState(after, {
        hikes: [{ id: "hike_1", name: "Ridge", weekId: 5, weekIds: [5, 6], createdAt: 1 }],
    }, 300);
    assert.deepEqual(same.hikes[0].weekIds, [5, 6]);
    assert.equal(same.hikes[0].updatedAt, 200);
});

test("merge keeps both sides, prefers the newer hike, and an edit made before cloud data loads does not wipe it", () => {
    const cloud = normalizeState({
        completedChallenges: { 2: true },
        completionDates: { 2: "2/2/2026" },
        hikes: [{ id: "shared", name: "Cloud name", updatedAt: 10, createdAt: 10 }],
    });
    const guest = normalizeState({
        completedChallenges: { 3: true },
        completionDates: { 3: "3/3/2026" },
        hikes: [
            { id: "shared", name: "Guest name", updatedAt: 20, createdAt: 10 },
            { id: "guest-only", name: "Local only", updatedAt: 5, createdAt: 5 },
        ],
    });
    const merged = mergeByRecency(cloud, guest);
    assert.equal(merged.hikes.find((hike) => hike.id === "shared").name, "Guest name");
    assert.equal(merged.hikes.some((hike) => hike.id === "guest-only"), true);
    assert.equal(merged.completedChallenges["2"], true);
    assert.equal(merged.completedChallenges["3"], true);

    const tied = mergeByRecency(
        { ...cloud, hikes: [{ id: "shared", name: "Cloud name", updatedAt: 10, createdAt: 10 }] },
        { hikes: [{ id: "shared", name: "Guest name", updatedAt: 10, createdAt: 10 }] }
    );
    assert.equal(tied.hikes[0].name, "Cloud name");

    const edited = applyUiEdits(cloud, { completedChallenges: {}, completionDates: {}, hikes: [] }, {
        completedChallenges: {},
        completionDates: {},
        hikes: [{ id: "new-hike", name: "Recorded early", createdAt: 30 }],
    });
    assert.equal(edited.completedChallenges["2"], true);
    assert.deepEqual(edited.hikes.map((hike) => hike.id).sort(), ["new-hike", "shared"]);
});

test("un-completing a week writes a tombstone instead of letting an older device restore it", () => {
    const previous = stampState({}, { completedChallenges: { 4: true }, completionDates: { 4: "4/4/2026" }, hikes: [] }, 100);
    const next = stampState(previous, { completedChallenges: {}, completionDates: {}, hikes: [] }, 200);
    assert.equal(next.completedChallenges["4"], undefined);
    assert.equal(next.challengeMeta["4"].done, false);
    assert.equal(next.challengeMeta["4"].updatedAt, 200);
    const restored = mergeByRecency(previous, next);
    assert.equal(restored.completedChallenges["4"], undefined);
});

test("oversized photos stay marked for local-only storage", () => {
    const shrunk = shrinkHikeForCloud({
        id: "hike_1",
        name: "Photo hike",
        photo: "x".repeat(900000),
        points: [[22, 114]],
        createdAt: 1,
    }, 1000);
    assert.equal(shrunk.photo, null);
    assert.equal(shrunk.photos, undefined);
    assert.equal(shrunk.photoOmitted, true);
    assert.equal(shrunk.points.length, 1);
});

test("a hike keeps every saved photo, including more than three, and cloud shrink drops only the ones that do not fit", () => {
    assert.equal(MAX_HIKE_PHOTOS, 3);
    assert.equal(hikePhotoAddBlock(2), "");
    assert.match(hikePhotoAddBlock(3), /already has 3 photos/);
    assert.match(hikePhotoAddBlock(5), /still view them/);

    const legacy = normalizeState({
        hikes: [{ id: "hike_legacy", photo: "only", createdAt: 1 }],
    });
    assert.deepEqual(hikePhotoList(legacy.hikes[0]), ["only"]);
    assert.equal(Object.hasOwn(legacy.hikes[0], "photos"), false);

    const stored = normalizeState({
        hikes: [{ id: "hike_photos", photo: "one", photos: ["two", "three", "four"], createdAt: 1 }],
    });
    assert.deepEqual(hikePhotoList(stored.hikes[0]), ["one", "two", "three", "four"]);
    assert.equal(stored.hikes[0].photo, "one");
    assert.deepEqual(stored.hikes[0].photos, ["two", "three", "four"]);
    const encoded = encodeFirestoreValue(stored);
    assert.deepEqual(encoded.hikes[0].photos, ["two", "three", "four"]);

    const kept = shrinkHikeForCloud({
        id: "hike_ok",
        photo: "a".repeat(1000),
        photos: ["b".repeat(1000), "c".repeat(1000)],
        points: [[22, 114]],
        createdAt: 1,
    });
    assert.equal(kept.photoOmitted, false);
    assert.deepEqual(hikePhotoList(kept), ["a".repeat(1000), "b".repeat(1000), "c".repeat(1000)]);

    const shrunk = shrinkHikeForCloud({
        id: "hike_fit",
        photo: "a".repeat(500),
        photos: ["b".repeat(500), "c".repeat(500)],
        points: [[22, 114]],
        createdAt: 1,
    }, 1200);
    assert.equal(shrunk.photoOmitted, true);
    assert.ok(hikePhotoList(shrunk).length < 3);
    assert.ok(hikePhotoList(shrunk).length >= 1);
    assert.equal(shrunk.photo.startsWith("a"), true);
    assert.equal(JSON.stringify(shrunk).length <= 1200, true);
    assert.equal(shrunk.points.length, 1);

    const previous = stampState({}, {
        hikes: [{ id: "hike_1", name: "Ridge", photo: "a", createdAt: 1 }],
    }, 100);
    const added = stampState(previous, {
        hikes: [{ id: "hike_1", name: "Ridge", photo: "a", photos: ["b", "c"], createdAt: 1 }],
    }, 200);
    assert.equal(added.hikes[0].updatedAt, 200);
    assert.deepEqual(hikePhotoList(added.hikes[0]), ["a", "b", "c"]);
    const same = stampState(added, {
        hikes: [{ id: "hike_1", name: "Ridge", photo: "a", photos: ["b", "c"], createdAt: 1 }],
    }, 300);
    assert.equal(same.hikes[0].updatedAt, 200);

    const restored = mergeByRecency(
        { hikes: [{ id: "p", name: "Cloud", updatedAt: 50, photo: null, photoOmitted: true, createdAt: 1 }] },
        { hikes: [{ id: "p", name: "Cloud", updatedAt: 40, photo: "a", photos: ["b", "c"], createdAt: 1 }] }
    );
    assert.deepEqual(hikePhotoList(restored.hikes[0]), ["a", "b", "c"]);
    assert.equal(restored.hikes[0].photoOmitted, false);

    const deleted = mergeByRecency(
        { hikes: [{ id: "p", name: "Cloud", updatedAt: 50, photo: null, createdAt: 1 }] },
        { hikes: [{ id: "p", name: "Cloud", updatedAt: 40, photo: "a", photos: ["b"], createdAt: 1 }] }
    );
    assert.deepEqual(hikePhotoList(deleted.hikes[0]), []);
});

test("guest mode persists locally and explains that Google is not configured", async () => {
    const { sync, storage } = harness({ config: { enabled: false } });
    await sync.start();
    const saved = await sync.saveEdit(
        { completedChallenges: {}, completionDates: {}, hikes: [] },
        {
            completedChallenges: { 1: true },
            completionDates: { 1: "1/1/2026" },
            hikes: [{ id: "hike_1", name: "Guest ridge", createdAt: 5, points: [[22, 114]] }],
        }
    );
    assert.equal(saved.mode, "guest");
    assert.equal(saved.status.level, "unconfigured");
    assert.match(saved.status.message, /not configured/i);
    const stored = JSON.parse(storage.getItem("hk100_guest_v1"));
    assert.equal(stored.hikes[0].name, "Guest ridge");
    assert.equal(stored.completedChallenges["1"], true);
    const signIn = await sync.signInWithGoogle();
    assert.equal(signIn.ok, false);
    assert.match(signIn.message, /winghoic\.github\.io/);
    assert.equal(storage.dump()["hk100_user_v1_ada"], undefined);
});

test("first Google sign-in migrates guest data, stores a backup, and sign-out returns to an empty guest", async () => {
    const { sync, storage, users } = harness({
        stored: {
            hk100_guest_v1: JSON.stringify({
                completedChallenges: { 1: true },
                completionDates: { 1: "1/1/2026" },
                hikes: [{ id: "hike_guest", name: "From this phone", createdAt: 40, updatedAt: 40 }],
            }),
        },
    });
    await sync.start();
    await sync.whenIdle();
    const signIn = await sync.signInWithGoogle();
    assert.equal(signIn.ok, true);
    await sync.whenIdle();

    const account = users.get("ada");
    assert.equal(account.backups.length, 1);
    assert.equal(account.backups[0].reason, "migrated");
    assert.equal(account.backups[0].guest.hikes[0].name, "From this phone");
    assert.equal(account.state.hikes[0].name, "From this phone");
    assert.equal(account.profile.email, "ada@example.com");
    assert.equal(account.profile.provider, "google.com");
    const guestAfter = JSON.parse(storage.getItem("hk100_guest_v1"));
    assert.equal(guestAfter.hikes.length, 0);
    assert.equal(sync.snapshot().status.level, "migrated");

    await sync.signOut();
    await sync.whenIdle();
    assert.equal(sync.snapshot().user, null);
    assert.equal(sync.snapshot().state.hikes.length, 0);
    assert.match(sync.snapshot().status.message, /this device/i);

    await sync.signInWithGoogle();
    await sync.whenIdle();
    assert.equal(users.get("ada").backups.length, 1);
    assert.equal(sync.snapshot().state.hikes[0].name, "From this phone");
});

test("sign-in merges guest hikes with hikes already stored on that Google account", async () => {
    const cloud = normalizeState({
        completedChallenges: { 8: true },
        completionDates: { 8: "8/8/2026" },
        hikes: [{ id: "cloud-hike", name: "Already synced", createdAt: 10, updatedAt: 10 }],
    });
    const { sync, storage, users } = harness({
        stored: {
            hk100_guest_v1: JSON.stringify({
                hikes: [{ id: "guest-hike", name: "Not uploaded yet", createdAt: 12, updatedAt: 12 }],
            }),
        },
        cloud,
    });
    await sync.start();
    await sync.whenIdle();
    await sync.signInWithGoogle();
    await sync.whenIdle();
    const names = sync.snapshot().state.hikes.map((hike) => hike.name).sort();
    assert.deepEqual(names, ["Already synced", "Not uploaded yet"]);
    assert.equal(sync.snapshot().state.completedChallenges["8"], true);
    assert.equal(users.get("ada").backups[0].reason, "merged");
    assert.equal(JSON.parse(storage.getItem("hk100_guest_v1")).hikes.length, 0);

    await sync.signOut();
    await sync.whenIdle();
    const second = harness({
        stored: storage.dump(),
        user: { uid: "grace", displayName: "Grace", email: "grace@example.com", providerId: "google.com" },
    });
    await second.sync.start();
    await second.sync.whenIdle();
    await second.sync.signInWithGoogle();
    await second.sync.whenIdle();
    assert.equal(second.sync.snapshot().user.uid, "grace");
    assert.equal(second.sync.snapshot().state.hikes.length, 0);
    assert.equal(second.users.get("ada"), undefined);
});

test("failed cloud migration keeps the guest copy", async () => {
    const { sync, storage, backend } = harness({
        stored: {
            hk100_guest_v1: JSON.stringify({
                hikes: [{ id: "hike_keep", name: "Keep me", createdAt: 3, updatedAt: 3 }],
            }),
        },
    });
    backend.writeBackup = async () => {
        const error = new Error("Missing or insufficient permissions.");
        error.code = "permission-denied";
        throw error;
    };
    await sync.start();
    await sync.whenIdle();
    await sync.signInWithGoogle();
    await sync.whenIdle();
    const guest = JSON.parse(storage.getItem("hk100_guest_v1"));
    assert.equal(guest.hikes[0].name, "Keep me");
    assert.match(sync.snapshot().status.message, /denied/i);
});

test("offline reads use the account cache and a blocked popup falls back to redirect", async () => {
    const { sync, backend } = harness({
        stored: {
            hk100_user_v1_ada: JSON.stringify({
                hikes: [{ id: "cached", name: "Cached ridge", createdAt: 9, updatedAt: 9 }],
            }),
        },
    });
    backend.readCloud = async () => {
        const error = new Error("offline");
        error.code = "unavailable";
        throw error;
    };
    await sync.start();
    await sync.whenIdle();
    await sync.signInWithGoogle();
    await sync.whenIdle();
    assert.equal(sync.snapshot().state.hikes[0].name, "Cached ridge");
    assert.equal(sync.snapshot().status.level, "offline");

    await sync.signOut();
    await sync.whenIdle();
    backend.signInWithGoogle = async () => {
        const error = new Error("blocked");
        error.code = "auth/popup-blocked";
        throw error;
    };
    const blocked = await sync.signInWithGoogle();
    assert.equal(blocked.redirecting, true);
    assert.equal(backend.redirects, 1);

    backend.signInWithGoogle = async () => {
        const error = new Error("closed");
        error.code = "auth/popup-closed-by-user";
        throw error;
    };
    const closed = await sync.signInWithGoogle();
    assert.equal(closed.silent, true);

    backend.signInWithGoogle = async () => {
        const error = new Error("domain");
        error.code = "auth/unauthorized-domain";
        throw error;
    };
    const domain = await sync.signInWithGoogle();
    assert.equal(domain.ok, false);
    assert.equal(backend.redirects, 1);
    assert.match(domain.message, /winghoic\.github\.io/);
    assert.match(explainAuthError({ code: "auth/unauthorized-domain" }), /winghoic\.github\.io/);
});

test("deleting a synced hike removes that cloud document only", async () => {
    const { sync, users } = harness({});
    await sync.start();
    await sync.whenIdle();
    await sync.signInWithGoogle();
    await sync.whenIdle();
    await sync.saveEdit(
        { completedChallenges: {}, completionDates: {}, hikes: [] },
        { completedChallenges: {}, completionDates: {}, hikes: [{ id: "hike_keep", name: "Keep", createdAt: 2 }, { id: "hike_drop", name: "Drop", createdAt: 3 }] }
    );
    await sync.saveEdit(
        { completedChallenges: {}, completionDates: {}, hikes: [{ id: "hike_keep", name: "Keep", createdAt: 2 }, { id: "hike_drop", name: "Drop", createdAt: 3 }] },
        { completedChallenges: {}, completionDates: {}, hikes: [{ id: "hike_keep", name: "Keep", createdAt: 2 }] }
    );
    const writes = users.get("ada").writes;
    const last = cloudDocumentPlan("ada", writes.at(-1).previousHikeIds, { hikes: [{ id: "hike_keep", name: "Keep", createdAt: 2 }] });
    assert.deepEqual(last.deleteHikePaths, [["users", "ada", "hikes", "hike_drop"]]);
});

test("committed web config is the hk100done-tracker Firebase app", () => {
    assert.equal(isFirebaseConfigReady(firebaseConfig), true);
    assert.deepEqual(firebaseConfig, {
        enabled: true,
        apiKey: "AIzaSyC3xOaYx6iAZF3QwfUwNwShiurkViNWXRw",
        authDomain: "hk100done-tracker.firebaseapp.com",
        projectId: "hk100done-tracker",
        storageBucket: "hk100done-tracker.firebasestorage.app",
        messagingSenderId: "978956027053",
        appId: "1:978956027053:web:e025b6e27904dc9b2b3224",
    });
});

test("repo contract: rules bind Google users and Pages setup matches this project", () => {
    const page = readFileSync(new URL("../index.html", import.meta.url), "utf8");
    const rules = readFileSync(new URL("../firestore.rules", import.meta.url), "utf8");
    const docs = readFileSync(new URL("../docs/CLOUD_SIGNIN.md", import.meta.url), "utf8");
    const boot = readFileSync(new URL("../js/boot.js", import.meta.url), "utf8");

    assert.doesNotMatch(page, /__firebase_config|signInAnonymously|onclick="loginWithGoogle\(\)"/);
    assert.match(page, /src="\.\/js\/boot\.js"/);
    assert.match(page, /hk100_guest_v1/);
    assert.match(boot, /window\.loginWithGoogle/);
    assert.match(rules, /sign_in_provider == 'google.com'/);
    assert.match(rules, /request\.auth\.uid == userId/);
    assert.doesNotMatch(rules, /allow read, write: if true/);
    assert.match(docs, /winghoic\.github\.io/);
    assert.match(docs, /https:\/\/winghoic\.github\.io\/hk100done_tracker\//);
    assert.match(docs, /https:\/\/hk100done-tracker\.firebaseapp\.com\/__\/auth\/handler/);
    assert.match(docs, /https:\/\/hk100done-tracker\.web\.app\/__\/auth\/handler/);
    assert.match(docs, /Authorized domains/);
    assert.match(docs, /firebase deploy --only firestore:rules/);
    assert.doesNotMatch(docs, /YOUR_|paste the web app config|credentials are still missing|enabled: false/i);
    const plan = planAccountLoad({
        guest: { hikes: [] },
        cache: { hikes: [] },
        cloud: { hikes: [] },
        now: 1,
        uid: "ada",
    });
    assert.equal(plan.upload, false);
    assert.equal(plan.backup, null);
});

test("a signed-in cache hike missing from the cloud is not restored unless it is still pending upload", () => {
    const cloud = {
        completedChallenges: { 1: true, 2: true, 7: true },
        completionDates: { 1: "1/1/2026", 2: "2/2/2026", 7: "7/7/2026" },
        hikes: [
            { id: "hike_week1", name: "Week 1", weekId: 1, createdAt: 10, updatedAt: 10 },
            { id: "hike_week2", name: "Week 2", weekId: 2, createdAt: 20, updatedAt: 20 },
            { id: "hike_week7", name: "Week 7", weekId: 7, createdAt: 30, updatedAt: 30 },
        ],
        cloudRead: { progress: true, hikes: true, peakPhotos: true },
    };
    const staleCache = {
        ...cloud,
        hikes: [
            ...cloud.hikes,
            {
                id: "hike_1796705815109_53nq8l",
                name: "suuntoapp-Running-2026-11-22T03-43-40Z",
                date: "22/11/2026",
                createdAt: 1796705815109,
                updatedAt: 1796705815109,
            },
        ],
    };
    const stalePlan = planAccountLoad({
        guest: { hikes: [] },
        cache: staleCache,
        cloud,
        now: 40,
        uid: "ada",
    });
    assert.deepEqual(stalePlan.state.hikes.map((hike) => hike.id).sort(), ["hike_week1", "hike_week2", "hike_week7"]);
    assert.equal(stalePlan.state.hikes.some((hike) => hike.id === "hike_1796705815109_53nq8l"), false);
    assert.equal(stalePlan.upload, false);

    const pending = stampState(cloud, {
        ...cloud,
        hikes: [
            ...cloud.hikes,
            { id: "hike_local", name: "Just saved", createdAt: 50, updatedAt: 50 },
        ],
    }, 50);
    assert.equal(pending.hikes.find((hike) => hike.id === "hike_local").pendingUpload, true);
    const pendingPlan = planAccountLoad({
        guest: { hikes: [] },
        cache: pending,
        cloud,
        now: 60,
        uid: "ada",
    });
    assert.equal(pendingPlan.state.hikes.some((hike) => hike.id === "hike_local"), true);
    assert.equal(pendingPlan.upload, true);
    assert.equal(shrinkHikeForCloud(pendingPlan.state.hikes.find((hike) => hike.id === "hike_local")).pendingUpload, undefined);
});

test("sign-in shows cloud hikes after a denied peakPhotos read and does not revive a stale cache-only hike", async () => {
    const cloudHikes = [
        { id: "hike_week1", name: "Week 1", weekId: 1, createdAt: 10, updatedAt: 10 },
        { id: "hike_week2", name: "Week 2", weekId: 2, createdAt: 20, updatedAt: 20 },
        { id: "hike_week7", name: "Week 7", weekId: 7, createdAt: 30, updatedAt: 30 },
    ];
    const live = harness({
        stored: {
            hk100_user_v1_ada: JSON.stringify({
                completedChallenges: { 1: true, 2: true, 7: true },
                hikes: [
                    ...cloudHikes,
                    { id: "hike_1796705815109_53nq8l", name: "suuntoapp-Running-2026-11-22T03-43-40Z", createdAt: 40, updatedAt: 40 },
                ],
            }),
        },
        cloud: {
            completedChallenges: { 1: true, 2: true, 7: true },
            completionDates: { 1: "1/1/2026", 2: "2/2/2026", 7: "7/7/2026" },
            hikes: cloudHikes,
        },
    });
    live.backend.readCloud = async () => readCloudCollections({
        readProgress: async () => ({
            completedChallenges: { 1: true, 2: true, 7: true },
            completionDates: { 1: "1/1/2026", 2: "2/2/2026", 7: "7/7/2026" },
        }),
        readHikes: async () => cloudHikes,
        readPeakPhotos: async () => {
            const error = new Error("Missing or insufficient permissions.");
            error.code = "permission-denied";
            throw error;
        },
    });
    await live.sync.start();
    await live.sync.whenIdle();
    await live.sync.signInWithGoogle();
    await live.sync.whenIdle();
    assert.deepEqual(live.sync.snapshot().state.hikes.map((hike) => hike.id).sort(), ["hike_week1", "hike_week2", "hike_week7"]);
    assert.equal(live.sync.snapshot().state.completedChallenges["7"], true);
    assert.equal(live.users.get("ada").state.hikes.some((hike) => hike.id === "hike_1796705815109_53nq8l"), false);
});

test("guest hikes still merge on first sign-in, and cache peak photos stay when the cloud photo read failed", () => {
    const guestPlan = planAccountLoad({
        guest: {
            hikes: [{ id: "guest-hike", name: "From this phone", createdAt: 12, updatedAt: 12 }],
        },
        cache: { hikes: [] },
        cloud: {
            hikes: [{ id: "cloud-hike", name: "Already synced", createdAt: 10, updatedAt: 10 }],
            cloudRead: { progress: true, hikes: true, peakPhotos: true },
        },
        now: 20,
        uid: "ada",
    });
    assert.deepEqual(guestPlan.state.hikes.map((hike) => hike.name).sort(), ["Already synced", "From this phone"]);
    assert.equal(guestPlan.reason, "merged");

    const photoPlan = planAccountLoad({
        guest: { hikes: [] },
        cache: {
            hikes: [{ id: "cloud-hike", name: "Already synced", createdAt: 10, updatedAt: 10 }],
            peakPhotos: { 2: { photo: "cached-peak", updatedAt: 15 } },
        },
        cloud: {
            hikes: [{ id: "cloud-hike", name: "Already synced", createdAt: 10, updatedAt: 10 }],
            peakPhotos: {},
            cloudRead: { progress: true, hikes: true, peakPhotos: false },
        },
        now: 20,
        uid: "ada",
    });
    assert.equal(photoPlan.state.peakPhotos["2"].photo, "cached-peak");
    assert.equal(photoPlan.state.hikes[0].id, "cloud-hike");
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

function harness({ config = READY, stored = {}, cloud = null, user = null } = {}) {
    const account = user || {
        uid: "ada",
        displayName: "Ada Lovelace",
        email: "ada@example.com",
        photoURL: "",
        providerId: "google.com",
    };
    const storage = memoryStorage(stored);
    const users = new Map();
    if (cloud) users.set(account.uid, { state: cloud, backups: [], writes: [] });
    const backend = {
        current: null,
        redirects: 0,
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
        async signInWithRedirect() {
            this.redirects += 1;
        },
        async signOut() {
            this.current = null;
            this.emit(null);
        },
        async readCloud(uid) {
            return users.get(uid)?.state || { completedChallenges: {}, completionDates: {}, hikes: [] };
        },
        async writeBackup(uid, backup) {
            const row = users.get(uid) || { state: { hikes: [] }, backups: [], writes: [] };
            row.backups.push(backup);
            users.set(uid, row);
        },
        async writeState(uid, state, extras) {
            const row = users.get(uid) || { state, backups: [], writes: [] };
            row.state = state;
            row.writes.push(extras);
            row.profile = extras.profile;
            users.set(uid, row);
        },
    };
    const sync = createTrackerSync({
        config,
        storage,
        createBackend: async () => backend,
        now: () => 1_700_000_000_000,
    });
    return { sync, storage, users, backend };
}
