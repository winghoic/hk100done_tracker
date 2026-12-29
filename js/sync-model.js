export const GUEST_STORAGE_KEY = "hk100_guest_v1";
export const USER_STORAGE_PREFIX = "hk100_user_v1_";
export const LEGACY_APP_ID = "default-app-id";
export const CLOUD_HIKE_CHAR_BUDGET = 800000;
export const CLOUD_PEAK_PHOTO_CHAR_BUDGET = 800000;
export const MAX_HIKE_PHOTOS = 3;
export const MIN_PEAK_ID = 1;
export const MAX_PEAK_ID = 100;

export function hikePhotoList(hike) {
    if (!hike || typeof hike !== "object") return [];
    const extras = Array.isArray(hike.photos) ? hike.photos.filter(isStoredPhoto) : [];
    if (isStoredPhoto(hike.photo)) return [hike.photo, ...extras];
    return extras;
}

export function hikePhotoAddBlock(count) {
    const total = Math.max(0, Math.floor(Number(count) || 0));
    if (total > MAX_HIKE_PHOTOS) {
        return `This hike has ${total} photos. You can still view them. Remove photos until ${MAX_HIKE_PHOTOS} or fewer are left before adding another.`;
    }
    if (total >= MAX_HIKE_PHOTOS) {
        return `This hike already has ${MAX_HIKE_PHOTOS} photos. Remove one to add another.`;
    }
    return "";
}

const MIN_SCHEDULE_WEEK = 1;
const MAX_SCHEDULE_WEEK = 31;

function canonicalWeekId(value) {
    if (typeof value === "boolean" || value == null || value === "") return null;
    if (typeof value === "object") return null;
    const id = Number(value);
    if (!Number.isInteger(id) || id < MIN_SCHEDULE_WEEK || id > MAX_SCHEDULE_WEEK) return null;
    return id;
}

// Reads every schedule week on a hike. weekIds is the list; a lone weekId
// still counts so hikes saved before multi-week links keep their week.
export function hikeWeekIds(hike) {
    if (!hike || typeof hike !== "object") return [];
    const ids = [];
    const push = (value) => {
        const id = canonicalWeekId(value);
        if (id == null || ids.includes(id)) return;
        ids.push(id);
    };
    if (Array.isArray(hike.weekIds)) {
        for (const value of hike.weekIds) push(value);
    }
    push(hike.weekId);
    ids.sort((left, right) => left - right);
    return ids;
}

const REQUIRED_CONFIG_KEYS = ["apiKey", "authDomain", "projectId", "appId"];

export function emptyState() {
    return {
        completedChallenges: {},
        completionDates: {},
        challengeMeta: {},
        hikes: [],
        peakPhotos: {},
    };
}

export function isFirebaseConfigReady(config) {
    if (!config || config.enabled !== true) return false;
    return REQUIRED_CONFIG_KEYS.every((key) => isFilledConfigValue(config[key]));
}

export function toFirebaseAppConfig(config) {
    const source = config && typeof config === "object" ? config : {};
    const appConfig = {};
    for (const [key, value] of Object.entries(source)) {
        if (key === "enabled") continue;
        if (value == null) continue;
        const text = String(value).trim();
        if (!text) continue;
        appConfig[key] = text;
    }
    return appConfig;
}

export function userStorageKey(uid) {
    return USER_STORAGE_PREFIX + String(uid || "").trim();
}

export function createHikeId(now = Date.now(), rand = Math.random()) {
    const stamp = Number.isFinite(Number(now)) ? Number(now) : Date.now();
    const token = Math.floor(Math.abs(Number(rand)) * 1e9).toString(36);
    return `hike_${stamp}_${token || "0"}`;
}

export function normalizeState(input) {
    const source = input && typeof input === "object" ? input : {};
    const completedFromMeta = {};
    const datesFromMeta = {};
    const challengeMeta = normalizeMeta(source.challengeMeta);

    for (const [id, entry] of Object.entries(challengeMeta)) {
        if (entry.done) {
            completedFromMeta[id] = true;
            if (entry.date) datesFromMeta[id] = entry.date;
        }
    }

    const completedChallenges = Object.keys(challengeMeta).length
        ? completedFromMeta
        : normalizeCompleted(source.completedChallenges);
    const completionDates = Object.keys(challengeMeta).length
        ? datesFromMeta
        : normalizeDates(source.completionDates);

    if (!Object.keys(challengeMeta).length) {
        for (const [id, done] of Object.entries(completedChallenges)) {
            challengeMeta[id] = {
                done: done === true,
                date: completionDates[id] || "",
                updatedAt: 0,
            };
        }
    }

    const seen = new Set();
    const hikes = [];
    const list = Array.isArray(source.hikes) ? source.hikes : [];
    for (const hike of list) {
        const normalized = normalizeHike(hike);
        if (!normalized || seen.has(normalized.id)) continue;
        seen.add(normalized.id);
        hikes.push(normalized);
    }
    hikes.sort(compareHikesDesc);

    return {
        completedChallenges,
        completionDates,
        challengeMeta,
        hikes,
        peakPhotos: normalizePeakPhotos(source.peakPhotos),
    };
}

export function isMeaningfulState(state) {
    const normalized = normalizeState(state);
    return Object.keys(normalized.completedChallenges).length > 0
        || normalized.hikes.length > 0
        || hasTombstone(normalized)
        || hasPeakPhotoRecord(normalized);
}

export function statesEqual(left, right) {
    return JSON.stringify(normalizeState(left)) === JSON.stringify(normalizeState(right));
}

export function visibleFingerprint(state) {
    const normalized = normalizeState(state);
    return JSON.stringify({
        completedChallenges: normalized.completedChallenges,
        completionDates: normalized.completionDates,
        hikes: normalized.hikes.map(visibleHike),
        peakPhotos: visiblePeakPhotos(normalized.peakPhotos),
    });
}

export function readGuestState(storage) {
    const primary = readKey(storage, GUEST_STORAGE_KEY);
    if (primary.present) return primary.state;

    const progress = readKey(storage, `hk100_progress_${LEGACY_APP_ID}`);
    const history = readKey(storage, `hk100_history_${LEGACY_APP_ID}`);
    if (!progress.present && !history.present) return emptyState();

    const progressBody = progress.value && typeof progress.value === "object" ? progress.value : {};
    return normalizeState({
        completedChallenges: progressBody.completedChallenges,
        completionDates: progressBody.completionDates,
        hikes: Array.isArray(history.value) ? history.value : [],
    });
}

export function readUserCache(storage, uid) {
    return readKey(storage, userStorageKey(uid)).state;
}

export function writeStoredState(storage, key, state) {
    try {
        storage.setItem(key, JSON.stringify(normalizeState(state)));
    } catch (error) {
        const quota = error && (error.name === "QuotaExceededError" || error.code === 22 || error.code === 1014);
        if (quota) {
            const wrapped = new Error("This device is out of storage, so the photo could not be saved. Existing hikes and photos were left unchanged.");
            wrapped.code = "quota-exceeded";
            throw wrapped;
        }
        throw error;
    }
}

export function emptyPhotoBundle() {
    return { hikes: {}, peaks: {} };
}

export function normalizePhotoBundle(input) {
    const source = input && typeof input === "object" ? input : {};
    const hikes = {};
    const peaks = {};
    const hikeSource = source.hikes && typeof source.hikes === "object" && !Array.isArray(source.hikes)
        ? source.hikes
        : {};
    for (const [id, list] of Object.entries(hikeSource)) {
        const hikeId = safeId(id);
        if (!hikeId) continue;
        const photos = (Array.isArray(list) ? list : [list]).filter(isStoredPhoto);
        if (photos.length) hikes[hikeId] = photos;
    }
    const peakSource = source.peaks && typeof source.peaks === "object" && !Array.isArray(source.peaks)
        ? source.peaks
        : {};
    for (const [id, photo] of Object.entries(peakSource)) {
        const peakId = canonicalPeakId(id);
        if (!peakId || !isStoredPhoto(photo)) continue;
        peaks[peakId] = photo;
    }
    return { hikes, peaks };
}

export function collectStatePhotos(state) {
    const normalized = normalizeState(state);
    const hikes = {};
    for (const hike of normalized.hikes) {
        const photos = hikePhotoList(hike);
        if (photos.length) hikes[hike.id] = photos;
    }
    const peaks = {};
    for (const [id, entry] of Object.entries(normalized.peakPhotos || {})) {
        if (entry?.photo) peaks[id] = entry.photo;
    }
    return { hikes, peaks };
}

export function photoBundleHasBytes(bundle) {
    const photos = normalizePhotoBundle(bundle);
    return Object.keys(photos.hikes).length > 0 || Object.keys(photos.peaks).length > 0;
}

export function stateHasPhotoBytes(state) {
    return photoBundleHasBytes(collectStatePhotos(state));
}

export function photosEqual(left, right) {
    return JSON.stringify(normalizePhotoBundle(left)) === JSON.stringify(normalizePhotoBundle(right));
}

export function mergePhotoBundles(base, overlay) {
    const left = normalizePhotoBundle(base);
    const right = normalizePhotoBundle(overlay);
    return {
        hikes: { ...left.hikes, ...right.hikes },
        peaks: { ...left.peaks, ...right.peaks },
    };
}

export function stripStatePhotos(state) {
    const normalized = normalizeState(state);
    return normalizeState({
        ...normalized,
        hikes: normalized.hikes.map((hike) => {
            const next = { ...hike, photo: null };
            delete next.photos;
            return next;
        }),
        peakPhotos: Object.fromEntries(
            Object.entries(normalized.peakPhotos || {}).map(([id, entry]) => [id, { ...entry, photo: null }])
        ),
    });
}

export function hydrateStatePhotos(state, photos) {
    const normalized = normalizeState(state);
    const bundle = normalizePhotoBundle(photos);
    const hikes = normalized.hikes.map((hike) => {
        const existing = hikePhotoList(hike);
        const stored = bundle.hikes[hike.id] || [];
        const list = existing.length ? existing : stored;
        const fields = hikePhotoFields(list);
        return {
            ...hike,
            photo: fields.photo,
            photos: fields.photos,
            photoOmitted: hike.photoOmitted === true && list.length === 0,
        };
    });
    const peakPhotos = { ...normalized.peakPhotos };
    for (const [id, photo] of Object.entries(bundle.peaks)) {
        const current = peakPhotos[id];
        if (current?.photo) continue;
        peakPhotos[id] = {
            photo,
            updatedAt: current?.updatedAt || 0,
            photoOmitted: false,
        };
    }
    return normalizeState({ ...normalized, hikes, peakPhotos });
}

export function mergeByRecency(base, incoming) {
    const left = normalizeState(base);
    const right = normalizeState(incoming);
    const hikes = new Map(left.hikes.map((hike) => [hike.id, hike]));
    for (const hike of right.hikes) {
        const existing = hikes.get(hike.id);
        hikes.set(hike.id, existing ? newerHike(existing, hike) : hike);
    }
    const challengeMeta = mergeMeta(left.challengeMeta, right.challengeMeta);
    const peakPhotos = mergePeakPhotos(left.peakPhotos, right.peakPhotos);
    return stateFromParts(challengeMeta, [...hikes.values()], peakPhotos);
}

export function applyUiEdits(canonical, shown, ui) {
    const base = normalizeState(canonical);
    const before = readVisible(shown);
    const after = readVisible(ui);
    const hikes = new Map(base.hikes.map((hike) => [hike.id, hike]));
    const beforeById = new Map(before.hikes.map((hike) => [hike.id, hike]));
    const afterIds = new Set(after.hikes.map((hike) => hike.id));

    for (const hike of after.hikes) {
        const previous = beforeById.get(hike.id);
        if (!previous) {
            hikes.set(hike.id, hike);
            continue;
        }
        if (visibleHike(previous) !== visibleHike(hike)) {
            const current = hikes.get(hike.id) || previous;
            hikes.set(hike.id, hydrateHike({ ...current, ...hike, id: hike.id }, current));
        }
    }
    for (const id of beforeById.keys()) {
        if (!afterIds.has(id)) hikes.delete(id);
    }

    const completedChallenges = { ...base.completedChallenges };
    const completionDates = { ...base.completionDates };
    const weekIds = new Set([
        ...Object.keys(before.completedChallenges),
        ...Object.keys(after.completedChallenges),
    ]);
    for (const id of weekIds) {
        const beforeDone = before.completedChallenges[id] === true;
        const afterDone = after.completedChallenges[id] === true;
        const beforeDate = before.completionDates[id] || "";
        const afterDate = after.completionDates[id] || "";
        if (beforeDone === afterDone && beforeDate === afterDate) continue;
        if (afterDone) {
            completedChallenges[id] = true;
            if (afterDate) completionDates[id] = afterDate;
            else delete completionDates[id];
        } else {
            delete completedChallenges[id];
            delete completionDates[id];
        }
    }

    const peakPhotos = { ...base.peakPhotos };
    const peakIds = new Set([
        ...Object.keys(before.peakPhotos || {}),
        ...Object.keys(after.peakPhotos || {}),
    ]);
    for (const id of peakIds) {
        const beforePhoto = peakPhotoValue(before.peakPhotos?.[id]);
        const afterPhoto = peakPhotoValue(after.peakPhotos?.[id]);
        if (beforePhoto === afterPhoto) continue;
        peakPhotos[id] = {
            photo: afterPhoto,
            updatedAt: 0,
            photoOmitted: false,
        };
    }

    return {
        completedChallenges,
        completionDates,
        hikes: [...hikes.values()],
        peakPhotos,
    };
}

export function stampState(previous, next, now) {
    const prev = normalizeState(previous);
    const incoming = readVisible(next);
    const stamp = Number(now) || 0;
    const previousHikes = new Map(prev.hikes.map((hike) => [hike.id, hike]));
    const hikes = incoming.hikes.map((hike) => {
        const old = previousHikes.get(hike.id);
        const changed = !old || visibleHike(old) !== visibleHike(hike);
        return {
            ...hike,
            updatedAt: changed ? stamp : Number(old.updatedAt) || stamp,
            pendingUpload: changed ? true : old.pendingUpload === true,
        };
    });

    const meta = { ...prev.challengeMeta };
    const weekIds = new Set([
        ...Object.keys(prev.completedChallenges),
        ...Object.keys(incoming.completedChallenges),
        ...Object.keys(meta),
    ]);
    for (const id of weekIds) {
        const wasDone = prev.completedChallenges[id] === true;
        const isDone = incoming.completedChallenges[id] === true;
        const wasDate = prev.completionDates[id] || "";
        const isDate = incoming.completionDates[id] || "";
        if (wasDone !== isDone || wasDate !== isDate) {
            meta[id] = { done: isDone, date: isDone ? isDate : "", updatedAt: stamp };
        } else if (!meta[id]) {
            meta[id] = { done: isDone, date: isDone ? isDate : "", updatedAt: 0 };
        }
    }

    const peakPhotos = { ...prev.peakPhotos };
    const peakIds = new Set([
        ...Object.keys(prev.peakPhotos || {}),
        ...Object.keys(incoming.peakPhotos || {}),
    ]);
    for (const id of peakIds) {
        const wasPhoto = peakPhotoValue(prev.peakPhotos?.[id]);
        const isPhoto = peakPhotoValue(incoming.peakPhotos?.[id]);
        if (wasPhoto !== isPhoto) {
            peakPhotos[id] = { photo: isPhoto, updatedAt: stamp, photoOmitted: false };
        } else if (!peakPhotos[id] && incoming.peakPhotos?.[id]) {
            peakPhotos[id] = normalizePeakPhoto(incoming.peakPhotos[id]);
        }
    }

    return stateFromParts(meta, hikes, peakPhotos);
}

export function planAccountLoad({ guest, cache, cloud, now, uid }) {
    const guestState = normalizeState(guest);
    const cacheState = normalizeState(cache);
    const cloudState = normalizeState(cloud);
    const hikesAuthoritative = cloudHikesAuthoritative(cloud);
    const cacheForMerge = hikesAuthoritative
        ? cacheHikesForCloudMerge(cacheState, cloudState)
        : cacheState;
    let state = mergeByRecency(cloudState, cacheForMerge);
    const guestMeaningful = isMeaningfulState(guestState);
    if (guestMeaningful) state = mergeByRecency(state, guestState);
    state = clearUploadedPendingFlags(state, cloudState, hikesAuthoritative);

    const cloudMeaningful = isMeaningfulState(cloudState);
    const upload = !statesEqual(state, cloudState);
    let reason = "synced";
    if (upload && guestMeaningful && !cloudMeaningful) reason = "migrated";
    else if (upload && guestMeaningful && cloudMeaningful) reason = "merged";
    else if (upload) reason = "uploaded";

    const backup = upload
        ? buildBackup({
            reason,
            createdAt: Number(now) || 0,
            uid,
            guest: guestState,
            cache: cacheState,
            cloud: cloudState,
        })
        : null;

    return {
        state,
        upload,
        backup,
        clearGuest: guestMeaningful,
        reason,
    };
}

export function buildBackup({ reason, createdAt, uid, guest, cache, cloud }) {
    return {
        reason,
        createdAt,
        uid: String(uid || ""),
        guest: shrinkStateForBackup(guest),
        cache: shrinkStateForBackup(cache),
        cloud: shrinkStateForBackup(cloud),
    };
}

export function shrinkState(state) {
    const normalized = normalizeState(state);
    return {
        ...normalized,
        hikes: normalized.hikes.map((hike) => shrinkHikeForCloud(hike)),
        peakPhotos: shrinkPeakPhotosForCloud(normalized.peakPhotos),
    };
}

export function shrinkPeakPhotoForCloud(entry, maxChars = CLOUD_PEAK_PHOTO_CHAR_BUDGET) {
    const next = normalizePeakPhoto(entry);
    if (!next) return { photo: null, updatedAt: 0, photoOmitted: false };
    if (next.photo && serializedLength(next) > maxChars) {
        return { photo: null, updatedAt: next.updatedAt, photoOmitted: true };
    }
    return next;
}

export function shrinkPeakPhotosForCloud(peakPhotos, maxChars = CLOUD_PEAK_PHOTO_CHAR_BUDGET) {
    const shrunk = {};
    for (const [id, entry] of Object.entries(normalizePeakPhotos(peakPhotos))) {
        shrunk[id] = shrinkPeakPhotoForCloud(entry, maxChars);
    }
    return shrunk;
}

export function shrinkHikeForCloud(hike, maxChars = CLOUD_HIKE_CHAR_BUDGET) {
    const next = { ...normalizeHike(hike) };
    if (!next) return hike;
    delete next.pendingUpload;
    const originalCount = hikePhotoList(next).length;
    let guard = originalCount;
    while (serializedLength(next) > maxChars && guard > 0 && hikePhotoList(next).length) {
        const remaining = hikePhotoList(next).slice(0, -1);
        writeHikePhotoFields(next, remaining);
        guard -= 1;
    }
    if (hikePhotoList(next).length < originalCount) next.photoOmitted = true;
    if (serializedLength(next) > maxChars && next.points.length) {
        next.pointCount = next.points.length;
        next.points = [];
        next.pointsOmitted = true;
    }
    return next;
}

export function cloudDocumentPlan(uid, previousHikeIds, state, previousPeakPhotoIds = []) {
    const safeUid = String(uid || "").trim();
    const normalized = shrinkState(state);
    const hikeIds = normalized.hikes.map((hike) => hike.id);
    const previous = new Set((previousHikeIds || []).map((id) => String(id)));
    const peakPhotoIds = Object.keys(normalized.peakPhotos || {});
    const previousPeaks = new Set((previousPeakPhotoIds || []).map((id) => String(id)));
    return {
        profilePath: ["users", safeUid],
        progressPath: ["users", safeUid, "tracker", "progress"],
        progress: {
            completedChallenges: normalized.completedChallenges,
            completionDates: normalized.completionDates,
            challengeMeta: normalized.challengeMeta,
            updatedAt: newestStamp(normalized),
        },
        hikes: normalized.hikes.map((hike) => ({
            path: ["users", safeUid, "hikes", hike.id],
            data: hike,
        })),
        deleteHikePaths: [...previous]
            .filter((id) => !hikeIds.includes(id))
            .map((id) => ["users", safeUid, "hikes", id]),
        peakPhotos: peakPhotoIds.map((peakId) => ({
            path: ["users", safeUid, "peakPhotos", peakId],
            data: { peakId, ...normalized.peakPhotos[peakId] },
        })),
        deletePeakPhotoPaths: [...previousPeaks]
            .filter((id) => !peakPhotoIds.includes(id))
            .map((id) => ["users", safeUid, "peakPhotos", id]),
        backupCollectionPath: ["users", safeUid, "backups"],
    };
}

export function explainAuthError(error) {
    const code = error?.code || "";
    switch (code) {
        case "auth/unauthorized-domain":
            return "This site is not an authorized domain for the Firebase project. Add the GitHub Pages host winghoic.github.io with no path, then try Google sign-in again.";
        case "auth/popup-blocked":
            return "The browser blocked the Google window. Allow popups for this site, or stay on the page while sign-in continues.";
        case "auth/operation-not-supported-in-this-environment":
            return "This browser cannot open Google sign-in. Open the tracker in Safari, Chrome, or Firefox instead of an in-app browser.";
        case "auth/network-request-failed":
            return "Google sign-in could not reach the network. Check the connection and try again. Hikes already on this device are unchanged.";
        case "auth/web-storage-unsupported":
            return "This browser is blocking site storage, so Google sign-in cannot keep you signed in.";
        case "auth/account-exists-with-different-credential":
            return "An account already exists for that email with a different sign-in method.";
        case "auth/popup-closed-by-user":
        case "auth/cancelled-popup-request":
            return "";
        default:
            return "Google sign-in did not finish. Hikes already on this device are unchanged.";
    }
}

export function isSilentAuthError(error) {
    const code = error?.code || "";
    return code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request";
}

export function shouldFallbackToRedirect(error) {
    const code = error?.code || "";
    return code === "auth/popup-blocked" || code === "auth/operation-not-supported-in-this-environment";
}

export function explainSyncError(error) {
    const code = error?.code || "";
    const message = String(error?.message || "");
    if (code === "permission-denied" || /insufficient permissions|permission-denied/i.test(message)) {
        return "Saved on this device. Cloud save was denied. Enable Google sign-in and deploy firestore.rules for this project.";
    }
    if (code === "unavailable" || code === "deadline-exceeded" || code === "failed-precondition") {
        return "Saved on this device. Will sync to your account when you are back online.";
    }
    return "Saved on this device. Cloud sync did not complete.";
}

export function isOfflineSyncError(error) {
    const code = error?.code || "";
    return code === "unavailable" || code === "deadline-exceeded";
}

export function guestStatus(configured) {
    if (!configured) {
        return {
            level: "unconfigured",
            message: "Saved on this device. Google sign-in is not configured for this deployment yet.",
        };
    }
    return {
        level: "guest",
        message: "Saved on this device. Sign in with Google to store hikes on your account.",
    };
}

export function statusForPlan(plan, synced) {
    if (!synced) {
        return {
            level: "offline",
            message: "Saved on this device. Will sync to your account when you are back online.",
        };
    }
    if (plan.reason === "migrated") {
        return {
            level: "migrated",
            message: "Moved this device's guest hikes to your Google account. A backup was stored with the account first.",
        };
    }
    if (plan.reason === "merged") {
        return {
            level: "merged",
            message: "Combined this device with hikes already on your Google account. A backup of both copies was stored first.",
        };
    }
    return {
        level: "synced",
        message: "Saved to your Google account.",
    };
}

function isFilledConfigValue(value) {
    const text = String(value || "").trim();
    if (!text) return false;
    if (/^(YOUR_|REPLACE_|xxx|todo\b)/i.test(text)) return false;
    if (text.includes("YOUR_")) return false;
    return true;
}

function readKey(storage, key) {
    try {
        const raw = storage.getItem(key);
        if (raw == null || raw === "") return { present: false, state: emptyState(), value: null };
        return { present: true, state: normalizeState(JSON.parse(raw)), value: JSON.parse(raw) };
    } catch {
        return { present: true, state: emptyState(), value: null };
    }
}

function normalizeCompleted(raw) {
    const completed = {};
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return completed;
    for (const [id, value] of Object.entries(raw)) {
        if (value === true || value === "true" || value === 1) completed[safeId(id)] = true;
    }
    return completed;
}

function normalizeDates(raw) {
    const dates = {};
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return dates;
    for (const [id, value] of Object.entries(raw)) {
        if (value == null || value === "") continue;
        dates[safeId(id)] = String(value);
    }
    return dates;
}

function normalizeMeta(raw) {
    const meta = {};
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return meta;
    for (const [id, value] of Object.entries(raw)) {
        if (!value || typeof value !== "object") continue;
        const safe = safeId(id);
        if (!safe) continue;
        meta[safe] = {
            done: value.done === true,
            date: value.date ? String(value.date) : "",
            updatedAt: finiteNumber(value.updatedAt),
        };
    }
    return meta;
}

function readVisible(input) {
    const source = input && typeof input === "object" ? input : {};
    const seen = new Set();
    const hikes = [];
    const list = Array.isArray(source.hikes) ? source.hikes : [];
    for (const hike of list) {
        const normalized = normalizeHike(hike);
        if (!normalized || seen.has(normalized.id)) continue;
        seen.add(normalized.id);
        hikes.push(normalized);
    }
    return {
        completedChallenges: normalizeCompleted(source.completedChallenges),
        completionDates: normalizeDates(source.completionDates),
        hikes,
        peakPhotos: normalizePeakPhotos(source.peakPhotos),
    };
}

function normalizeHike(hike) {
    if (!hike || typeof hike !== "object") return null;
    const id = safeId(hike.id);
    if (!id) return null;
    const weeks = hikeWeekIds(hike);
    const points = normalizePoints(hike.points);
    return {
        id,
        name: hike.name != null && String(hike.name).trim() ? String(hike.name) : "Hike Route",
        date: hike.date != null ? String(hike.date) : "",
        distance: hike.distance != null ? String(hike.distance) : "0.00",
        duration: finiteNumber(hike.duration),
        points,
        weather: hike.weather != null ? String(hike.weather) : "--",
        comment: hike.comment != null ? String(hike.comment) : "",
        ...hikePhotoFields(hikePhotoList(hike)),
        weekId: weeks[0] ?? null,
        weekIds: weeks,
        createdAt: finiteNumber(hike.createdAt) || idTimestamp(id),
        updatedAt: finiteNumber(hike.updatedAt),
        photoOmitted: hike.photoOmitted === true,
        pointsOmitted: hike.pointsOmitted === true,
        pointCount: finiteNumber(hike.pointCount) || points.length,
        pendingUpload: hike.pendingUpload === true,
    };
}

function normalizePoints(points) {
    if (!Array.isArray(points)) return [];
    const normalized = [];
    for (const point of points) {
        let lat;
        let lng;
        if (Array.isArray(point) && point.length >= 2) {
            lat = Number(point[0]);
            lng = Number(point[1]);
        } else if (point && typeof point === "object") {
            lat = Number(point.lat);
            lng = Number(point.lng);
        } else {
            continue;
        }
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
        normalized.push([lat, lng]);
    }
    return normalized;
}

export function encodeFirestoreValue(value) {
    if (Array.isArray(value)) {
        if (value.some((point) => Array.isArray(point))) {
            return value.map((point) => (
                Array.isArray(point)
                    ? { lat: Number(point[0]), lng: Number(point[1]) }
                    : encodeFirestoreValue(point)
            ));
        }
        return value.map((entry) => encodeFirestoreValue(entry));
    }
    if (value && typeof value === "object") {
        const encoded = {};
        for (const [key, entry] of Object.entries(value)) {
            if (entry === undefined) continue;
            encoded[key] = encodeFirestoreValue(entry);
        }
        return encoded;
    }
    return value;
}

function safeId(value) {
    return String(value || "").trim().replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 120);
}

function idTimestamp(id) {
    const hikeMatch = /^hike_(\d+)_/.exec(id);
    if (hikeMatch) return Number(hikeMatch[1]);
    const localMatch = /^local_(\d+)/.exec(id);
    if (localMatch) return Number(localMatch[1]);
    if (/^\d+$/.test(id)) return Number(id);
    return 0;
}

function compareHikesDesc(left, right) {
    const byTime = (Number(right.createdAt) || 0) - (Number(left.createdAt) || 0);
    if (byTime) return byTime;
    return String(right.id).localeCompare(String(left.id));
}

function visibleHike(hike) {
    const photos = hikePhotoList(hike);
    return JSON.stringify({
        id: hike.id,
        name: hike.name,
        date: hike.date,
        distance: hike.distance,
        duration: hike.duration,
        points: hike.points,
        weather: hike.weather,
        comment: hike.comment,
        photo: photos[0] || null,
        photos: photos.slice(1),
        weekId: hike.weekId,
        weekIds: Array.isArray(hike.weekIds) ? hike.weekIds : [],
    });
}

function newerHike(base, incoming) {
    const baseStamp = Number(base.updatedAt) || 0;
    const incomingStamp = Number(incoming.updatedAt) || 0;
    const primary = incomingStamp > baseStamp ? incoming : base;
    const secondary = primary === base ? incoming : base;
    return hydrateHike(primary, secondary);
}

function hydrateHike(primary, fallback) {
    const primaryPhotos = hikePhotoList(primary);
    const fallbackPhotos = hikePhotoList(fallback);
    const photos = primary.photoOmitted && fallbackPhotos.length ? fallbackPhotos : primaryPhotos;
    const fields = hikePhotoFields(photos);
    const points = primary.points && primary.points.length
        ? primary.points
        : (primary.pointsOmitted && fallback.points && fallback.points.length ? fallback.points : primary.points || []);
    return normalizeHike({
        ...fallback,
        ...primary,
        id: primary.id,
        photo: fields.photo,
        photos: fields.photos || [],
        points,
        photoOmitted: primary.photoOmitted && photos.length === 0,
        pointsOmitted: primary.pointsOmitted && points.length === 0,
        pointCount: points.length || primary.pointCount || fallback.pointCount || 0,
    });
}

function mergeMeta(base, incoming) {
    const ids = new Set([...Object.keys(base || {}), ...Object.keys(incoming || {})]);
    const merged = {};
    for (const id of ids) {
        const left = base?.[id];
        const right = incoming?.[id];
        if (!left) merged[id] = right;
        else if (!right) merged[id] = left;
        else if ((left.updatedAt || 0) === (right.updatedAt || 0)) {
            merged[id] = {
                done: left.done || right.done,
                date: left.date || right.date || "",
                updatedAt: left.updatedAt || 0,
            };
        } else {
            merged[id] = (right.updatedAt || 0) > (left.updatedAt || 0) ? right : left;
        }
    }
    return merged;
}

function stateFromParts(challengeMeta, hikes, peakPhotos = {}) {
    return normalizeState({ challengeMeta, hikes, peakPhotos });
}

function hasTombstone(state) {
    return Object.values(state.challengeMeta || {}).some((entry) => entry && entry.done === false && entry.updatedAt);
}

function hasPeakPhotoRecord(state) {
    return Object.values(state.peakPhotos || {}).some((entry) => entry && (entry.photo || entry.updatedAt));
}

function canonicalPeakId(value) {
    if (typeof value === "boolean" || value == null || value === "") return null;
    if (typeof value === "object") return null;
    const id = Number(value);
    if (!Number.isInteger(id) || id < MIN_PEAK_ID || id > MAX_PEAK_ID) return null;
    return String(id);
}

function normalizePeakPhoto(entry) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        if (isStoredPhoto(entry)) return { photo: entry, updatedAt: 0, photoOmitted: false };
        return null;
    }
    const photo = isStoredPhoto(entry.photo) ? entry.photo : null;
    return {
        photo,
        updatedAt: finiteNumber(entry.updatedAt),
        photoOmitted: entry.photoOmitted === true && !photo,
    };
}

function normalizePeakPhotos(raw) {
    const photos = {};
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return photos;
    for (const [id, value] of Object.entries(raw)) {
        const peakId = canonicalPeakId(id);
        if (!peakId) continue;
        const entry = normalizePeakPhoto(value);
        if (!entry) continue;
        if (!entry.photo && !entry.updatedAt && !entry.photoOmitted) continue;
        photos[peakId] = entry;
    }
    return photos;
}

function peakPhotoValue(entry) {
    const normalized = normalizePeakPhoto(entry);
    return normalized && normalized.photo ? normalized.photo : null;
}

function visiblePeakPhotos(peakPhotos) {
    const visible = {};
    for (const [id, entry] of Object.entries(peakPhotos || {})) {
        visible[id] = peakPhotoValue(entry);
    }
    return visible;
}

function mergePeakPhotos(base, incoming) {
    const ids = new Set([...Object.keys(base || {}), ...Object.keys(incoming || {})]);
    const merged = {};
    for (const id of ids) {
        const left = base?.[id];
        const right = incoming?.[id];
        if (!left) merged[id] = right;
        else if (!right) merged[id] = left;
        else if ((left.updatedAt || 0) === (right.updatedAt || 0)) {
            merged[id] = hydratePeakPhoto(left.photo || !right.photo ? left : right, left.photo ? right : left);
        } else {
            const primary = (right.updatedAt || 0) > (left.updatedAt || 0) ? right : left;
            const secondary = primary === left ? right : left;
            merged[id] = hydratePeakPhoto(primary, secondary);
        }
    }
    return merged;
}

function hydratePeakPhoto(primary, fallback) {
    const photo = primary.photo || (primary.photoOmitted && fallback?.photo ? fallback.photo : null);
    return {
        photo,
        updatedAt: primary.updatedAt || 0,
        photoOmitted: primary.photoOmitted === true && !photo,
    };
}

function shrinkStateForBackup(state) {
    const shrunk = shrinkState(state);
    const peakPhotos = {};
    for (const [id, entry] of Object.entries(shrunk.peakPhotos || {})) {
        peakPhotos[id] = {
            photo: null,
            updatedAt: entry.updatedAt || 0,
            photoOmitted: Boolean(entry.photo) || entry.photoOmitted === true,
        };
    }
    return { ...shrunk, peakPhotos };
}

function isStoredPhoto(value) {
    return typeof value === "string" && value.length > 0;
}

function hikePhotoFields(list) {
    const photos = (Array.isArray(list) ? list : []).filter(isStoredPhoto);
    const fields = { photo: photos[0] || null };
    if (photos.length > 1) fields.photos = photos.slice(1);
    return fields;
}

function writeHikePhotoFields(target, list) {
    const fields = hikePhotoFields(list);
    target.photo = fields.photo;
    if (fields.photos) target.photos = fields.photos;
    else delete target.photos;
}

function serializedLength(value) {
    return JSON.stringify(value).length;
}

function cloudHikesAuthoritative(cloud) {
    if (!cloud || typeof cloud !== "object") return true;
    if (!cloud.cloudRead || typeof cloud.cloudRead !== "object") return true;
    return cloud.cloudRead.hikes !== false;
}

function cacheHikesForCloudMerge(cacheState, cloudState) {
    const cloudIds = new Set(cloudState.hikes.map((hike) => hike.id));
    return {
        ...cacheState,
        hikes: cacheState.hikes.filter((hike) => cloudIds.has(hike.id) || hike.pendingUpload === true),
    };
}

function clearUploadedPendingFlags(state, cloudState, hikesAuthoritative) {
    if (!hikesAuthoritative) return state;
    const cloudIds = new Set(cloudState.hikes.map((hike) => hike.id));
    return normalizeState({
        ...state,
        hikes: state.hikes.map((hike) => (
            cloudIds.has(hike.id) ? { ...hike, pendingUpload: false } : hike
        )),
    });
}

function newestStamp(state) {
    let newest = 0;
    for (const entry of Object.values(state.challengeMeta || {})) {
        newest = Math.max(newest, Number(entry?.updatedAt) || 0);
    }
    for (const hike of state.hikes || []) {
        newest = Math.max(newest, Number(hike.updatedAt) || 0, Number(hike.createdAt) || 0);
    }
    for (const entry of Object.values(state.peakPhotos || {})) {
        newest = Math.max(newest, Number(entry?.updatedAt) || 0);
    }
    return newest;
}

function finiteNumber(value) {
    const number = Number(value);
    return Number.isFinite(number) ? number : 0;
}
