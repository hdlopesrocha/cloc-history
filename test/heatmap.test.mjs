import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAlignedHeatmap,
  chooseBucketUnit,
  heatLevel,
} from '../src/utils/heatmap.js';

function localIso(year, monthIndex, day, hour, minute = 0) {
  return new Date(year, monthIndex, day, hour, minute, 0, 0).toISOString();
}

function makeCommit(overrides) {
  return {
    sha: 'a'.repeat(40),
    shortSha: 'aaaaaaaa',
    subject: 'feat: sample',
    totals: { code: 0, comment: 0, blank: 0, lines: 0, files: 0 },
    languages: [],
    ...overrides,
  };
}

test('aligned heatmap buckets commits by local hour and timeline bucket', () => {
  const commits = [
    makeCommit({
      sha: '1'.repeat(40),
      shortSha: '11111111',
      date: localIso(2025, 0, 5, 10, 15),
      subject: 'first morning commit',
      totals: { code: 100, comment: 0, blank: 0, lines: 100, files: 1 },
      changes: { added: 80, deleted: 20, filesChanged: 1 },
    }),
    makeCommit({
      sha: '2'.repeat(40),
      shortSha: '22222222',
      date: localIso(2025, 0, 5, 10, 45),
      subject: 'second morning commit',
      totals: { code: 160, comment: 0, blank: 0, lines: 160, files: 1 },
      changes: { added: 200, deleted: 100, filesChanged: 2 },
    }),
    makeCommit({
      sha: '3'.repeat(40),
      shortSha: '33333333',
      date: localIso(2025, 0, 5, 23, 5),
      subject: 'late commit',
      totals: { code: 161, comment: 0, blank: 0, lines: 161, files: 1 },
      changes: { added: 5, deleted: 5, filesChanged: 1 },
    }),
    makeCommit({
      sha: '4'.repeat(40),
      shortSha: '44444444',
      date: localIso(2025, 0, 20, 10, 30),
      subject: 'big later commit',
      totals: { code: 700, comment: 0, blank: 0, lines: 700, files: 4 },
      changes: { added: 600, deleted: 400, filesChanged: 5 },
    }),
  ];

  const heat = buildAlignedHeatmap(commits, { metric: 'code' });

  assert.equal(heat.bucketUnit, 'day');
  assert.equal(heat.totalCommits, 4);
  assert.equal(heat.buckets.length, 2);
  assert.equal(heat.activeSlots, 3);
  assert.equal(heat.usesChurn, true);
  assert.equal(heat.maxCount, 2);
  assert.equal(heat.maxAvgSize, 1000);
  assert.equal(heat.peakHour.hour, 10);
  assert.equal(heat.peakHour.count, 3);
  assert.equal(heat.totalSize, 1410);
  assert.equal(heat.avgCommitSize, 352.5);

  const morning = heat.cells.find((cell) => cell.hour === 10 && cell.bucketLabel === heat.buckets[0].label);
  assert.ok(morning);
  assert.equal(morning.count, 2);
  assert.equal(morning.totalSize, 400);
  assert.equal(morning.avgSize, 200);
  assert.equal(morning.added, 280);
  assert.equal(morning.deleted, 120);
  assert.equal(morning.hasChurn, true);
  assert.equal(morning.topCommit.shortSha, '22222222');
  assert.equal(morning.topCommit.subject, 'second morning commit');
});

test('aligned heatmap falls back to metric changes when churn is unavailable', () => {
  const commits = [
    makeCommit({
      date: localIso(2025, 4, 1, 9),
      totals: { code: 100, comment: 0, blank: 0, lines: 100, files: 1 },
    }),
    makeCommit({
      date: localIso(2025, 4, 1, 11),
      totals: { code: 160, comment: 0, blank: 0, lines: 160, files: 1 },
    }),
    makeCommit({
      date: localIso(2025, 4, 2, 9),
      totals: { code: 140, comment: 0, blank: 0, lines: 140, files: 1 },
    }),
  ];

  const heat = buildAlignedHeatmap(commits, { metric: 'code' });

  assert.equal(heat.usesChurn, false);
  assert.equal(heat.totalSize, 180);
  assert.equal(heat.avgCommitSize, 60);
  assert.equal(heat.maxAvgSize, 100);
  assert.equal(heat.cells.find((cell) => cell.hour === 9 && cell.bucketLabel === heat.buckets[0].label).avgSize, 100);
  assert.equal(heat.cells.find((cell) => cell.bucketLabel === heat.buckets[0].label && cell.hour === 11).avgSize, 60);
});

test('aligned heatmap ignores invalid dates and picks adaptive buckets', () => {
  const invalid = makeCommit({ date: 'not-a-date' });
  const valid = makeCommit({
    date: localIso(2025, 0, 5, 10),
    totals: { code: 10, comment: 0, blank: 0, lines: 10, files: 1 },
    changes: { added: 5, deleted: 0, filesChanged: 1 },
  });

  const heat = buildAlignedHeatmap([invalid, valid]);

  assert.equal(heat.totalCommits, 1);
  assert.equal(heat.cells.length, 1);
  assert.equal(chooseBucketUnit(10), 'day');
  assert.equal(chooseBucketUnit(46), 'week');
  assert.equal(chooseBucketUnit(301), 'week');
  assert.equal(chooseBucketUnit(3000), 'month');
  assert.equal(chooseBucketUnit(8000), 'quarter');
  assert.equal(chooseBucketUnit(20000), 'year');
});

test('heatmap count levels are logarithmic, bounded, and monotonic', () => {
  assert.equal(heatLevel(0, 10), 0);
  assert.equal(heatLevel(1, 1), 5);
  assert.equal(heatLevel(1, 100), 1);
  assert.equal(heatLevel(10, 100), 3);
  assert.equal(heatLevel(50, 100), 5);
  assert.equal(heatLevel(100, 100), 5);
  assert.equal(heatLevel(150, 100), 5);

  let previous = 0;
  for (const count of [0, 1, 2, 5, 10, 25, 50, 100]) {
    const level = heatLevel(count, 100);
    assert.ok(level >= previous);
    assert.ok(level >= 0 && level <= 5);
    previous = level;
  }
});
