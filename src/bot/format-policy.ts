import { AUDIT_POLICIES, type AuditPolicyOverrides } from '../audit/policy.ts';
import { queryAuditPolicy } from '../audit/audit-tools.ts';
import type { BotResponse, BotRouteContext } from './audit-handlers.ts';
import { handleCustomersCommand } from './format-customer-audit.ts';
import type { AuditBotStore } from './store.ts';

function esc(v: unknown): string {
  const s =
    typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v) : '';
  return s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

const PRESETS = ['balanced', 'conservative', 'aggressive'] as const;

function presetNavKeyboard(activeId?: string) {
  const row = PRESETS.map((id) => ({
    text: (id === activeId ? '• ' : '') + AUDIT_POLICIES[id].label.split(' ')[0],
    callback_data: 'policy:' + id,
  }));
  return [
    row,
    [
      { text: '⚖ Compare presets', callback_data: 'policy:compare' },
      {
        text: '🔝 High under policy',
        callback_data: 'policy:high ' + (activeId ?? 'conservative'),
      },
    ],
  ];
}

export function handlePolicyCommand(
  store: AuditBotStore,
  rawArg: string,
  _ctx: BotRouteContext = {},
): BotResponse {
  const trimmed = rawArg.trim();
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  const head = (tokens[0] ?? '').toLowerCase();

  if (head === 'compare' || head === 'presets') {
    const rows = PRESETS.map((id) => {
      const res = queryAuditPolicy(store, { profile: id, simulate: true });
      const p = AUDIT_POLICIES[id];
      const sim = res.simulation as { changedTiers: number } | null;
      return { p, changed: sim?.changedTiers ?? 0 };
    });
    const pre = [
      'Preset        High  Med  Watch  WagerSev   Slice  Changed',
      ...rows.map(
        ({ p, changed }) =>
          p.id.padEnd(13) +
          ' ' +
          String(p.tierCutoffs.high).padStart(4) +
          ' ' +
          String(p.tierCutoffs.medium).padStart(4) +
          ' ' +
          String(p.tierCutoffs.watch).padStart(5) +
          '  ' +
          p.wagerMinSeverity.padEnd(9) +
          ' ' +
          String(p.sliceMinCount).padStart(5) +
          '  ' +
          String(changed).padStart(7),
      ),
    ].join('\n');
    return {
      parseMode: 'HTML',
      text:
        '🎛 <b>Audit Policy Presets Compared</b>\n' +
        `Customers evaluated: <b>${store.customerAuditRows.length}</b> · policy cutoffs applied to auditScore\n<pre>${esc(pre)}</pre>` +
        'Explicit tool arguments always override policy defaults. Run triage directly with <code>/customers high policy=conservative</code>.',
      replyMarkup: { inline_keyboard: presetNavKeyboard() },
    };
  }

  if (
    head === 'high' &&
    tokens[1] &&
    PRESETS.includes(tokens[1].toLowerCase() as (typeof PRESETS)[number])
  ) {
    return handleCustomersCommand(store, 'high policy=' + tokens[1].toLowerCase(), _ctx);
  }

  // Optional custom overrides: /policy conservative high=70 conf=60
  const overrides: Record<string, number | string> = {};
  let baseProfile = 'balanced';
  for (const tok of tokens) {
    const eq = tok.indexOf('=');
    if (eq > 0) {
      const k = tok.slice(0, eq).toLowerCase();
      const val = tok.slice(eq + 1).trim();
      const numMap: Record<string, keyof AuditPolicyOverrides> = {
        high: 'tierHigh',
        medium: 'tierMedium',
        watch: 'tierWatch',
        conf: 'wagerMinConfidence',
        slicemin: 'sliceMinCount',
        winmin: 'winnerMinCount',
      };
      if (k === 'sev' || k === 'severity') overrides.wagerMinSeverity = val.toLowerCase();
      else {
        const key = numMap[k];
        if (key) overrides[key] = Number(val);
      }
    } else if (PRESETS.includes(tok.toLowerCase() as (typeof PRESETS)[number])) {
      baseProfile = tok.toLowerCase();
    } else if (
      head &&
      !tokens[0]!.includes('=') &&
      !PRESETS.includes(head as (typeof PRESETS)[number])
    ) {
      // Unknown positional profile — handled via queryAuditPolicy validation below for friendly message
      if (tok === tokens[0]) baseProfile = tok;
    }
  }

  let res: Record<string, unknown>;
  try {
    res = queryAuditPolicy(store, { profile: baseProfile, overrides, simulate: true });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      parseMode: 'HTML',
      text:
        '🎛 <b>Policy input error</b>\n<code>' +
        esc(msg) +
        '</code>\n\nPresets: <code>balanced</code>, <code>conservative</code>, <code>aggressive</code>. Try <code>/policy conservative</code> or <code>/policy balanced high=70</code>.',
      replyMarkup: { inline_keyboard: presetNavKeyboard() },
    };
  }

  const p = res.policy as {
    id: string;
    label: string;
    tierCutoffs: { high: number; medium: number; watch: number };
    wagerMinSeverity: string;
    wagerMinConfidence: number;
    sliceMinCount: number;
    winnerMinCount: number;
  };
  const sim = res.simulation as {
    evaluatedRows: number;
    changedTiers: number;
    transitions: Record<string, number>;
  } | null;
  const transLines = sim
    ? Object.entries(sim.transitions)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 6)
        .map(([k, count]) => `• <code>${esc(k)}</code>: <b>${count}</b>`)
    : [];

  const lines = [
    `🎛 <b>Audit Policy · ${esc(p.label)}</b>`,
    `• Cutoffs: high <b>≥${p.tierCutoffs.high}</b> · medium <b>≥${p.tierCutoffs.medium}</b> · watch <b>≥${p.tierCutoffs.watch}</b>`,
    `• Signal defaults: minSeverity <b>${esc(p.wagerMinSeverity)}</b> · minConfidence <b>${p.wagerMinConfidence}</b>`,
    `• Sample defaults: slice minCount <b>${p.sliceMinCount}</b> · winner minCount <b>${p.winnerMinCount}</b>`,
  ];
  if (sim) {
    lines.push(
      `• Simulation over <b>${sim.evaluatedRows}</b> customers: <b>${sim.changedTiers}</b> change triage tier vs baseline`,
      ...transLines,
    );
  }
  lines.push(
    '',
    'Run customer triage under a preset: <code>/customers high policy=conservative</code> or <code>/customers policy=aggressive</code>.',
    '<i>Tiers are manual-review triage priorities, never proof of wrongdoing.</i>',
  );

  return {
    parseMode: 'HTML',
    text: lines.join('\n'),
    replyMarkup: {
      inline_keyboard: presetNavKeyboard(p.id === 'custom' ? undefined : p.id),
    },
  };
}
