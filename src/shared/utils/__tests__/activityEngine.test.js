import { describe, expect, test } from 'vitest';

import { buildHeatmapBuckets, buildOverlapBuckets } from '../activityEngine.js';

const HOUR = 60 * 60 * 1000;
const sum = (buckets) => buckets.reduce((total, minutes) => total + minutes, 0);

describe('activity sessions longer than 8 hours', () => {
    const start = new Date(2026, 11, 1, 8, 0, 0).getTime();
    const windowStart = start - 24 * HOUR;
    const now = start + 48 * HOUR;

    test('the heatmap counts the whole session', () => {
        const buckets = buildHeatmapBuckets([{ start, end: start + 12 * HOUR }], windowStart, now);
        expect(sum(buckets)).toBe(12 * 60);
    });

    test('the overlap counts the whole shared time', () => {
        const self = [{ start, end: start + 12 * HOUR }];
        const friend = [{ start: start + 2 * HOUR, end: start + 14 * HOUR }];
        expect(sum(buildOverlapBuckets(self, friend, windowStart, now))).toBe(10 * 60);
    });

    test('a session is still cut at now', () => {
        const buckets = buildHeatmapBuckets([{ start, end: start + 12 * HOUR }], windowStart, start + 10 * HOUR);
        expect(sum(buckets)).toBe(10 * 60);
    });
});
