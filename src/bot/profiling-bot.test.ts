import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { routeBotMessage } from './audit-handlers.ts';
import { loadAuditBotStore } from './store.ts';

const LATEST_DIR = join(process.cwd(), 'reports', 'audit', 'latest');

describe('cross-domain profiling bot commands', () => {
  test('renders /slices, /profile, and profiling exports from materialized reports', async () => {
    const store = await loadAuditBotStore(LATEST_DIR);
    expect(store.playerProfiles?.length ?? 0).toBeGreaterThan(0);

    const slices = routeBotMessage('/slices market_period', store);
    expect(slices.parseMode).toBe('HTML');
    expect(slices.text).toContain('Cross-Domain Slice Analytics');
    expect(slices.replyMarkup?.inline_keyboard.length).toBeGreaterThan(0);

    const profile = routeBotMessage('/profile TOWN111', store);
    expect(profile.text).toContain('Canonical Cross-Domain Profile');

    const multi = routeBotMessage('/profile multi', store);
    expect(multi.text).toContain('Multi-Domain');

    const csvExport = routeBotMessage('/export slice-breakdowns', store);
    expect(JSON.stringify(csvExport.documents ?? csvExport.text)).toContain('slice_breakdowns');
  });
});
