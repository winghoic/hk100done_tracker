import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
    COURSE_MIN_MOVE_M,
    MOVING_SPEED_MPS,
    STILL_SPEED_MPS,
    chooseLocationHeading,
    compassHeadingFromOrientation,
    headingDelta,
    motionFromFix,
    nextMovingState,
    normalizeHeading,
    orientationPermissionNeeded,
    screenOrientationAngle,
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
    assert.match(html, /function hikerIcon\(\) \{\s*return locationDotIcon\('var\(--red\)'\);/);
    assert.match(html, /current-pos-cone/);
    assert.match(html, /current-pos-heading/);
    assert.match(html, /noteGpsMotion\(position\)/);
    assert.match(html, /deviceorientation/);
    assert.match(html, /DeviceOrientationEvent\.requestPermission/);
    assert.match(html, /installOrientationHeading/);
    assert.match(html, /pointerdown/);
    assert.doesNotMatch(html, /showIOSAlert\([^)]*compass/i);
    assert.match(boot, /locationHeading/);
    assert.match(boot, /heading\.js/);
    assert.match(boot, /chooseLocationHeading/);
});
