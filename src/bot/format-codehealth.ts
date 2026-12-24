import {
  type CodebaseInsightsResult,
  INSIGHTS_SECTIONS,
  type InsightsSection,
  queryCodebaseInsightsSync,
} from '../audit/codebase-insights.ts';
import { escapeHtmlBasic as esc } from '../core/coerce.ts';
import { formatTelegramLatencyBlock } from '../core/diagnostics-telemetry-format.ts';
import type { TelemetrySnapshot } from '../core/diagnostics-telemetry.ts';
import {
  createEmptyTelemetrySnapshot,
  getRuntimeTelemetrySnapshot,
} from '../core/runtime-telemetry.ts';
import type { BotResponse } from './bot-types.ts';

export function handleCodehealthCommand(
  rawArg: string,
  snapshot?: TelemetrySnapshot | null,
): BotResponse {
  const head = rawArg.trim().toLowerCase().split(/\s+/)[0] ?? '';
  const matched = INSIGHTS_SECTIONS.find((s) => s === head);
  const badArg = Boolean(head) && !matched;
  const section: InsightsSection = matched ?? 'all';

  if (badArg) {
    return {
      parseMode: 'HTML',
      text:
        '⚙️ <b>Codebase Insights</b>\n' +
        'Usage: <code>/codehealth</code> [<code>branding</code>|<code>collisions</code>|<code>slow</code>|<code>deps</code>]\n' +
        'MCP/HTTP/CLI tool: <code>codebase_insights</code> · CLI: <code>bun run codehealth</code> · <code>bun run deps:audit</code>',
    };
  }

  const r = queryCodebaseInsightsSync({ section, maxFindings: 6 });
  return { parseMode: 'HTML', text: renderCodehealthHtml(r, snapshot) };
}

export function renderCodehealthHtml(
  r: CodebaseInsightsResult,
  snapshot?: TelemetrySnapshot | null,
): string {
  const s = r.summary;
  const lines: string[] = [
    `🧭 <b>Codebase Insights</b> (<code>${esc(r.section)}</code>)`,
    `🗺 Map sha256 <code>${esc(r.provenance.moduleMapSha256.slice(0, 12))}</code> · Bun <code>${esc(r.provenance.bunVersion)}</code>`,
    '',
    `🧬 <b>Conflicts</b>: exact-def <b>${s.exactDefinitionCollisions}</b> · multi-export <b>${s.multiExportedSymbols}</b> · near-name <b>${s.nearNamePairs}</b> · dup-helpers <b>${s.duplicatedHelperNames}</b>`,
    `🎨 <b>Branding</b>: BOT_* constant conflicts <b>${s.brandingConstantConflicts}</b> · brand-tag collisions <b>${s.brandTagCollisions}</b>`,
    `📦 <b>Deps</b>: errors <b>${s.depsErrors}</b> · warnings <b>${s.depsWarnings}</b> · ws <b>${s.depsWorkspaces}</b> · catalogs <b>${s.depsCatalogEntries}</b> · pkgs <b>${s.depsLockedPackages}</b>`,
  ];

  if (r.section === 'all' || r.section === 'branding') {
    lines.push('', '🎨 <b>Branding &amp; format drift</b>');
    if (r.branding.constantConflicts.length === 0) {
      lines.push('• No duplicate <code>BOT_*</code> profile constants across modules');
    }
    for (const c of r.branding.constantConflicts.slice(0, 4)) {
      lines.push(`• <b>${esc(c.name)}</b>: ${esc(c.files.join(', '))}`);
    }
    for (const h of r.branding.duplicatedFormatHelpers.slice(0, 4)) {
      lines.push(
        `• Formatter <code>${esc(h.helper)}</code> in <b>${h.count}</b> modules (audit rounding before merging)`,
      );
    }
  }

  if (r.section === 'all' || r.section === 'collisions') {
    lines.push('', '🧩 <b>Exact-name collisions (sample)</b>');
    if (r.collisions.exactDefinitions.length === 0) lines.push('• None');
    for (const c of r.collisions.exactDefinitions.slice(0, 6)) {
      lines.push(`• <code>${esc(c.name)}</code> — ${esc(c.locations.slice(0, 3).join(' | '))}`);
    }
    if (r.collisions.nearNames.length) {
      lines.push('Near-name pairs (singular/plural check):');
      for (const n of r.collisions.nearNames.slice(0, 3)) {
        lines.push(`• <code>${esc(n.a)}</code> ↔ <code>${esc(n.b)}</code>`);
      }
    }
  }

  if (r.section === 'all' || r.section === 'slow') {
    lines.push(
      '',
      `🐢 <b>Slow patterns</b>: serial-await candidates <b>${s.serialAwaitCandidates}</b> (intentional sequential <b>${s.intentionalSequentialLoops}</b>) · O(n²) includes <b>${s.linearIncludesFindings}</b> · sync-fs-in-bot <b>${s.blockingSyncFsFindings}</b>${s.cookieDomainMutations > 0 ? ` · cookie-domain <b>${s.cookieDomainMutations}</b>` : ''}`,
    );
    const nonIntentional = r.slowPatterns.findings.filter(
      (f) => f.rule !== 'intentional-sequential-await',
    );
    for (const f of nonIntentional.slice(0, 6)) {
      lines.push(`• [${esc(f.rule)}] <code>${esc(f.file)}:${f.line}</code>`);
    }
    lines.push(
      '<i>Send/update loops are intentionally sequential to preserve Telegram ordering.</i>',
    );
  }

  if (r.section === 'all' || r.section === 'deps') {
    lines.push('', '📦 <b>Dependencies (bun.lock / workspaces / catalogs)</b>');
    if (!r.deps.available) {
      lines.push('• No package.json or bun.lock found');
    } else if (r.deps.findings.length === 0) {
      lines.push('• Clean (no workspace, catalog, or lockfile findings)');
    } else {
      for (const f of r.deps.findings.slice(0, 6)) {
        lines.push(`• [${esc(f.severity)}:${esc(f.code)}] <code>${esc(f.target)}</code>`);
      }
    }
  }

  lines.push(
    '',
    formatTelegramLatencyBlock(
      snapshot ?? getRuntimeTelemetrySnapshot() ?? createEmptyTelemetrySnapshot(),
    ),
    '',
    `Filter: <code>/codehealth branding</code> · <code>collisions</code> · <code>slow</code> · <code>deps</code>`,
  );
  return lines.join('\n');
}
