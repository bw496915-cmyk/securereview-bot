import { describe, expect, test } from 'bun:test';

import { HAS_AUDIT_SNAPSHOT, loadTestStore } from '../test-support/test-store.ts';
import { routeBotMessage } from './audit-handlers.ts';

describe('Telegram command routing integration', () => {
  test.skipIf(!HAS_AUDIT_SNAPSHOT)(
    'canonicalizes aliases and exposes grouped help without changing command output',
    async () => {
      const store = await loadTestStore();
      const ctx = {};

      expect(routeBotMessage('/customer_audit', store, ctx).text).toBe(
        routeBotMessage('/customers', store, ctx).text,
      );
      expect(routeBotMessage('/f402', store, ctx).text).toBe(
        routeBotMessage('/fantasy402', store, ctx).text,
      );

      const help = routeBotMessage('/help', store, ctx);
      expect(help.text).toContain('Audit Command Groups');
      expect(help.text).toContain('/help customers');

      const groupHelp = routeBotMessage('/help customers', store, ctx);
      expect(groupHelp.text).toContain('/customers —');
      expect(groupHelp.text).toContain('/winners —');

      const commandHelp = routeBotMessage('/customers --help', store, ctx);
      expect(commandHelp.text).toContain('Usage:');
      expect(commandHelp.text).toContain('/customer_audit');

      const explicitCommandHelp = routeBotMessage('/help /customers', store, ctx);
      expect(explicitCommandHelp.text).toContain('Usage:');
      expect(explicitCommandHelp.text).toContain('/customers');
    },
  );
});
