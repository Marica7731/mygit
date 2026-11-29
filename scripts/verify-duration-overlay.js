const assert = require("node:assert/strict");
const test = require("node:test");
const { repairDuration } = require("../assets/ranking-duration");

test("repeated YouTube overlay repairs the truncated first two groups in the reported archive", () => {
  for (const [clock, truncated, stored, exact] of [
    ["1:33:21", "1:33", 93, 5601],
    ["4:43:59", "4:43", 283, 17039],
    ["3:38:21", "3:38", 218, 13101],
    ["2:26:07", "2:26", 146, 8767],
  ]) {
    const item = { durationText: truncated, durationSeconds: stored, statusType: "video",
      statusText: clock + clock + "再生中 / " + clock + clock + " / 新着" };
    assert.equal(repairDuration(item), true);
    assert.equal(item.durationSeconds, exact);
    assert.equal(item.durationText, clock);
    assert.equal(repairDuration(item), false);
  }
});

test("recovers absent durations and preserves genuine minute-only videos", () => {
  const missing = { durationText: "", durationSeconds: null, statusText: "22:0822:08再生中 / 新着" };
  assert.equal(repairDuration(missing), true);
  assert.equal(missing.durationText, "22:08");
  assert.equal(missing.durationSeconds, 1328);
  const short = { durationText: "1:33", durationSeconds: 93, statusText: "1:331:33再生中" };
  assert.equal(repairDuration(short), false);
});

test("leaves trusted player metadata, conflicting valid values, live and ambiguous text alone", () => {
  const statusText = "1:33:211:33:21再生中";
  for (const item of [
    { durationSeconds: 93, durationSource: "youtubeDataApi", statusText },
    { durationSeconds: 93, durationSource: "watchHtmlDuration", statusText },
    { durationSeconds: 600, statusText },
    { statusType: "upcoming", statusText },
    { sourceGroup: "live", statusText },
    { publishedText: "10分前", statusText: "10分前" },
    { statusText: "1:33:21 / 4:36:17" },
    { statusText: "1:33:991:33:99再生中" },
  ]) assert.equal(repairDuration(item), false);
});
