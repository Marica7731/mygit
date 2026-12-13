#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");

const {
  DEFAULT_TIME_ZONE: WINDOW_TIME_ZONE,
  WEEK_WINDOW_MS,
  formatDate,
  startOfRollingMonth,
} = require("./lib/ranking-window");
const { unionWindowItems } = require("./lib/snapshot-union");
const { buildRankingUnionCache, loadRankingUnionCache, writeRankingUnionCache } = require("./lib/ranking-union-cache");

const ROOT_DIR = path.resolve(__dirname, "..");
const DATA_DIR = path.join(ROOT_DIR, "data");
const DATA_FILE = path.join(DATA_DIR, "youtube-ranking.json");

const KEYWORDS = ["歌枠", "弾き語り"];

function main() {
  const payload = readJson(DATA_FILE);

  const monthGroup = payload?.groups?.month;
  if (!monthGroup || !Array.isArray(monthGroup.items)) {
    throw new Error("data/youtube-ranking.json does not contain groups.month.items");
  }

  const windowEnd = Date.parse(monthGroup.updatedAt || monthGroup.collectedAt || payload.generatedAt || "");
  if (!Number.isFinite(windowEnd)) {
    throw new Error("groups.month.updatedAt is missing or invalid; cannot resolve ranking windows");
  }

  const previousWindows =
    payload.rankingWindows && payload.rankingWindows.applied === true ? payload.rankingWindows : null;
  const currentItems = monthGroup.items;
  const currentGroupIsWindowed = Boolean(monthGroup.window);
  const currentRawItemCount = currentGroupIsWindowed
    ? finiteCount(previousWindows?.sourceItemCount, currentItems.length)
    : currentItems.length;
  const monthStart = startOfRollingMonth(windowEnd, WINDOW_TIME_ZONE);
  const weekStart = windowEnd - WEEK_WINDOW_MS;
  const appliedAt = new Date().toISOString();
  // The cache is the verified historical union. Production checkouts are sparse
  // and omit snapshot bodies; a bad or missing cache must fail instead of
  // silently shrinking the formal windows to the current crawl pool.
  const snapshotHistory = loadRankingUnionCache(DATA_DIR);
  const candidateBatches = [
    { source: "current:groups.month.items", items: currentItems },
    { source: "historical:ranking-union-cache", items: snapshotHistory.items },
  ];

  const monthItems = unionWindowItems(candidateBatches, monthStart, windowEnd);
  const weekItems = unionWindowItems(candidateBatches, weekStart, windowEnd);

  // A window can legitimately be empty in the first minutes of a rolling month or week.
  // Warn loudly instead of failing the whole pipeline on an honest empty result.
  if (!monthItems.length) {
    console.warn(
      `[ranking-windows] WARNING: rolling-month window ${formatDate(monthStart, WINDOW_TIME_ZONE)}` +
        `..${formatDate(windowEnd, WINDOW_TIME_ZONE)} selected 0 items`,
    );
  }
  if (!weekItems.length) {
    console.warn(
      `[ranking-windows] WARNING: 7-day window ${formatDate(weekStart, WINDOW_TIME_ZONE)}` +
        `..${formatDate(windowEnd, WINDOW_TIME_ZONE)} selected 0 items`,
    );
  }

  const currentRawMonthItems = currentItems.filter((item) => inWindow(item, monthStart, windowEnd));
  const currentRawWeekItems = currentItems.filter((item) => inWindow(item, weekStart, windowEnd));
  const windows = {
    applied: true,
    appliedAt,
    timeZone: WINDOW_TIME_ZONE,
    source: "snapshot-union-cache+groups.month.items",
    sourceItemCount: currentRawItemCount,
    sourceItemCountMeaning: "raw crawl pool size before snapshot-union output",
    snapshotUnion: {
      enabled: snapshotHistory.filesRead > 0,
      source: "verified ranking-union-cache + current groups.month.items",
      sourceGroups: snapshotHistory.sourceGroups,
      historyStart: new Date(monthStart).toISOString(),
      filesRead: snapshotHistory.filesRead,
      itemsScanned: snapshotHistory.itemsScanned,
      missingFiles: snapshotHistory.missingFiles,
      skippedBeforeWindow: snapshotHistory.skippedBeforeWindow,
      currentRawItemCount,
      cache: {
        enabled: true,
        path: "data/ranking-union-cache.json",
        schemaVersion: 1,
        generatedAt: appliedAt,
        sourceCacheGeneratedAt: snapshotHistory.generatedAt,
        sourceGroups: snapshotHistory.sourceGroups,
        itemsScanned: snapshotHistory.itemsScanned,
        itemsOutsideWindow: snapshotHistory.itemsOutsideWindow,
      },
      currentRawInWindow: {
        month: currentGroupIsWindowed
          ? finiteCount(
              previousWindows?.snapshotUnion?.currentRawInWindow?.month,
              currentRawMonthItems.length,
            )
          : currentRawMonthItems.length,
        week: currentGroupIsWindowed
          ? finiteCount(previousWindows?.snapshotUnion?.currentRawInWindow?.week, currentRawWeekItems.length)
          : currentRawWeekItems.length,
      },
      monthCount: monthItems.length,
      weekCount: weekItems.length,
      dedupeKey: "videoId | url | keyword/title/channel/publishedTimestamp",
      outputCap: null,
    },
    week: buildWindow("rolling", weekStart, windowEnd, WEEK_WINDOW_MS),
    month: buildWindow("rolling-month", monthStart, windowEnd, windowEnd - monthStart),
  };

  payload.groups.week = buildWeekGroup(monthGroup, weekItems, weekStart, windowEnd);
  applyMonthWindow(monthGroup, monthItems, monthStart, windowEnd);
  payload.rankingWindows = windows;

  writeRankingUnionCache(DATA_DIR, buildRankingUnionCache(payload, {
    sourceCacheGeneratedAt: windows.snapshotUnion.cache.sourceCacheGeneratedAt || windows.snapshotUnion.cache.generatedAt,
  }));

  const monthLabelsRefreshed = refreshRelativePublicationAge(monthGroup.items, windowEnd, payload.locale);

  fs.writeFileSync(DATA_FILE, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  console.log(
    `[ranking-age] refreshed relative publish labels month=${monthLabelsRefreshed}`,
  );
  console.log(
    `[ranking-windows] timezone=${WINDOW_TIME_ZONE} month=${monthItems.length} ` +
      `week=${weekItems.length} rawPool=${currentRawItemCount} ` +
      `snapshots=${snapshotHistory.filesRead} scanned=${snapshotHistory.itemsScanned} ` +
      `monthStart=${formatDate(monthStart, WINDOW_TIME_ZONE)} windowEnd=${formatDate(windowEnd, WINDOW_TIME_ZONE)}`,
  );
}

function refreshRelativePublicationAge(items, referenceMs, fallbackLocale) {
  if (!Array.isArray(items) || !Number.isFinite(referenceMs)) return 0;

  const relativePattern =
    /(?:\b\d+(?:[.,]\d+)?\s*(?:seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?)\s+ago\b|\d+(?:[.,]\d+)?\s*(?:秒|分|時間|小时|小時|分钟|分鐘|天|日|周|週|星期|週間|か月|ヶ月|个月|個月|月|年)\s*前)/i;
  const minuteMs = 60 * 1000;
  const hourMs = 60 * minuteMs;
  const dayMs = 24 * hourMs;
  const formatters = new Map();
  let refreshed = 0;

  for (const item of items) {
    const text = String(item?.publishedText || "");
    const timestamp = Number(item?.publishedTimestamp);
    if (!text || !Number.isFinite(timestamp) || timestamp <= 0 || timestamp > referenceMs) continue;

    const relative = text.match(relativePattern);
    if (!relative) continue;

    const ageMs = referenceMs - timestamp;
    let unit;
    let amount;
    if (ageMs < minuteMs) {
      unit = "second";
      amount = Math.max(1, Math.floor(ageMs / 1000));
    } else if (ageMs < hourMs) {
      unit = "minute";
      amount = Math.floor(ageMs / minuteMs);
    } else if (ageMs < dayMs) {
      unit = "hour";
      amount = Math.floor(ageMs / hourMs);
    } else if (ageMs < 7 * dayMs) {
      unit = "day";
      amount = Math.floor(ageMs / dayMs);
    } else if (ageMs < 30 * dayMs) {
      unit = "week";
      amount = Math.floor(ageMs / (7 * dayMs));
    } else if (ageMs < 365 * dayMs) {
      unit = "month";
      amount = Math.floor(ageMs / (30 * dayMs));
    } else {
      unit = "year";
      amount = Math.floor(ageMs / (365 * dayMs));
    }

    const locale = /\bago\b/i.test(relative[0])
      ? "en"
      : /(?:時間|週間|か月|ヶ月|配信|公開|再生)/.test(text)
        ? "ja-JP"
        : /(?:小时|小時|分钟|分鐘|天前|周前|週前|星期前|个月|個月)/.test(relative[0])
          ? "zh-CN"
          : fallbackLocale || "zh-CN";
    let formatter = formatters.get(locale);
    if (!formatter) {
      formatter = new Intl.RelativeTimeFormat(locale, { numeric: "always" });
      formatters.set(locale, formatter);
    }

    const formatted = formatter.format(-amount, unit);
    const nextText =
      text.slice(0, relative.index) + formatted + text.slice(relative.index + relative[0].length);
    if (nextText !== text) {
      item.publishedText = nextText;
      refreshed += 1;
    }
  }

  return refreshed;
}
function finiteCount(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : fallback;
}

function countInWindow(items, start, end) {
  return items.filter((item) => inWindow(item, start, end)).length;
}

function buildWindow(kind, start, end, durationMs) {
  return {
    kind,
    timeZone: WINDOW_TIME_ZONE,
    start: new Date(start).toISOString(),
    end: new Date(end).toISOString(),
    durationMs: Number(durationMs),
    startLabel: formatDate(start, WINDOW_TIME_ZONE),
    endLabel: formatDate(end, WINDOW_TIME_ZONE),
  };
}

function buildWeekGroup(monthGroup, items, start, end) {
  return {
    ...monthGroup,
    sourceGroup: "week",
    label: "近7天热度",
    title: "近7天歌枠 / 弾き語り热度排行",
    description:
      "Historical snapshots and the current crawl pool, merged by published time and deduplicated by video. No output cap.",
    items,
    keywords: keywordsByGroup(items),
    sources: rescopeSources(monthGroup.sources, items),
    window: buildWindow("rolling", start, end, end - start),
  };
}

function applyMonthWindow(monthGroup, items, start, end) {
  monthGroup.items = items;
  monthGroup.description =
    "Historical snapshots and the current crawl pool, merged by published time and deduplicated by video. No output cap.";
  monthGroup.keywords = keywordsByGroup(items);
  monthGroup.sources = rescopeSources(monthGroup.sources, items);
  monthGroup.window = buildWindow("rolling-month", start, end, end - start);
}

function rescopeSources(sources, items) {
  if (!Array.isArray(sources)) return sources;
  return sources.map((source) => ({
    ...source,
    itemCount: items.filter((item) => matchesKeyword(item, source.keyword)).length,
  }));
}

function keywordsByGroup(items) {
  const grouped = {};
  for (const keyword of KEYWORDS) grouped[keyword] = [];
  for (const item of items) {
    const keyword = String(item.keyword || item.group || "");
    if (!Object.prototype.hasOwnProperty.call(grouped, keyword)) grouped[keyword] = [];
    grouped[keyword].push(item);
  }
  return grouped;
}

function matchesKeyword(item, keyword) {
  return String(item.keyword || item.group || "") === String(keyword || "");
}

function inWindow(item, start, end) {
  const timestamp = Number(item?.publishedTimestamp);
  if (!Number.isFinite(timestamp)) return false;
  return timestamp >= start && timestamp <= end;
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

main();
