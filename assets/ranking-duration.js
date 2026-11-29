(function () {
  const trustedSources = new Set(["youtubeDataApi", "watchHtmlDuration", "watchPageDuration"]);

  function clockSeconds(clock) {
    return clock.split(":").map(Number).reduce((total, part) => total * 60 + part, 0);
  }

  function overlayClock(value) {
    const text = String(value || "").normalize("NFKC");
    for (const part of text.split("/")) {
      // The overlay can concatenate two identical labels with no separator.
      // Match the entire repeated timestamp so H:MM is never interpreted as M:SS.
      const match = part.trim().match(/^(\d{1,3}:[0-5]\d(?::[0-5]\d)?)\s*\1(?:\s*(?:再生中|playing))?$/i);
      if (match && clockSeconds(match[1]) > 0) return match[1];
    }
    return "";
  }

  function repairDuration(item) {
    if (item.sourceGroup === "live" || item.statusType === "live" || item.statusType === "upcoming") return false;
    const stored = Number(item.durationSeconds);
    if (stored > 0 && trustedSources.has(item.durationSource)) return false;

    const clock = overlayClock(item.durationText) || overlayClock(item.statusText);
    if (!clock) return false;
    const seconds = clockSeconds(clock);
    const parts = clock.split(":");
    const truncated = parts.length === 3 ? clockSeconds(parts.slice(0, 2).join(":")) : null;
    if (stored > 0 && stored !== seconds && stored !== truncated) return false;

    const formatted = Number(parts[0]) + ":" + parts.slice(1).join(":");
    if (item.durationSeconds === seconds && item.durationText === formatted) return false;
    item.durationSeconds = seconds;
    item.durationText = formatted;
    item.durationSource = "searchOverlay";
    return true;
  }

  const api = { repairDuration };
  if (typeof module === "object" && module.exports) module.exports = api;
  else window.ytbRankingDuration = api;
})();
