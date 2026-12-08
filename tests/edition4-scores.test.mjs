import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
    EDITION4_PEAKS,
    formatCoordinates,
    formatScoreTenths,
    formatTotals,
    hikedRanksFromState,
    matchRanksInText,
    scoreToTenths,
    summarizeEdition4,
} from "../js/edition4-scores.js";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const scoreSource = readFileSync(new URL("../js/edition4-scores.js", import.meta.url), "utf8");

const KEPT_SPELLINGS = ["鴨腳瀝", "婆髻山", "蚺蛇尖", "大磡森", "鷓鴣山", "深坑瀝", "孖崗山", "孖指徑", "桃坑峒", "打爛埕頂", "萡刀屻", "犂壁山", "羗山", "鱷魚朝天", "九逕山", "中狗牙嶺", "鷹巢山標高柱", "大刀屻", "北大刀屻"];
const GARBLED = ["鴨腳滾", "婆魯山", "虺蛇尖", "大碏森", "鵬鴈山", "深坑滾", "嬽崗山", "嬽指徑", "桃坑崗", "打爛埔頂", "萱刀屻", "㿄壁山", "薀刀屻", "鵪鴉山", "蚪蛇尖", "大磋森", "大碣森", "鵬鴇山"];

test("the score table has 100 poster rows and keeps repo spellings", () => {
    assert.equal(EDITION4_PEAKS.length, 100);
    assert.deepEqual(EDITION4_PEAKS.map((peak) => peak.rank), Array.from({ length: 100 }, (_, i) => i + 1));

    const names = new Set(EDITION4_PEAKS.map((peak) => peak.name));
    for (const spelling of KEPT_SPELLINGS) assert.equal(names.has(spelling), true, spelling);
    assert.equal(names.has("蓮花山（嶼）"), true);
    assert.equal(names.has("蓮花山（荃灣）"), true);
    assert.equal(names.has("象山（九龍）"), true);
    assert.equal(names.has("象山（大嶼山）"), true);
    assert.equal(names.has("八仙嶺（純陽峰）"), true);
    assert.equal(names.has("觀音山（羌山）"), true);

    const byName = Object.fromEntries(EDITION4_PEAKS.map((peak) => [peak.name, peak]));
    assert.equal(byName["大刀屻"].score, 735.8);
    assert.equal(byName["蚺蛇尖"].score, 655.2);
    assert.equal(byName["乾山"].score, 551.6);
    assert.equal(scoreToTenths(byName["大刀屻"].score), 7358);
    assert.equal(scoreToTenths(byName["蚺蛇尖"].score), 6552);
    assert.equal(scoreToTenths(byName["乾山"].score), 5516);
    assert.equal(byName["大帽山"].score, 1052);
    assert.equal(byName["打爛埕頂"].score, 369);

    for (const garbled of GARBLED) {
        assert.equal(scoreSource.includes(garbled), false, garbled);
    }
    assert.doesNotMatch(html, /sportiva/i);
});

test("every stored GPS peak maps once, and coordinates stay untouched", () => {
    const blockStart = html.indexOf("const all100Peaks = [");
    const blockEnd = html.indexOf("];", blockStart);
    const block = html.slice(blockStart, blockEnd + 2);
    assert.equal(createHash("sha256").update(block).digest("hex"), "ba96cd5a56ecae4e332139fb1d9190b55c8e3c43632c2efcea8f42e569874ac6");

    const arrayText = block.slice(block.indexOf("["), block.lastIndexOf("]") + 1);
    const catalog = Function(`"use strict"; return (${arrayText});`)();
    assert.equal(catalog.length, 100);
    const wanted = new Set(catalog.map((peak) => `${peak.weekId}:${peak.name}`));
    const linked = EDITION4_PEAKS.map((peak) => `${peak.weekId}:${peak.repoName}`);
    assert.equal(new Set(linked).size, 100);
    assert.deepEqual(new Set(linked), wanted);

    const lotus = EDITION4_PEAKS.filter((peak) => peak.repoName === "蓮花山");
    assert.deepEqual(lotus.map((peak) => [peak.name, peak.weekId, peak.elev]).sort(), [
        ["蓮花山（嶼）", 26, 766],
        ["蓮花山（荃灣）", 13, 578],
    ]);
    const elephant = EDITION4_PEAKS.filter((peak) => peak.repoName === "象山");
    assert.deepEqual(elephant.map((peak) => [peak.name, peak.weekId, peak.elev]).sort(), [
        ["象山（九龍）", 18, 585],
        ["象山（大嶼山）", 22, 449],
    ]);
});

test("week completion and hike names score the matching peak only", () => {
    const empty = summarizeEdition4({ completedChallenges: {}, hikes: [] });
    assert.equal(empty.hikedCount, 0);
    assert.equal(empty.scoreTenths, 0);
    assert.equal(formatTotals(empty), "0 座 / 0 分");
    assert.equal(empty.rows.every((row) => row.hiked === false), true);

    const sunset = summarizeEdition4({ completedChallenges: { 26: true }, hikes: [] });
    assert.deepEqual(sunset.hikedRanks, [3, 7, 9, 10]);
    assert.equal(formatTotals(sunset), "4 座 / 4049 分");
    assert.equal(sunset.rows.find((row) => row.rank === 24).hiked, false);

    const stringKey = hikedRanksFromState({ completedChallenges: { "13": true }, hikes: [] });
    assert.deepEqual(stringKey, [24, 27, 50, 92]);

    const named = summarizeEdition4({
        completedChallenges: {},
        hikes: [{ id: "h1", name: "大帽山", comment: "" }],
    });
    assert.deepEqual(named.hikedRanks, [1]);
    assert.equal(formatTotals(named), "1 座 / 1052 分");

    const route = matchRanksInText("大東山, 二東山, 蓮花山, 鴨腳瀝");
    assert.deepEqual(route, [3, 7, 9, 10]);
    assert.deepEqual(matchRanksInText("蓮花山"), []);
    assert.deepEqual(matchRanksInText("象山"), []);
    assert.deepEqual(matchRanksInText("飛鵝山 象山"), [17, 21]);
    assert.deepEqual(matchRanksInText("靈會山、大磡森、羗山、象山"), [43, 52, 54, 56]);
    assert.deepEqual(matchRanksInText("蓮花山766"), [7]);
    assert.deepEqual(matchRanksInText("蓮花山（荃灣）"), [24]);

    assert.deepEqual(matchRanksInText("中狗牙嶺"), [66]);
    assert.deepEqual(matchRanksInText("中狗牙"), [66]);
    assert.deepEqual(matchRanksInText("狗牙嶺"), [32]);
    assert.deepEqual(matchRanksInText("八仙嶺純陽峰"), [19]);
    assert.deepEqual(matchRanksInText("八仙嶺 純陽峰"), [19]);
    assert.deepEqual(matchRanksInText("鷹巢山"), [95]);
    assert.deepEqual(matchRanksInText("九徑山"), [39]);
    assert.deepEqual(matchRanksInText("薄刀屻"), [37]);
    assert.deepEqual(matchRanksInText("犁壁山"), [29]);
    assert.deepEqual(matchRanksInText("羌山"), [54]);
    assert.deepEqual(matchRanksInText("觀音山（羌山）"), [60]);
    assert.deepEqual(matchRanksInText("桃坑峗"), [87]);
    assert.deepEqual(matchRanksInText("桃花峗"), [87]);
    assert.deepEqual(matchRanksInText("北大刀屻"), [49]);
    assert.deepEqual(matchRanksInText("大刀屻"), [26]);

    const decimals = summarizeEdition4({
        completedChallenges: {},
        hikes: [{ name: "大刀屻" }, { name: "蚺蛇尖", comment: "乾山" }],
    });
    assert.equal(formatScoreTenths(decimals.scoreTenths), "1942.6");
    assert.equal(formatTotals(decimals), "3 座 / 1942.6 分");

    const week23 = hikedRanksFromState({
        completedChallenges: {},
        hikes: [{ name: "Tung Chung", weekId: "23" }],
    });
    assert.deepEqual(week23, [37, 47]);

    const weekRanks = (ids) => EDITION4_PEAKS
        .filter((peak) => ids.includes(peak.weekId))
        .map((peak) => peak.rank)
        .sort((left, right) => left - right);
    const several = hikedRanksFromState({
        completedChallenges: {},
        hikes: [{ name: "Long outing", weekIds: [5, 6] }],
    });
    assert.deepEqual(several, weekRanks([5, 6]));
    const withLegacyField = summarizeEdition4({
        completedChallenges: {},
        hikes: [{ name: "Long outing", weekId: 5, weekIds: [5, 6] }],
    });
    assert.deepEqual(withLegacyField.hikedRanks, weekRanks([5, 6]));
    assert.equal(withLegacyField.hikedCount, weekRanks([5, 6]).length);
});

test("the Scores tab is separate and the existing totals show the same score", () => {
    assert.match(html, /id="view-scores"/);
    assert.match(html, /switchTab\('scores'\)/);
    assert.match(html, /id="edition4ProgressText"/);
    assert.match(html, /id="edition4-list"/);
    assert.match(html, /id="scheduleScoreText"/);
    assert.match(html, /id="hk100BadgeScore"/);
    assert.match(html, /src="\.\/js\/edition4-scores\.js"/);
    assert.match(html, /function renderEdition4/);
    assert.match(html, /打卡建議位置/);
    assert.match(html, /score-coord/);
    assert.match(html, /data-score-copy/);
    assert.match(html, /formatCoordinates/);
    assert.match(html, /function copyScoreCoordinate/);
    assert.match(html, /<span>高度\(米\)<\/span>/);
    assert.match(html, /id="edit-week-list"/);
    assert.match(html, /edit-week-check/);
    assert.doesNotMatch(html, /id="edit-week-select"/);
    assert.match(html, /Not an official Life Fever product\./);
    assert.equal(html.split("Not an official Life Fever product.").length - 1, 2);
    assert.doesNotMatch(html, /sportiva/i);

    const progress = html.slice(html.indexOf("function readEditionProgress"), html.indexOf("function renderHistoryList"));
    assert.match(progress, /scheduleScoreText/);
    assert.match(progress, /hk100BadgeScore/);
    assert.match(progress, /edition4ProgressText/);
    assert.match(progress, /renderEdition4\(progress\)/);
    const profile = html.slice(html.indexOf("function updateProfileStats"), html.indexOf("function refreshVisibleMap"));
    assert.match(profile, /updateProgressRing\(\)/);
});

// Printed check-in table 「香港百登 100登山峰座標位置及打卡建議位置」.
// Kept here so a score-table edit cannot drift from that sheet.
// The sheet repeats 大帽山's coordinates on 禾秧山; that pair stays as printed.
const PRINTED_CHECKINS = [
    [1, "閘口位置", "22.4101175", "114.124595"],
    [2, "三角網測站（標高柱）/標示牌", "22.2472473", "113.9195246"],
    [3, "三角網測站（標高柱）/標示牌", "22.2572881", "113.9528467"],
    [4, "頂位上開揚位置", "22.4176826", "114.1367359"],
    [5, "山火暸望台", "22.4035141", "114.1209619"],
    [6, "石林之下（石林背景）", "22.4101175", "114.124595"],
    [7, "三角網測站（標高柱）", "22.2659494", "113.9707714"],
    [8, "三角網測站（標高柱）", "22.2634881", "113.9109899"],
    [9, "頂位上開揚位置", "22.2586987", "113.9639646"],
    [10, "頂位上開揚位置", "22.2743046", "113.969077"],
    [11, "三角網測站（標高柱）", "22.4090596", "114.252388"],
    [12, "頂位上開揚位置/塗鴉標示", "22.4145461", "114.2485271"],
    [13, "三角網測站（標高柱）", "22.4116198", "114.1659612"],
    [14, "三角網測站（標高柱）", "22.4892673", "114.2078397"],
    [15, "頂位上開揚位置", "22.3744131", "114.2343055"],
    [16, "三角網測站（標高柱）", "22.3729382", "114.232052"],
    [17, "三角網測站（標高柱）", "22.34064", "114.2233353"],
    [18, "頂位上開揚位置", "22.403156", "114.2545731"],
    [19, "標示牌", "22.4866999", "114.2237665"],
    [20, "塗鴉標示", "22.4138289", "114.2446556"],
    [21, "頂位上開揚位置", "22.3470156", "114.2222062"],
    [22, "頂位上開揚位置/石堆", "22.4648979", "114.085568"],
    [23, "發射站閘口/ 三角網測站（標高柱）", "22.388371", "113.953387"],
    [24, "三角網測站（標高柱）", "22.3980998", "114.0894478"],
    [25, "發射站閘口", "22.3578633", "114.2178036"],
    [26, "標示牌", "22.451109", "114.1181919"],
    [27, "山火暸望台", "22.4023312", "114.0891246"],
    [28, "發射站閘口", "22.2760385", "114.1454573"],
    [29, "頂位上開揚位置", "22.4899131", "114.2151766"],
    [30, "觀景台", "22.3528115", "114.2214951"],
    [31, "頂位上開揚位置", "22.3819637", "114.2353807"],
    [32, "頂位上開揚位置", "22.2379014", "113.9181498"],
    [33, "三角網測站（標高柱）", "22.3967998", "114.2528356"],
    [34, "衛徑標示牌/舊標高柱台", "22.3586205", "114.2242924"],
    [35, "三角網測站（標高柱）/標示牌", "22.3868599", "114.1605878"],
    [36, "三角網測站（標高柱）/標示牌", "22.265973", "114.2198787"],
    [37, "破舊 標高柱", "22.2818601", "113.9568038"],
    [38, "頂位開揚位置", "22.4933607", "114.1940985"],
    [39, "直升機坪", "22.3887059", "113.9949413"],
    [40, "標示牌", "22.3528831", "114.1868763"],
    [41, "標示牌 / 標高柱", "22.2721699", "114.1362938"],
    [42, "三角網測站（標高柱）", "22.5413847", "114.190061"],
    [43, "標示牌", "22.2213842", "113.867559"],
    [44, "訊號站閘口", "22.3561228", "114.2066959"],
    [45, "頂位上開揚位置", "22.5430749", "114.1943635"],
    [46, "三角網測站（標高柱）", "22.5062641", "114.1939776"],
    [47, "頂位上開揚位置/石堆", "22.2858107", "113.9605721"],
    [48, "三角網測站（標高柱）", "22.4360298", "114.306436"],
    [49, "標示牌", "22.4667064", "114.128009"],
    [50, "三角網測站（標高柱）", "22.3814597", "114.0874058"],
    [51, "三角網測站（標高柱）", "22.4306364", "114.3761858"],
    [52, "三角網測站（標高柱）", "22.2224143", "113.8572364"],
    [53, "標示牌 / 標高柱", "22.2996741", "114.0001472"],
    [54, "標示牌 / 標高柱", "22.2319801", "113.8812912"],
    [55, "發射站 / 標高柱", "22.3497453", "114.1702612"],
    [56, "三角網測站（標高柱）", "22.2601063", "113.8803378"],
    [57, "發射站 / 標高柱", "22.4758919", "114.1705183"],
    [58, "三角網測站（標高柱）", "22.2623198", "114.1751637"],
    [59, "標示牌 / 標高柱", "22.2676648", "114.2111196"],
    [60, "三角網測站（標高柱）", "22.2412871", "113.8897345"],
    [61, "三角網測站（標高柱）", "22.2489675", "114.1999971"],
    [62, "三角網測站（標高柱）", "22.2663559", "114.1983331"],
    [63, "三角網測站（標高柱）", "22.3389776", "114.2519864"],
    [64, "頂位上開揚位置", "22.2146998", "113.8546999"],
    [65, "發射站", "22.2595616", "114.1857321"],
    [66, "三角網測站（標高柱）", "22.2338012", "113.9130818"],
    [67, "矮標高柱", "22.2705153", "114.2075839"],
    [68, "三角網測站（標高柱）", "22.5113211", "114.2589739"],
    [69, "三角網測站（標高柱）", "22.3983433", "114.24105"],
    [70, "三角網測站（標高柱）", "22.4038435", "114.3410911"],
    [71, "三角網測站（標高柱）", "22.4269718", "114.1882235"],
    [72, "三角網測站（標高柱）", "22.3912921", "114.2242376"],
    [73, "三角網測站（標高柱）", "22.4091219", "114.1917554"],
    [74, "標示牌 / 標高柱", "22.4159897", "114.2902503"],
    [75, "三角網測站（標高柱）", "22.3251028", "114.2389943"],
    [76, "三角網測站（標高柱）", "22.415338", "113.9574507"],
    [77, "頂位上開揚位置", "22.4245605", "114.306004"],
    [78, "三角網測站（標高柱）", "22.2306842", "114.2054582"],
    [79, "三角網測站（標高柱）", "22.4135481", "114.3044383"],
    [80, "三角網測站（標高柱）", "22.4327599", "113.9737551"],
    [81, "三角網測站（標高柱）", "22.2370924", "113.8608422"],
    [82, "三角網測站（標高柱）", "22.3662077", "114.203074"],
    [83, "三角網測站（標高柱）", "22.4155794", "114.3648686"],
    [84, "三角網測站（標高柱）", "22.3649471", "114.1470197"],
    [85, "三角網測站（標高柱）", "22.4908981", "114.1600865"],
    [86, "三角網測站（標高柱）", "22.295638", "114.2859272"],
    [87, "三角網測站（標高柱）", "22.3715911", "114.0344436"],
    [88, "三角網測站（標高柱）", "22.3733783", "114.1460976"],
    [89, "三角網測站（標高柱）", "22.3368605", "114.1009166"],
    [90, "頂峰開揚位置", "22.2525824", "113.8746429"],
    [91, "三角網測站（標高柱）", "22.3989192", "114.3116029"],
    [92, "大石/旗杆", "22.3795301", "114.0979905"],
    [93, "三角網測站（標高柱）", "22.3872391", "114.3776869"],
    [94, "三角網測站（標高柱）", "22.3993376", "113.9281385"],
    [95, "三角網測站（標高柱）", "22.3468401", "114.1580176"],
    [96, "三角網測站（標高柱）", "22.3091736", "114.2441792"],
    [97, "標示牌 / 標高柱", "22.2276147", "113.9900523"],
    [98, "三角網測站（標高柱）", "22.4967348", "114.2475969"],
    [99, "三角網測站（標高柱）", "22.4139865", "114.0543351"],
    [100, "三角網測站（標高柱）", "22.2357534", "114.2437798"],
];

test("each score row keeps its printed check-in place and coordinates", () => {
    assert.equal(PRINTED_CHECKINS.length, 100);
    const byRank = new Map(EDITION4_PEAKS.map((peak) => [peak.rank, peak]));
    for (const [rank, checkIn, lat, lng] of PRINTED_CHECKINS) {
        const peak = byRank.get(rank);
        assert.ok(peak, String(rank));
        assert.equal(peak.checkIn, checkIn, peak.name);
        assert.equal(peak.lat, lat, peak.name);
        assert.equal(peak.lng, lng, peak.name);
        assert.equal(formatCoordinates(peak.lat, peak.lng), `${lat}, ${lng}`);
        assert.equal(Number(peak.lat) > 22 && Number(peak.lat) < 23, true, peak.name);
        assert.equal(Number(peak.lng) > 113 && Number(peak.lng) < 115, true, peak.name);
        assert.deepEqual(matchRanksInText(peak.checkIn), [], peak.checkIn);
    }
    assert.equal(formatCoordinates("", "114.1"), "");
    assert.equal(formatCoordinates(" 22.4101175 ", " 114.124595 "), "22.4101175, 114.124595");

    const taiMo = byRank.get(1);
    const woYeung = byRank.get(6);
    assert.equal(formatCoordinates(taiMo.lat, taiMo.lng), formatCoordinates(woYeung.lat, woYeung.lng));
    assert.notEqual(byRank.get(7).lat, byRank.get(24).lat);
    assert.notEqual(byRank.get(21).lng, byRank.get(56).lng);
    assert.equal(byRank.get(7).name, "蓮花山（嶼）");
    assert.equal(byRank.get(24).name, "蓮花山（荃灣）");
    assert.equal(byRank.get(21).name, "象山（九龍）");
    assert.equal(byRank.get(56).name, "象山（大嶼山）");
    assert.equal(byRank.get(29).name, "犂壁山");
    assert.equal(byRank.get(37).name, "萡刀屻");
    assert.equal(byRank.get(39).name, "九逕山");
    assert.equal(byRank.get(54).name, "羗山");
    assert.equal(byRank.get(66).name, "中狗牙嶺");
    assert.equal(byRank.get(95).name, "鷹巢山標高柱");

    const week = summarizeEdition4({ completedChallenges: { 24: true }, hikes: [] });
    assert.deepEqual(week.hikedRanks, [1, 4, 5, 6]);
    assert.equal(formatTotals(week), "4 座 / 3846 分");
    const shown = week.rows.find((row) => row.rank === 1);
    assert.equal(shown.hiked, true);
    assert.equal(shown.checkIn, "閘口位置");
    assert.equal(shown.lat, "22.4101175");
    assert.equal(shown.lng, "114.124595");
    assert.equal(week.rows.find((row) => row.rank === 2).hiked, false);
    assert.equal(week.rows.find((row) => row.rank === 2).checkIn, "三角網測站（標高柱）/標示牌");
});
