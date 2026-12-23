import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';

import { htmlEscape, ppmTriggerPills, renderPpmTriggerLegend } from './html.ts';
import {
  countPpmQualificationChannels,
  isPpmQualificationChannel,
  parsePpmQualificationChannels,
  PPM_QUALIFICATION_CHANNEL_KEYS,
  PPM_QUALIFICATION_CHANNELS,
} from './ppm.ts';

describe('PPM qualification triggers single source of truth', () => {
  test('PPM_QUALIFICATION_CHANNEL_KEYS matches object keys and every tag emitted by ppm.ts', async () => {
    expect(Object.keys(PPM_QUALIFICATION_CHANNELS)).toEqual([...PPM_QUALIFICATION_CHANNEL_KEYS]);

    const ppmSource = await Bun.file(resolve(import.meta.dirname, 'ppm.ts')).text();
    const emitted = new Set<string>();
    for (const match of ppmSource.matchAll(/channels\.push\('([^']+)'\)/g)) {
      if (match[1]) emitted.add(match[1]);
    }
    if (ppmSource.includes("'syndicate_linked_peer'")) {
      emitted.add('syndicate_linked_peer');
    }

    expect([...emitted].sort()).toEqual([...PPM_QUALIFICATION_CHANNEL_KEYS].sort());
    for (const key of PPM_QUALIFICATION_CHANNEL_KEYS) {
      expect(isPpmQualificationChannel(key)).toBe(true);
      expect(PPM_QUALIFICATION_CHANNELS[key].label.length).toBeGreaterThan(0);
      expect(PPM_QUALIFICATION_CHANNELS[key].rule.length).toBeGreaterThan(0);
    }
    expect(isPpmQualificationChannel('unknown_tag')).toBe(false);
  });

  test('parsePpmQualificationChannels and countPpmQualificationChannels deduplicate per player', () => {
    expect(parsePpmQualificationChannels('')).toEqual([]);
    expect(parsePpmQualificationChannels('  stat_edge ; ev_hunter ,  | ')).toEqual([
      'stat_edge',
      'ev_hunter',
    ]);

    const counts = countPpmQualificationChannels([
      { qualificationChannels: 'stat_edge;stat_edge;ev_hunter' },
      { qualificationChannels: 'near_threshold_z;gslive_flagged_overlap' },
      { qualificationChannels: 'syndicate_linked_peer;custom_unknown' },
      { qualificationChannels: '' },
    ]);

    expect(counts).toEqual({
      stat_edge: 1,
      near_threshold_z: 1,
      low_leg_high_z: 0,
      high_persistent_profit: 0,
      ev_hunter: 1,
      gslive_flagged_overlap: 1,
      syndicate_linked_peer: 1,
    });
  });

  test('ppmTriggerPills renders exact labels and rule tooltips from PPM_QUALIFICATION_CHANNELS', () => {
    expect(ppmTriggerPills('')).toBe('<span class="muted">—</span>');

    const html = ppmTriggerPills(PPM_QUALIFICATION_CHANNEL_KEYS.join(';'));
    for (const tag of PPM_QUALIFICATION_CHANNEL_KEYS) {
      const meta = PPM_QUALIFICATION_CHANNELS[tag];
      const expectedTitle = htmlEscape(`${tag} (${meta.maxSeverity}): ${meta.rule}`);
      expect(html).toContain(
        `<span class="pill" title="${expectedTitle}">${htmlEscape(meta.label)}</span>`,
      );
    }

    const fallback = ppmTriggerPills('<custom>');
    expect(fallback).toBe('<span class="pill" title="&lt;custom&gt;">&lt;custom&gt;</span>');
  });

  test('renderPpmTriggerLegend renders every trigger with dynamic counts', () => {
    const html = renderPpmTriggerLegend([
      { qualificationChannels: 'stat_edge;ev_hunter' },
      { qualificationChannels: 'stat_edge;high_persistent_profit' },
      { qualificationChannels: 'syndicate_linked_peer' },
    ]);

    expect(html).toContain(
      `(6 rules / ${PPM_QUALIFICATION_CHANNEL_KEYS.length} tags — gsBuilder-only, not betting channels)`,
    );

    const expectedCounts: Record<string, number> = {
      stat_edge: 2,
      near_threshold_z: 0,
      low_leg_high_z: 0,
      high_persistent_profit: 1,
      ev_hunter: 1,
      gslive_flagged_overlap: 0,
      syndicate_linked_peer: 1,
    };

    for (const tag of PPM_QUALIFICATION_CHANNEL_KEYS) {
      const meta = PPM_QUALIFICATION_CHANNELS[tag];
      expect(html).toContain(`<code>${htmlEscape(tag)}</code>`);
      expect(html).toContain(`(${expectedCounts[tag]} · max ${meta.maxSeverity})`);
      expect(html).toContain(htmlEscape(meta.rule));
    }
  });
});
