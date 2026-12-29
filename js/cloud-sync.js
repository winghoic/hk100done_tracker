import {
    GUEST_STORAGE_KEY,
    collectStatePhotos,
    emptyState,
    explainAuthError,
    explainSyncError,
    guestStatus,
    hydrateStatePhotos,
    isFirebaseConfigReady,
    isMeaningfulState,
    isOfflineSyncError,
    isSilentAuthError,
    mergePhotoBundles,
    photoBundleHasBytes,
    photosEqual,
    planAccountLoad,
    readGuestState,
    readUserCache,
    shouldFallbackToRedirect,
    shrinkState,
    stampState,
    stateHasPhotoBytes,
    statusForPlan,
    stripStatePhotos,
    userStorageKey,
    writeStoredState,
    applyUiEdits,
} from "./sync-model.js";

export const PHOTO_DB_NAME = "hk100_photos_v1";
export const PHOTO_STORE_NAME = "photos";

const UNCONFIGURED_SIGN_IN = "Google sign-in is not configured on this deployment yet, so this button cannot open Google. Hikes stay on this device. The site owner adds a Firebase web config and authorizes winghoic.github.io.";

export function createIndexedDbPhotoStore(indexedDB) {
    if (!indexedDB || typeof indexedDB.open !== "function") return null;
    let dbPromise = null;
    let unavailable = false;

    function open() {
        if (unavailable) return Promise.resolve(null);
        if (!dbPromise) {
            dbPromise = new Promise((resolve) => {
                let settled = false;
                const finish = (db) => {
                    if (settled) return;
                    settled = true;
                    resolve(db);
                };
                try {
                    const request = indexedDB.open(PHOTO_DB_NAME, 1);
                    request.onupgradeneeded = () => {
                        const db = request.result;
                        if (!db.objectStoreNames.contains(PHOTO_STORE_NAME)) {
                            db.createObjectStore(PHOTO_STORE_NAME);
                        }
                    };
                    request.onsuccess = () => finish(request.result);
                    request.onerror = () => {
                        unavailable = true;
                        finish(null);
                    };
                    request.onblocked = () => {
                        unavailable = true;
                        finish(null);
                    };
                } catch {
                    unavailable = true;
                    finish(null);
                }
            });
        }
        return dbPromise;
    }

    function withStore(mode, work) {
        return open().then((db) => {
            if (!db) return { ok: false, value: null };
            return new Promise((resolve, reject) => {
                try {
                    const tx = db.transaction(PHOTO_STORE_NAME, mode);
                    const store = tx.objectStore(PHOTO_STORE_NAME);
                    const request = work(store);
                    tx.oncomplete = () => resolve({
                        ok: true,
                        value: request ? request.result : undefined,
                    });
                    tx.onerror = () => reject(tx.error || request?.error || new Error("IndexedDB transaction failed"));
                    tx.onabort = () => reject(tx.error || new Error("IndexedDB transaction aborted"));
                } catch (error) {
                    reject(error);
                }
            });
        });
    }

    return {
        async available() {
            return Boolean(await open());
        },
        async read(storageKey) {
            const result = await withStore("readonly", (store) => store.get(String(storageKey)));
            if (!result.ok) return null;
            return result.value == null ? { hikes: {}, peaks: {} } : result.value;
        },
        async write(storageKey, photos) {
            const bundle = photos && typeof photos === "object" ? photos : { hikes: {}, peaks: {} };
            const result = await withStore("readwrite", (store) => store.put(bundle, String(storageKey)));
            if (!result.ok) throw new Error("IndexedDB is unavailable");
            const readBack = await this.read(storageKey);
            if (!photosEqual(readBack, bundle)) {
                throw new Error("IndexedDB photo write could not be verified");
            }
        },
        async clear(storageKey) {
            const result = await withStore("readwrite", (store) => store.delete(String(storageKey)));
            if (!result.ok) throw new Error("IndexedDB is unavailable");
        },
    };
}

export function createTrackerSync({
    config,
    storage,
    indexedDB,
    photoStore,
    createBackend,
    now = () => Date.now(),
} = {}) {
    const configured = isFirebaseConfigReady(config);
    const photos = photoStore || createIndexedDbPhotoStore(indexedDB);
    let backend = null;
    let mode = "guest";
    let uid = null;
    let user = null;
    let state = emptyState();
    let status = guestStatus(configured);
    let uploadedHikeIds = [];
    let uploadedPeakPhotoIds = [];
    let cloudReadOk = false;
    let listeners = new Set();
    let chain = Promise.resolve();
    let unsub = null;
    let signingIn = false;
    let redirectNotice = "";

    function snapshot() {
        return {
            state,
            mode,
            configured,
            user: user
                ? {
                    uid: user.uid,
                    displayName: user.displayName || "",
                    email: user.email || "",
                    photoURL: user.photoURL || "",
                }
                : null,
            status: { ...status },
        };
    }

    function emit() {
        const current = snapshot();
        for (const listener of listeners) listener(current);
    }

    function enqueue(work) {
        const run = chain.then(work, work);
        chain = run.then(() => {}, () => {});
        return run;
    }

    async function photoStoreReady() {
        if (!photos) return false;
        if (typeof photos.available === "function") {
            try {
                return await photos.available();
            } catch {
                return false;
            }
        }
        return true;
    }

    async function readPhotoBundle(key) {
        if (!(await photoStoreReady())) return null;
        try {
            return await photos.read(key);
        } catch {
            return null;
        }
    }

    async function writePhotoBundle(key, bundle) {
        if (photoBundleHasBytes(bundle)) await photos.write(key, bundle);
        else if (typeof photos.clear === "function") await photos.clear(key);
        else await photos.write(key, { hikes: {}, peaks: {} });
        const verified = await photos.read(key);
        if (photoBundleHasBytes(bundle) && !photosEqual(verified, bundle)) {
            throw new Error("IndexedDB photo write could not be verified");
        }
    }

    async function loadLocalState(key, localState) {
        const local = localState || emptyState();
        if (!(await photoStoreReady())) return local;
        const storedPhotos = await readPhotoBundle(key);
        const localPhotos = collectStatePhotos(local);
        if (stateHasPhotoBytes(local)) {
            const merged = mergePhotoBundles(storedPhotos, localPhotos);
            try {
                await writePhotoBundle(key, merged);
                writeStoredState(storage, key, stripStatePhotos(hydrateStatePhotos(local, merged)));
                return hydrateStatePhotos(local, merged);
            } catch {
                return hydrateStatePhotos(local, storedPhotos);
            }
        }
        return storedPhotos ? hydrateStatePhotos(local, storedPhotos) : local;
    }

    async function saveLocalState(key, next) {
        if (await photoStoreReady()) {
            const bundle = collectStatePhotos(next);
            try {
                await writePhotoBundle(key, bundle);
                writeStoredState(storage, key, stripStatePhotos(next));
                return;
            } catch {
                // Keep the previous localStorage behaviour if IndexedDB cannot store the photos.
            }
        }
        writeStoredState(storage, key, next);
    }

    async function loadGuest() {
        return loadLocalState(GUEST_STORAGE_KEY, readGuestState(storage));
    }

    async function loadUserCache() {
        if (!uid) return emptyState();
        return loadLocalState(userStorageKey(uid), readUserCache(storage, uid));
    }

    async function rememberGuest(next) {
        await saveLocalState(GUEST_STORAGE_KEY, next);
    }

    async function rememberUser(next) {
        if (!uid) return;
        await saveLocalState(userStorageKey(uid), next);
    }

    async function applyUser(firebaseUser) {
        if (!firebaseUser || !isGoogleAccount(firebaseUser)) {
            if (firebaseUser && backend?.signOut) {
                try { await backend.signOut(); } catch { /* stay signed out locally */ }
            }
            mode = "guest";
            uid = null;
            user = null;
            uploadedHikeIds = [];
            uploadedPeakPhotoIds = [];
            cloudReadOk = false;
            state = await loadGuest();
            await rememberGuest(state);
            status = redirectNotice
                ? { level: "error", message: redirectNotice }
                : guestStatus(configured);
            emit();
            return;
        }

        mode = "user";
        uid = firebaseUser.uid;
        user = {
            uid: firebaseUser.uid,
            displayName: firebaseUser.displayName || "",
            email: firebaseUser.email || "",
            photoURL: firebaseUser.photoURL || "",
        };
        const guest = await loadGuest();
        const cache = await loadUserCache();
        let cloud = emptyState();
        cloudReadOk = false;
        try {
            cloud = await backend.readCloud(uid);
            cloudReadOk = true;
            uploadedHikeIds = (cloud.hikes || []).map((hike) => hike.id);
            uploadedPeakPhotoIds = Object.keys(cloud.peakPhotos || {});
        } catch (error) {
            state = isMeaningfulState(cache) ? cache : guest;
            await rememberUser(state);
            status = {
                level: isOfflineSyncError(error) ? "offline" : "error",
                message: explainSyncError(error),
            };
            emit();
            return;
        }

        const plan = planAccountLoad({
            guest,
            cache,
            cloud,
            now: now(),
            uid,
        });
        state = plan.state;
        await rememberUser(state);
        let synced = true;
        try {
            if (plan.backup) await backend.writeBackup(uid, plan.backup);
            if (plan.upload) {
                await backend.writeState(uid, shrinkState(state), {
                    previousHikeIds: uploadedHikeIds,
                    previousPeakPhotoIds: uploadedPeakPhotoIds,
                    profile: profileFromUser(user, now()),
                });
                uploadedHikeIds = state.hikes.map((hike) => hike.id);
                uploadedPeakPhotoIds = Object.keys(state.peakPhotos || {});
            }
            if (plan.clearGuest) await rememberGuest(emptyState());
            status = statusForPlan(plan, true);
        } catch (error) {
            synced = false;
            status = {
                level: isOfflineSyncError(error) ? "offline" : "error",
                message: explainSyncError(error),
            };
        }
        if (!synced && plan.clearGuest) {
            status = {
                level: status.level,
                message: `${status.message} Guest hikes are still kept on this device until the upload succeeds.`,
            };
        }
        emit();
    }

    async function persistState() {
        if (mode !== "user" || !backend || !uid) {
            try {
                await rememberGuest(state);
            } catch (error) {
                status = {
                    level: "error",
                    message: error?.code === "quota-exceeded"
                        ? error.message
                        : "This device could not save the latest change.",
                };
                emit();
                throw error;
            }
            status = guestStatus(configured);
            emit();
            return;
        }
        try {
            await rememberUser(state);
        } catch (error) {
            status = {
                level: "error",
                message: error?.code === "quota-exceeded"
                    ? error.message
                    : "This device could not save the latest change.",
            };
            emit();
            throw error;
        }
        try {
            await backend.writeState(uid, shrinkState(state), {
                previousHikeIds: cloudReadOk ? uploadedHikeIds : [],
                previousPeakPhotoIds: cloudReadOk ? uploadedPeakPhotoIds : [],
                profile: profileFromUser(user, now()),
            });
            uploadedHikeIds = state.hikes.map((hike) => hike.id);
            uploadedPeakPhotoIds = Object.keys(state.peakPhotos || {});
            cloudReadOk = true;
            status = { level: "synced", message: "Saved to your Google account." };
        } catch (error) {
            status = {
                level: isOfflineSyncError(error) ? "offline" : "error",
                message: explainSyncError(error),
            };
        }
        emit();
    }

    return {
        subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        snapshot,
        async start() {
            if (!configured) {
                state = await loadGuest();
                await rememberGuest(state);
                status = guestStatus(false);
                emit();
                return snapshot();
            }
            try {
                backend = await createBackend();
            } catch {
                backend = null;
            }
            if (!backend) {
                state = await loadGuest();
                await rememberGuest(state);
                status = {
                    level: "error",
                    message: "Saved on this device. The cloud sign-in library did not load.",
                };
                emit();
                return snapshot();
            }
            try {
                const redirect = await backend.completeRedirect?.();
                if (redirect?.error) redirectNotice = explainAuthError(redirect.error);
            } catch (error) {
                redirectNotice = explainAuthError(error);
            }
            await new Promise((resolve) => {
                let settled = false;
                const finish = () => {
                    if (settled) return;
                    settled = true;
                    resolve();
                };
                unsub = backend.onAuthStateChanged((firebaseUser) => {
                    enqueue(() => applyUser(firebaseUser)).then(finish, finish);
                });
            });
            return snapshot();
        },
        async saveEdit(shown, ui) {
            return enqueue(async () => {
                const previous = state;
                const edited = applyUiEdits(state, shown, ui);
                state = stampState(state, edited, now());
                try {
                    await persistState();
                } catch (error) {
                    state = previous;
                    emit();
                    throw error;
                }
                return snapshot();
            });
        },
        async signInWithGoogle() {
            if (!configured) {
                status = guestStatus(false);
                emit();
                return { ok: false, message: UNCONFIGURED_SIGN_IN };
            }
            if (!backend) {
                return { ok: false, message: "Sign-in is still loading. Wait a moment and try again." };
            }
            if (mode === "user") return { ok: true };
            if (signingIn) return { ok: false, message: "Google sign-in is already open." };
            signingIn = true;
            status = { level: "signing-in", message: "Opening Google…" };
            emit();
            try {
                await backend.signInWithGoogle();
                return { ok: true };
            } catch (error) {
                if (isSilentAuthError(error)) {
                    status = guestStatus(true);
                    emit();
                    return { ok: false, silent: true };
                }
                if (shouldFallbackToRedirect(error) && backend.signInWithRedirect) {
                    try {
                        status = { level: "signing-in", message: "Continuing Google sign-in in this window…" };
                        emit();
                        await backend.signInWithRedirect();
                        return { ok: true, redirecting: true, message: status.message };
                    } catch (redirectError) {
                        const message = explainAuthError(redirectError);
                        status = { level: "error", message };
                        emit();
                        return { ok: false, message };
                    }
                }
                const message = explainAuthError(error);
                status = { level: "error", message };
                emit();
                return { ok: false, message };
            } finally {
                signingIn = false;
            }
        },
        async signOut() {
            if (!backend) return snapshot();
            await backend.signOut();
            return snapshot();
        },
        stop() {
            if (unsub) unsub();
            unsub = null;
        },
        whenIdle() {
            return chain;
        },
    };
}

function isGoogleAccount(user) {
    if (!user?.uid) return false;
    if (user.providerId === "google.com") return true;
    return Array.isArray(user.providerData) && user.providerData.some((entry) => entry?.providerId === "google.com");
}

function profileFromUser(account, updatedAt) {
    return {
        displayName: account.displayName || "",
        email: account.email || "",
        photoURL: account.photoURL || "",
        provider: "google.com",
        updatedAt,
    };
}
