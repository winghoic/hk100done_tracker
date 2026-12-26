// Live current-position heading for the Map and Record markers.
// Still: phone facing from the compass / device orientation.
// Moving: walking direction from GPS course, then recent movement, then compass.
// A missing heading leaves the existing dot in place.

export const MOVING_SPEED_MPS = 0.7;
export const STILL_SPEED_MPS = 0.35;
export const COURSE_MIN_MOVE_M = 3;
export const COMPASS_MIN_DELTA_DEG = 1;

export function normalizeHeading(value) {
    if (value == null || value === "") return null;
    const heading = Number(value);
    if (!Number.isFinite(heading) || heading < 0) return null;
    return ((heading % 360) + 360) % 360;
}

export function headingDelta(from, to) {
    const start = normalizeHeading(from);
    const end = normalizeHeading(to);
    if (start == null || end == null) return null;
    const delta = Math.abs(end - start) % 360;
    return delta > 180 ? 360 - delta : delta;
}

export function orientationPermissionNeeded(orientationEvent) {
    return typeof orientationEvent?.requestPermission === "function";
}

// iOS counts touchend and click as user activation. Touch pointerdown does not.
export const ORIENTATION_PERMISSION_EVENTS = Object.freeze(["touchend", "click"]);

export function orientationPermissionMayAsk(state = {}) {
    return state.granted !== true && state.pending !== true;
}

export function beginOrientationPermissionAsk(state = {}) {
    if (!orientationPermissionMayAsk(state)) {
        return {
            ask: false,
            pending: state.pending === true,
            granted: state.granted === true,
        };
    }
    return { ask: true, pending: true, granted: false };
}

export function settleOrientationPermission(state = {}, outcome) {
    if (outcome === "granted") return { pending: false, granted: true };
    return { pending: false, granted: state.granted === true };
}

export function screenOrientationAngle(screenLike, windowOrientation) {
    const angle = Number(screenLike?.orientation?.angle);
    if (Number.isFinite(angle)) return angle;
    const legacy = Number(windowOrientation);
    return Number.isFinite(legacy) ? legacy : 0;
}

export function compassHeadingFromOrientation(event, screenAngle = 0) {
    if (!event || typeof event !== "object") return null;

    let heading = null;
    const webkit = event.webkitCompassHeading;
    if (webkit != null && webkit !== "" && Number.isFinite(Number(webkit)) && Number(webkit) >= 0) {
        const accuracy = event.webkitCompassAccuracy;
        if (accuracy != null && accuracy !== "" && Number.isFinite(Number(accuracy)) && Number(accuracy) < 0) return null;
        heading = Number(webkit);
    } else {
        if (event.alpha == null || event.alpha === "") return null;
        const alpha = Number(event.alpha);
        if (!Number.isFinite(alpha)) return null;
        heading = 360 - alpha;
    }

    const turn = Number(screenAngle);
    return normalizeHeading(heading + (Number.isFinite(turn) ? turn : 0));
}

export function nextMovingState(wasMoving, speedMps) {
    if (speedMps == null || speedMps === "") return wasMoving === true;
    const speed = Number(speedMps);
    if (!Number.isFinite(speed) || speed < 0) return wasMoving === true;
    if (wasMoving === true) return speed >= STILL_SPEED_MPS;
    return speed >= MOVING_SPEED_MPS;
}

export function chooseLocationHeading({
    moving,
    gpsHeading,
    courseHeading,
    compassHeading,
} = {}) {
    if (moving === true) {
        return normalizeHeading(gpsHeading)
            ?? normalizeHeading(courseHeading)
            ?? normalizeHeading(compassHeading);
    }
    return normalizeHeading(compassHeading);
}

export function motionFromFix(previous, fix) {
    const point = finiteLatLng(fix);
    const gpsHeading = normalizeHeading(fix && fix.heading);
    const reportedSpeed = finiteSpeed(fix && fix.speed);
    if (!point) {
        return { speedMps: reportedSpeed, gpsHeading, courseHeading: null };
    }

    const prior = finiteLatLng(previous);
    let courseHeading = null;
    let estimatedSpeed = reportedSpeed;
    if (prior) {
        const meters = distanceMeters(prior, point);
        if (meters >= COURSE_MIN_MOVE_M) courseHeading = bearingDegrees(prior, point);
        if (estimatedSpeed == null) {
            const seconds = elapsedSeconds(previous && previous.timestamp, fix && fix.timestamp);
            if (seconds != null && seconds > 0) estimatedSpeed = meters / seconds;
        }
    }

    return {
        speedMps: estimatedSpeed,
        gpsHeading,
        courseHeading: normalizeHeading(courseHeading),
    };
}

function finiteSpeed(value) {
    if (value == null || value === "") return null;
    const speed = Number(value);
    if (!Number.isFinite(speed) || speed < 0) return null;
    return speed;
}

function finiteLatLng(value) {
    if (!value || typeof value !== "object") return null;
    const latitude = Number(value.latitude);
    const longitude = Number(value.longitude);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
    if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;
    return { latitude, longitude };
}

function elapsedSeconds(previousTs, nextTs) {
    if (previousTs == null || nextTs == null || previousTs === "" || nextTs === "") return null;
    const start = Number(previousTs);
    const end = Number(nextTs);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
    return (end - start) / 1000;
}

function distanceMeters(from, to) {
    const earthM = 6371000;
    const dLat = (to.latitude - from.latitude) * Math.PI / 180;
    const dLon = (to.longitude - from.longitude) * Math.PI / 180;
    const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(from.latitude * Math.PI / 180) * Math.cos(to.latitude * Math.PI / 180) *
        Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return earthM * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function bearingDegrees(from, to) {
    const lat1 = from.latitude * Math.PI / 180;
    const lat2 = to.latitude * Math.PI / 180;
    const dLon = (to.longitude - from.longitude) * Math.PI / 180;
    const y = Math.sin(dLon) * Math.cos(lat2);
    const x = Math.cos(lat1) * Math.sin(lat2) -
        Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
    return normalizeHeading((Math.atan2(y, x) * 180 / Math.PI + 360) % 360);
}
