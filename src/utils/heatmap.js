export const HEATMAP_HOURS = Array.from({ length: 24 }, (_, hour) => hour);

const dayFormatter = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});

const monthFormatter = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  year: 'numeric',
});

function metricTotal(commit, metric) {
  if (!commit) return 0;
  const totals = commit.totals || {};
  if (metric === 'lines') {
    return totals.lines ?? (totals.code || 0) + (totals.comment || 0) + (totals.blank || 0);
  }
  return totals[metric] ?? 0;
}

function churnSize(commit) {
  const added = commit?.changes?.added;
  const deleted = commit?.changes?.deleted;
  const hasAdded = Number.isFinite(added);
  const hasDeleted = Number.isFinite(deleted);
  if (!hasAdded && !hasDeleted) return null;
  return Math.max(0, (hasAdded ? added : 0) + (hasDeleted ? deleted : 0));
}

export function formatHeatHour(hour) {
  return `${String(hour).padStart(2, '0')}:00`;
}

export function heatLevel(count, maxCount) {
  if (!count || count <= 0) return 0;
  const max = Math.max(1, maxCount);
  const ratio = Math.log1p(Math.min(count, max)) / Math.log1p(max);
  return Math.min(5, Math.max(1, Math.ceil(ratio * 5)));
}

export function chooseBucketUnit(spanDays) {
  if (spanDays <= 45) return 'day';
  if (spanDays <= 1120) return 'week';
  if (spanDays <= 4800) return 'month';
  if (spanDays <= 14600) return 'quarter';
  return 'year';
}

export function bucketWord(unit) {
  if (unit === 'day') return 'day';
  if (unit === 'week') return 'week';
  if (unit === 'month') return 'month';
  if (unit === 'quarter') return 'quarter';
  return 'year';
}

function bucketForDate(date, unit) {
  const year = date.getFullYear();
  const month = date.getMonth();
  const day = date.getDate();

  if (unit === 'day') {
    const start = new Date(year, month, day).getTime();
    const end = new Date(year, month, day + 1).getTime();
    return {
      key: `d:${year}-${month}-${day}`,
      start,
      end,
      label: dayFormatter.format(date),
    };
  }

  if (unit === 'week') {
    const offset = (date.getDay() + 6) % 7;
    const startDate = new Date(year, month, day - offset);
    const endDate = new Date(year, month, day - offset + 7);
    return {
      key: `w:${startDate.getFullYear()}-${startDate.getMonth()}-${startDate.getDate()}`,
      start: startDate.getTime(),
      end: endDate.getTime(),
      label: `Week of ${dayFormatter.format(startDate)}`,
    };
  }

  if (unit === 'month') {
    const start = new Date(year, month, 1).getTime();
    const end = new Date(year, month + 1, 1).getTime();
    return {
      key: `m:${year}-${month}`,
      start,
      end,
      label: monthFormatter.format(date),
    };
  }

  if (unit === 'quarter') {
    const quarter = Math.floor(month / 3);
    const start = new Date(year, quarter * 3, 1).getTime();
    const end = new Date(year, quarter * 3 + 3, 1).getTime();
    return {
      key: `q:${year}-${quarter}`,
      start,
      end,
      label: `Q${quarter + 1} ${year}`,
    };
  }

  const yearStart = new Date(year, 0, 1).getTime();
  const yearEnd = new Date(year + 1, 0, 1).getTime();
  return {
    key: `y:${year}`,
    start: yearStart,
    end: yearEnd,
    label: String(year),
  };
}

export function buildAlignedHeatmap(commits = [], { metric = 'code' } = {}) {
  const prepared = [];
  let previous = null;
  let usesChurn = false;
  let minTime = Infinity;
  let maxTime = -Infinity;

  for (const commit of commits) {
    const churn = churnSize(commit);
    if (churn !== null) usesChurn = true;

    const fallback = previous
      ? Math.abs(metricTotal(commit, metric) - metricTotal(previous, metric))
      : Math.abs(metricTotal(commit, metric));
    const size = churn ?? fallback;
    previous = commit;

    const date = new Date(commit.date);
    if (Number.isNaN(date.getTime())) continue;

    const time = date.getTime();
    if (time < minTime) minTime = time;
    if (time > maxTime) maxTime = time;
    prepared.push({ commit, date, size, churn });
  }

  const spanDays = prepared.length ? (maxTime - minTime) / 86_400_000 : 0;
  const unit = chooseBucketUnit(spanDays);
  const cellMap = new Map();
  const bucketMap = new Map();
  const hourTotals = Array(24).fill(0);

  let totalSize = 0;

  for (const entry of prepared) {
    const { commit, date, size, churn } = entry;
    const bucket = bucketForDate(date, unit);
    const hour = date.getHours();
    const key = `${bucket.key}|${hour}`;

    let cell = cellMap.get(key);
    if (!cell) {
      cell = {
        key,
        bucketKey: bucket.key,
        bucketStart: bucket.start,
        bucketEnd: bucket.end,
        bucketLabel: bucket.label,
        hour,
        count: 0,
        totalSize: 0,
        avgSize: 0,
        added: 0,
        deleted: 0,
        hasChurn: false,
        topCommit: null,
        topSize: 0,
      };
      cellMap.set(key, cell);
    }

    cell.count += 1;
    cell.totalSize += size;
    if (Number.isFinite(commit.changes?.added)) cell.added += commit.changes.added;
    if (Number.isFinite(commit.changes?.deleted)) cell.deleted += commit.changes.deleted;
    if (churn !== null) cell.hasChurn = true;

    if (!cell.topCommit || size > cell.topSize) {
      cell.topCommit = {
        sha: commit.sha,
        shortSha: commit.shortSha,
        subject: commit.subject,
        date: commit.date,
        size,
      };
      cell.topSize = size;
    }

    let bucketEntry = bucketMap.get(bucket.key);
    if (!bucketEntry) {
      bucketEntry = {
        key: bucket.key,
        start: bucket.start,
        end: bucket.end,
        label: bucket.label,
        count: 0,
        totalSize: 0,
      };
      bucketMap.set(bucket.key, bucketEntry);
    }
    bucketEntry.count += 1;
    bucketEntry.totalSize += size;

    hourTotals[hour] += 1;
    totalSize += size;
  }

  let maxCount = 0;
  let maxAvgSize = 0;
  let activeSlots = 0;
  for (const cell of cellMap.values()) {
    cell.avgSize = cell.totalSize / cell.count;
    if (cell.count > maxCount) maxCount = cell.count;
    if (cell.avgSize > maxAvgSize) maxAvgSize = cell.avgSize;
    activeSlots += 1;
  }

  let peakHour = null;
  for (let hour = 0; hour < 24; hour += 1) {
    if (!peakHour || hourTotals[hour] > peakHour.count) peakHour = { hour, count: hourTotals[hour] };
  }

  const cells = [...cellMap.values()].sort((a, b) => (
    a.bucketStart - b.bucketStart || a.hour - b.hour
  ));
  const buckets = [...bucketMap.values()].sort((a, b) => a.start - b.start);

  return {
    cells,
    buckets,
    hours: HEATMAP_HOURS,
    hourTotals,
    maxCount,
    maxAvgSize,
    activeSlots,
    totalCommits: prepared.length,
    totalSize,
    avgCommitSize: prepared.length ? totalSize / prepared.length : 0,
    usesChurn,
    peakHour,
    bucketUnit: unit,
    minTime: Number.isFinite(minTime) ? minTime : null,
    maxTime: Number.isFinite(maxTime) ? maxTime : null,
  };
}
