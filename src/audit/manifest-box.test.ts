import { describe, expect, test } from 'bun:test';

import { DASHBOARD_COMPILED_CSS } from '../core/compiled-css.generated.ts';
import {
  buildImmediateQueuePullSnippet,
  IMMEDIATE_QUEUE_AND_RING_IDS,
  renderPullInManifestBox,
} from './html.ts';

describe('dashboard pull-in manifest box', () => {
  test('immediate queue contains the 12 queue accounts plus 5 syndicate ring peers', () => {
    expect(IMMEDIATE_QUEUE_AND_RING_IDS).toHaveLength(17);
    expect(IMMEDIATE_QUEUE_AND_RING_IDS[0]).toBe('EMM102');
    expect(IMMEDIATE_QUEUE_AND_RING_IDS[11]).toBe('RR930');
    expect(IMMEDIATE_QUEUE_AND_RING_IDS[12]).toBe('BREN1005');
    expect(IMMEDIATE_QUEUE_AND_RING_IDS[16]).toBe('CRNK85');
  });

  test('buildImmediateQueuePullSnippet carries window, focus ids and local ingest URL', () => {
    const snippet = buildImmediateQueuePullSnippet('2026-12-13T05:00:00Z', '2026-12-21T04:59:59Z');
    expect(snippet).toContain('partnerId: 118');
    expect(snippet).toContain("from: '2026-12-13T05:00:00Z'");
    expect(snippet).toContain("to: '2026-12-21T04:59:59Z'");
    expect(snippet).toContain('includeActivityLog: true');
    expect(snippet).toContain('includeSystemPlayers: true');
    expect(snippet).toContain(JSON.stringify(IMMEDIATE_QUEUE_AND_RING_IDS));
    expect(snippet).toContain("ingestUrl: 'http://127.0.0.1:8787/api/ingest/gslive-bundle'");
  });

  test('renders coverage badge classes and three copy-snippet buttons', () => {
    const empty = renderPullInManifestBox({
      bundles: 0,
      betLogs: 0,
      activityLogs: 0,
      fromIso: '2026-12-13T05:00:00Z',
      toIso: '2026-12-21T04:59:59Z',
      targetedSnippet: 'target "quoted"',
      fullSnippet: 'full-window',
    });
    expect(empty).toContain('id="pull-in-manifest"');
    expect(empty).toContain('coverage-badge is-empty');
    expect(empty).toContain('data-bundles="0"');
    expect(empty).toContain('data-betlogs="0"');
    expect(empty).toContain('data-activity="0"');
    expect(empty).toContain('data-copy-snippet="target &quot;quoted&quot;"');
    expect(empty).toContain('Copy Targeted Pull (10 Flagged)');
    expect(empty).toContain('Copy Immediate Queue + Rings Pull (17 Accounts)');
    expect(empty).toContain('Copy Full Window Pull');
    expect(empty).toContain('gsliveCollect');

    const ready = renderPullInManifestBox({
      bundles: 2,
      betLogs: 3,
      activityLogs: 0,
      fromIso: '2026-12-13T05:00:00Z',
      toIso: '2026-12-21T04:59:59Z',
      targetedSnippet: 'target',
      fullSnippet: 'full',
    });
    expect(ready).toContain('coverage-badge is-ready');
    expect(ready).toContain('2 bundles · 3 betLogs · 0 activity');
  });

  test('dashboard CSS ships manifest badge and primary-button styles', () => {
    expect(DASHBOARD_COMPILED_CSS).toContain('.coverage-badge');
    expect(DASHBOARD_COMPILED_CSS).toContain('.coverage-badge.is-ready');
    expect(DASHBOARD_COMPILED_CSS).toContain('.coverage-badge.is-empty');
    expect(DASHBOARD_COMPILED_CSS).toContain('.btn-manifest-primary');
  });
});
