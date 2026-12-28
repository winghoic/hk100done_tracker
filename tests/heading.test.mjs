import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
    COURSE_MIN_MOVE_M,
    MOVING_SPEED_MPS,
    ORIENTATION_PERMISSION_EVENTS,
    STILL_SPEED_MPS,
    beginOrientationPermissionAsk,
    chooseLocationHeading,
    compassHeadingFromOrientation,
    headingDelta,
    motionFromFix,
    nextMovingState,
    normalizeHeading,
    orientationPermissionMayAsk,
    orientationPermissionNeeded,
    screenOrientationAngle,
    settleOrientationPermission,
} from "../js/heading.js";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const boot = readFileSync(new URL("../js/boot.js", import.meta.url), "utf8");

test("heading values wrap to 0-360 and reject a missing GPS course", () => {
    assert.equal(normalizeHeading(0), 0);
    assert.equal(normalizeHeading(360), 0);
    assert.equal(normalizeHeading(370), 10);
    assert.equal(normalizeHeading(-1), null);
    assert.equal(normalizeHeading(null), null);
    assert.equal(normalizeHeading("nope"), null);
    assert.equal(headingDelta(350, 10), 20);
    assert.equal(headingDelta(10, 350), 20);
});

test("still uses the phone facing, and moving uses GPS course first", () => {
    assert.equal(chooseLocationHeading({
        moving: false,
        gpsHeading: 90,
        courseHeading: 80,
        compassHeading: 15,
    }), 15);
    assert.equal(chooseLocationHeading({
        moving: true,
        gpsHeading: 90,
        courseHeading: 80,
        compassHeading: 15,
    }), 90);
    assert.equal(chooseLocationHeading({
        moving: true,
        gpsHeading: null,
        courseHeading: 80,
        compassHeading: 15,
    }), 80);
    assert.equal(chooseLocationHeading({
        moving: true,
        gpsHeading: -1,
        courseHeading: null,
        compassHeading: 15,
    }), 15);
    assert.equal(chooseLocationHeading({
        moving: false,
        gpsHeading: 90,
        courseHeading: 80,
        compassHeading: null,
    }), null);
    assert.equal(chooseLocationHeading({
        moving: true,
        gpsHeading: null,
        courseHeading: null,
        compassHeading: null,
    }), null);
});

test("slow GPS stays still until walking speed, then stays moving until nearly stopped", () => {
    assert.equal(MOVING_SPEED_MPS, 0.7);
    assert.equal(STILL_SPEED_MPS, 0.35);
    assert.equal(nextMovingState(false, 0.2), false);
    assert.equal(nextMovingState(false, 0.7), true);
    assert.equal(nextMovingState(true, 0.4), true);
    assert.equal(nextMovingState(true, 0.2), false);
    assert.equal(nextMovingState(true, null), true);
    assert.equal(nextMovingState(false, undefined), false);
});

test("iPhone compass heading uses webkit values and the current screen angle", () => {
    assert.equal(compassHeadingFromOrientation({
        webkitCompassHeading: 90,
        webkitCompassAccuracy: 12,
    }, 0), 90);
    assert.equal(compassHeadingFromOrientation({
        webkitCompassHeading: 90,
        webkitCompassAccuracy: 12,
    }, 90), 180);
    assert.equal(compassHeadingFromOrientation({
        webkitCompassHeading: 40,
        webkitCompassAccuracy: -1,
    }, 0), null);
    assert.equal(compassHeadingFromOrientation({ alpha: 90 }, 0), 270);
    assert.equal(screenOrientationAngle({ orientation: { angle: 180 } }, 0), 180);
    assert.equal(screenOrientationAngle({}, -90), -90);
    assert.equal(orientationPermissionNeeded({ requestPermission() {} }), true);
    assert.equal(orientationPermissionNeeded({}), false);
});

test("compass permission waits for touchend or click, and a failed ask can be tried again", () => {
    assert.deepEqual([...ORIENTATION_PERMISSION_EVENTS], ["touchend", "click"]);
    assert.equal(orientationPermissionMayAsk({ pending: false, granted: false }), true);
    assert.equal(orientationPermissionMayAsk({ pending: true, granted: false }), false);
    assert.equal(orientationPermissionMayAsk({ pending: false, granted: true }), false);

    const first = beginOrientationPermissionAsk({ pending: false, granted: false });
    assert.deepEqual(first, { ask: true, pending: true, granted: false });
    assert.deepEqual(beginOrientationPermissionAsk(first), { ask: false, pending: true, granted: false });

    const failed = settleOrientationPermission(first, "failed");
    assert.deepEqual(failed, { pending: false, granted: false });
    assert.deepEqual(beginOrientationPermissionAsk(failed), { ask: true, pending: true, granted: false });

    const denied = settleOrientationPermission({ pending: true, granted: false }, "denied");
    assert.deepEqual(denied, { pending: false, granted: false });
    assert.equal(orientationPermissionMayAsk(denied), true);

    const granted = settleOrientationPermission({ pending: true, granted: false }, "granted");
    assert.deepEqual(granted, { pending: false, granted: true });
    assert.deepEqual(beginOrientationPermissionAsk(granted), { ask: false, pending: false, granted: true });
});

test("a walking GPS step reports course, and a short scribble does not invent one", () => {
    assert.equal(COURSE_MIN_MOVE_M, 3);
    const start = {
        latitude: 22.28,
        longitude: 114.15,
        heading: null,
        speed: null,
        timestamp: 1_000,
    };
    const north = motionFromFix(start, {
        latitude: 22.2801,
        longitude: 114.15,
        heading: null,
        speed: null,
        timestamp: 3_000,
    });
    assert.ok(north.courseHeading < 5 || north.courseHeading > 355);
    assert.ok(north.speedMps > MOVING_SPEED_MPS);

    const scribble = motionFromFix(start, {
        latitude: 22.28001,
        longitude: 114.15,
        heading: 45,
        speed: 0.1,
        timestamp: 2_000,
    });
    assert.equal(scribble.courseHeading, null);
    assert.equal(scribble.gpsHeading, 45);
    assert.equal(scribble.speedMps, 0.1);
});

test("the live Map and Record markers keep their colours and can show a heading cone", () => {
    assert.match(html, /--you-are-here:\s*#007aff/);
    assert.match(html, /function mapLocationIcon\(\) \{\s*return locationDotIcon\('var\(--you-are-here\)'\);/);
    assert.match(html, /function hikerIcon\(\) \{\s*return locationDotIcon\('var\(--you-are-here\)'\);/);
    assert.match(html, /current-pos-cone/);
    assert.match(html, /current-pos-heading/);
    assert.match(html, /noteGpsMotion\(position\)/);
    assert.match(html, /deviceorientation/);
    assert.match(html, /DeviceOrientationEvent\.requestPermission/);
    assert.match(html, /installOrientationHeading/);
    assert.doesNotMatch(html, /showIOSAlert\([^)]*compass/i);
    assert.match(boot, /locationHeading/);
    assert.match(boot, /heading\.js/);
    assert.match(boot, /chooseLocationHeading/);
    assert.match(boot, /ORIENTATION_PERMISSION_EVENTS/);
    assert.match(boot, /beginOrientationPermissionAsk/);
    assert.match(boot, /settleOrientationPermission/);

    const install = html.slice(
        html.indexOf("function installOrientationHeading"),
        html.indexOf("function locationDotIcon"),
    );
    const request = html.slice(
        html.indexOf("function requestOrientationPermission"),
        html.indexOf("function installOrientationHeading"),
    );
    assert.match(install, /orientationPermissionEvents\(\)/);
    assert.match(install, /addEventListener\(type, orientationPermissionGesture, true\)/);
    assert.match(install, /orientationPermissionGesture = \(\) => \{\s*requestOrientationPermission\(\);/);
    assert.doesNotMatch(install, /pointerdown/);
    assert.doesNotMatch(install, /if \(!needsPermission\) \{\s*startOrientationWatch\(\);\s*return;\s*\}\s*requestOrientationPermission/);
    assert.match(html, /return \['touchend', 'click'\]/);
    assert.match(request, /beginOrientationPermissionAsk/);
    assert.match(request, /settleOrientationPermission\('failed'\)/);
    assert.match(request, /stopOrientationPermissionGestures/);
    assert.doesNotMatch(html, /orientationPermissionAsked/);
    const loadHandler = html.slice(html.indexOf("window.addEventListener('load'"));
    assert.match(loadHandler, /installOrientationHeading\(\);/);
    assert.doesNotMatch(loadHandler, /requestOrientationPermission/);
});
