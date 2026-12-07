import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { DISPLAY_DATE_FORMAT, formatDisplayDate, formatHikeTitleDate } from "../js/dates.js";

const DEC_7 = new Date(2026, 11, 7, 15, 4, 0);

test("on-screen dates use dd/mm/yyyy", () => {
    assert.equal(DISPLAY_DATE_FORMAT, "dd/mm/yyyy");
    assert.equal(formatDisplayDate(DEC_7), "07/12/2026");
    assert.equal(formatDisplayDate(DEC_7.getTime()), "07/12/2026");
    assert.equal(formatDisplayDate(String(DEC_7.getTime())), "07/12/2026");
    assert.equal(formatDisplayDate("2026-12-07"), "07/12/2026");
    assert.equal(formatDisplayDate("2026-12-07T01:10:00Z"), "07/12/2026");
    assert.equal(formatDisplayDate("07/12/2026", "en-US"), "07/12/2026");
    assert.equal(formatDisplayDate("7/12/2026", "en-HK"), "07/12/2026");
    assert.equal(formatDisplayDate("7/12/2026", "zh-HK"), "07/12/2026");
    assert.equal(formatDisplayDate("07/12/2026", "en-GB"), "07/12/2026");
    assert.equal(formatDisplayDate("12/7/2026", "en-US"), "07/12/2026");
    assert.equal(formatDisplayDate("2026/12/7", "zh-CN"), "07/12/2026");
    assert.equal(formatDisplayDate("2026. 12. 7.", "ko-KR"), "07/12/2026");
    assert.equal(formatDisplayDate("7.12.2026", "de-DE"), "07/12/2026");
    assert.equal(formatDisplayDate("13/1/2026", "en-US"), "13/01/2026");
    assert.equal(formatDisplayDate("1/13/2026", "en-GB"), "13/01/2026");
    assert.equal(formatDisplayDate("29/02/2024", "en-US"), "29/02/2024");
    assert.equal(formatDisplayDate(""), "");
    assert.equal(formatDisplayDate(null), "");
    assert.equal(formatDisplayDate(Number.NaN), "");
    assert.equal(formatDisplayDate("not a date"), "not a date");
});

test("automatic hike titles keep the time and show the date as dd/mm/yyyy", () => {
    assert.equal(
        formatHikeTitleDate("Hike - 12/7/2026 03:04 PM", "en-US"),
        "Hike - 07/12/2026 03:04 PM"
    );
    assert.equal(
        formatHikeTitleDate("Hike - 7/12/2026 下午03:04", "zh-HK"),
        "Hike - 07/12/2026 下午03:04"
    );
    assert.equal(
        formatHikeTitleDate("Hike - 2026/12/7 15:04", "zh-CN"),
        "Hike - 07/12/2026 15:04"
    );
    assert.equal(formatHikeTitleDate("Dragon's Back 12/7/2026", "en-US"), "Dragon's Back 12/7/2026");
    assert.equal(formatHikeTitleDate("大帽山", "zh-HK"), "大帽山");
});

test("screens format dates for display and leave the clock alone", () => {
    const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
    const boot = readFileSync(new URL("../js/boot.js", import.meta.url), "utf8");
    const gpx = readFileSync(new URL("../js/gpx.js", import.meta.url), "utf8");

    assert.match(html, /function displayHikeDate/);
    assert.match(html, /function displayCompletionDate/);
    assert.match(html, /displayHikeDate\(hike\)/);
    assert.match(html, /displayCompletionDate\(item\.id\)/);
    assert.match(html, /shownHikeName\(hike\.name\)/);
    assert.match(html, /toLocaleTimeString/);
    assert.doesNotMatch(html, /toLocaleDateString/);
    assert.match(boot, /formatDisplayDate/);
    assert.match(boot, /DISPLAY_DATE_FORMAT/);
    assert.doesNotMatch(gpx, /toLocaleDateString/);
    assert.match(gpx, /formatDisplayDate/);
});
