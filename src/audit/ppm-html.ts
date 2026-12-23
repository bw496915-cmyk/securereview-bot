import { AUDIT_DOMAINS, managerToolsBetHistoryUrl } from './domains.ts';
import { round } from './math.ts';
import type {
  PpmCoBetChainRow,
  PpmCoBetLinkRow,
  PpmCoBetPlayRow,
  PpmLegEvidenceRow,
  PpmOddsBucketRow,
  PpmPlayerScoreRow,
  PpmReport,
} from './ppm.ts';
import { htmlEscape, safeFileName } from './html.ts';

const USD_INT_FMT = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 0,
});
const NUM_FMT_CACHE = new Map<number, Intl.NumberFormat>();

function getNumFormatter(digits: number): Intl.NumberFormat {
  let fmt = NUM_FMT_CACHE.get(digits);
  if (!fmt) {
    fmt = new Intl.NumberFormat('en-US', {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
    NUM_FMT_CACHE.set(digits, fmt);
  }
  return fmt;
}

function money(value: number): string {
  return USD_INT_FMT.format(value);
}

function moneySigned(value: number): string {
  if (value > 0) return '+' + money(value);
  return money(value);
}

function percent(value: number): string {
  return round(value * 100, 1) + '%';
}

function num(value: number, digits = 2): string {
  const rounded = round(value, digits);
  if (digits === 0 && Number.isFinite(rounded)) {
    return (rounded === 0 ? 0 : rounded).toLocaleString('en-US');
  }
  return getNumFormatter(digits).format(rounded);
}

function severityBadge(severity: string): string {
  const safe = htmlEscape(severity || 'none');
  const cls =
    severity === 'high'
      ? 'badge badge-high'
      : severity === 'medium'
        ? 'badge badge-med'
        : severity === 'low'
          ? 'badge badge-low'
          : severity === 'watch'
            ? 'badge badge-watch'
            : 'badge badge-none';
  return '<span class="' + cls + '">' + safe + '</span>';
}

function flagPills(flags: string): string {
  if (!flags.trim()) return '<span class="muted">—</span>';
  return flags
    .split(/[,;|]+/)
    .map((f) => f.trim())
    .filter(Boolean)
    .map((f) => {
      const warn =
        f === 'single_win_dependent' ||
        f === 'positive_ev_hunter' ||
        f === 'same_agent_flagged_peer' ||
        f === 'cross_platform_winner';
      return '<span class="pill' + (warn ? ' pill-warn' : '') + '">' + htmlEscape(f) + '</span>';
    })
    .join(' ');
}

function miniBar(ratio: number, tone: 'accent' | 'warn' | 'pos' | 'neg' = 'accent'): string {
  const pct = Math.max(0, Math.min(100, round(ratio * 100, 1)));
  return (
    '<div class="minibar-wrap"><div class="minibar">' +
    '<div class="minibar-fill minibar-' +
    tone +
    '" style="width:' +
    pct +
    '%"></div></div><span class="minibar-label">' +
    pct +
    '%</span></div>'
  );
}

function renderSparklineSvg(legs: readonly PpmLegEvidenceRow[]): string {
  if (legs.length < 2) return '';
  let running = 0;
  const pts: number[] = [0];
  for (const leg of legs) {
    running += leg.result;
    pts.push(running);
  }
  const minY = Math.min(...pts);
  const maxY = Math.max(...pts);
  const span = Math.max(maxY - minY, 1);
  const w = 220;
  const h = 44;
  const pad = 4;
  const sx = (i: number) => pad + (i / Math.max(pts.length - 1, 1)) * (w - pad * 2);
  const sy = (v: number) => pad + ((maxY - v) / span) * (h - pad * 2);
  const zeroY = sy(0);
  const path = pts
    .map((v, i) => (i === 0 ? 'M' : 'L') + round(sx(i), 1) + ',' + round(sy(v), 1))
    .join(' ');
  const area =
    path +
    ' L' +
    round(sx(pts.length - 1), 1) +
    ',' +
    round(zeroY, 1) +
    ' L' +
    round(sx(0), 1) +
    ',' +
    round(zeroY, 1) +
    ' Z';
  const stroke = running >= 0 ? '#34d399' : '#f87171';
  const fill = running >= 0 ? 'rgba(52,211,153,0.16)' : 'rgba(248,113,113,0.16)';
  return (
    '<svg viewBox="0 0 ' +
    w +
    ' ' +
    h +
    '" class="spark-svg" aria-hidden="true">' +
    '<line x1="' +
    pad +
    '" y1="' +
    round(zeroY, 1) +
    '" x2="' +
    (w - pad) +
    '" y2="' +
    round(zeroY, 1) +
    '" stroke="#2b3344" stroke-dasharray="3 3"/>' +
    '<path d="' +
    area +
    '" fill="' +
    fill +
    '"/>' +
    '<path d="' +
    path +
    '" fill="none" stroke="' +
    stroke +
    '" stroke-width="1.8" stroke-linejoin="round"/>' +
    '</svg>'
  );
}

function renderDualCurveSvg(legs: readonly PpmLegEvidenceRow[]): string {
  if (legs.length < 2) {
    return '<div class="chart-card"><h3>Cumulative Profit vs. Bookmaker EV</h3><p class="muted">Not enough legs to plot a curve.</p></div>';
  }
  const points: Array<{ y: number; ev: number; delta: number; date: string; ticket: string }> = [];
  let running = 0;
  let runningEv = 0;
  let maxDelta = Number.NEGATIVE_INFINITY;
  let maxIdx = 0;
  for (let i = 0; i < legs.length; i += 1) {
    const leg = legs[i]!;
    running += leg.result;
    runningEv += leg.ev;
    if (leg.result > maxDelta) {
      maxDelta = leg.result;
      maxIdx = i;
    }
    points.push({
      y: running,
      ev: runningEv,
      delta: leg.result,
      date: leg.betTimeIso.slice(0, 10),
      ticket: leg.ticket,
    });
  }
  const allVals = [0, ...points.flatMap((p) => [p.y, p.ev])];
  const minY = Math.min(...allVals);
  const maxY = Math.max(...allVals);
  const spanY = Math.max(maxY - minY, 1);
  const w = 720;
  const h = 230;
  const padL = 58;
  const padR = 16;
  const padT = 18;
  const padB = 28;
  const sx = (i: number) => padL + (i / Math.max(points.length - 1, 1)) * (w - padL - padR);
  const sy = (v: number) => padT + ((maxY - v) / spanY) * (h - padT - padB);
  const zeroY = sy(0);

  const linePath = points
    .map((p, i) => (i === 0 ? 'M' : 'L') + round(sx(i), 1) + ',' + round(sy(p.y), 1))
    .join(' ');
  const evPath = points
    .map((p, i) => (i === 0 ? 'M' : 'L') + round(sx(i), 1) + ',' + round(sy(p.ev), 1))
    .join(' ');
  const areaPath =
    linePath +
    ' L' +
    round(sx(points.length - 1), 1) +
    ',' +
    round(zeroY, 1) +
    ' L' +
    round(sx(0), 1) +
    ',' +
    round(zeroY, 1) +
    ' Z';
  const peak = points[maxIdx]!;
  const last = points[points.length - 1]!;
  const pos = last.y >= 0;

  return (
    '<div class="chart-card">' +
    '<div class="chart-head"><h3>Cumulative gsBuilder Profit vs. Bookmaker EV (' +
    points.length +
    ' legs)</h3>' +
    '<div class="legend"><span class="dot dot-ex"></span>Actual ' +
    htmlEscape(moneySigned(last.y)) +
    ' <span class="dot dot-warn"></span>Book EV ' +
    htmlEscape(moneySigned(last.ev)) +
    '</div></div>' +
    '<svg viewBox="0 0 ' +
    w +
    ' ' +
    h +
    '" class="svg-chart" role="img" aria-label="Cumulative gsBuilder profit vs EV">' +
    '<line x1="' +
    padL +
    '" y1="' +
    round(zeroY, 1) +
    '" x2="' +
    (w - padR) +
    '" y2="' +
    round(zeroY, 1) +
    '" stroke="#3b4252" stroke-dasharray="4 4"/>' +
    '<text x="' +
    (padL - 6) +
    '" y="' +
    round(padT + 4, 1) +
    '" text-anchor="end" fill="#98a2b3" font-size="10">' +
    htmlEscape(money(maxY)) +
    '</text>' +
    '<text x="' +
    (padL - 6) +
    '" y="' +
    round(zeroY + 3, 1) +
    '" text-anchor="end" fill="#98a2b3" font-size="10">$0</text>' +
    (minY < 0
      ? '<text x="' +
        (padL - 6) +
        '" y="' +
        round(h - padB, 1) +
        '" text-anchor="end" fill="#98a2b3" font-size="10">' +
        htmlEscape(money(minY)) +
        '</text>'
      : '') +
    '<path d="' +
    areaPath +
    '" fill="' +
    (pos ? 'rgba(52,211,153,0.14)' : 'rgba(248,113,113,0.14)') +
    '"/>' +
    '<path d="' +
    evPath +
    '" fill="none" stroke="#fbbf24" stroke-width="1.6" stroke-dasharray="5 3"/>' +
    '<path d="' +
    linePath +
    '" fill="none" stroke="' +
    (pos ? '#34d399' : '#f87171') +
    '" stroke-width="2.2" stroke-linejoin="round"/>' +
    '<circle cx="' +
    round(sx(maxIdx), 1) +
    '" cy="' +
    round(sy(peak.y), 1) +
    '" r="4.5" fill="#fbbf24" stroke="#0d1015" stroke-width="1.5">' +
    '<title>Largest win ' +
    htmlEscape(money(maxDelta)) +
    ' on ' +
    htmlEscape(peak.date) +
    ' (ticket ' +
    htmlEscape(peak.ticket) +
    ')</title></circle>' +
    '<text x="' +
    padL +
    '" y="' +
    (h - 8) +
    '" fill="#6e788a" font-size="10">' +
    htmlEscape(points[0]!.date) +
    '</text>' +
    '<text x="' +
    (w - padR) +
    '" y="' +
    (h - 8) +
    '" text-anchor="end" fill="#6e788a" font-size="10">' +
    htmlEscape(last.date) +
    '</text>' +
    '</svg></div>'
  );
}

function renderBarCard(
  title: string,
  items: readonly { label: string; value: number; display: string; tone: string }[],
): string {
  if (!items.length)
    return (
      '<div class="chart-card"><h3>' +
      htmlEscape(title) +
      '</h3><p class="muted">No data.</p></div>'
    );
  const maxVal = Math.max(...items.map((i) => Math.abs(i.value)), 1);
  const rows = items
    .map((item) => {
      const pct = Math.max(2, round((Math.abs(item.value) / maxVal) * 100, 1));
      return (
        '<div class="hbar-row">' +
        '<div class="hbar-label" title="' +
        htmlEscape(item.label) +
        '">' +
        htmlEscape(item.label) +
        '</div>' +
        '<div class="hbar-track"><div class="hbar-fill hbar-' +
        item.tone +
        '" style="width:' +
        pct +
        '%"></div></div>' +
        '<div class="hbar-val">' +
        htmlEscape(item.display) +
        '</div>' +
        '</div>'
      );
    })
    .join('');
  return (
    '<div class="chart-card"><h3>' +
    htmlEscape(title) +
    '</h3><div class="hbar-list">' +
    rows +
    '</div></div>'
  );
}

function renderBreakdownCard(
  title: string,
  legs: readonly PpmLegEvidenceRow[],
  keyFn: (leg: PpmLegEvidenceRow) => string,
): string {
  const map = new Map<string, { legs: number; wins: number; profit: number; risk: number }>();
  for (const leg of legs) {
    const key = keyFn(leg) || 'UNKNOWN';
    const cur = map.get(key) ?? { legs: 0, wins: 0, profit: 0, risk: 0 };
    cur.legs += 1;
    if (leg.won) cur.wins += 1;
    cur.profit += leg.result;
    cur.risk += leg.risk;
    map.set(key, cur);
  }
  const items = [...map.entries()]
    .sort((a, b) => b[1].profit - a[1].profit || b[1].legs - a[1].legs)
    .slice(0, 8)
    .map(([label, e]) => ({
      label: label + ' (' + e.wins + '/' + e.legs + ')',
      value: e.profit,
      display: moneySigned(e.profit) + ' · ' + percent(e.risk > 0 ? e.profit / e.risk : 0),
      tone: e.profit >= 0 ? 'pos' : 'neg',
    }));
  return renderBarCard(title, items);
}

function renderKvCard(
  title: string,
  rows: readonly { label: string; html: string }[],
  id?: string,
): string {
  const items = rows
    .map(
      (r) =>
        '<div class="kv-row"><div class="kv-label">' +
        htmlEscape(r.label) +
        '</div><div class="kv-val">' +
        r.html +
        '</div></div>',
    )
    .join('');
  return (
    '<div class="kv-card"' +
    (id ? ' id="' + htmlEscape(id) + '"' : '') +
    '><h3>' +
    htmlEscape(title) +
    '</h3><div class="kv-list">' +
    items +
    '</div></div>'
  );
}

const PPM_CSS = `
:root{--bg:#0d1015;--surface:#141820;--surface-2:#1a202b;--border:#252c3a;--text:#e9edf5;--muted:#8f9bb0;--accent:#60a5fa;--pos:#34d399;--neg:#f87171;--warn:#fbbf24;--watch:#a78bfa}
*{box-sizing:border-box}html{scroll-behavior:smooth}
body{font-family:Inter,system-ui,-apple-system,Segoe UI,Roboto,sans-serif;margin:0;background:var(--bg);color:var(--text);font-size:14px;line-height:1.45}
a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}
.topbar{position:sticky;top:0;z-index:20;background:rgba(13,16,21,0.92);backdrop-filter:blur(10px);border-bottom:1px solid var(--border)}
.topbar-inner{max-width:1520px;margin:0 auto;padding:10px 28px;display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap}
.brand{font-weight:700;font-size:14px;color:var(--text);display:flex;align-items:center;gap:8px}
.brand-dot{width:8px;height:8px;border-radius:50%;background:var(--watch);display:inline-block}
.nav-links{display:flex;gap:14px;flex-wrap:wrap;font-size:13px}
.nav-links a{color:var(--muted);padding:4px 6px;border-radius:6px}.nav-links a:hover{color:var(--text);background:var(--surface-2);text-decoration:none}
.pager{display:flex;gap:8px}
.pager a{background:var(--surface-2);border:1px solid var(--border);color:var(--text);padding:4px 10px;border-radius:6px;font-size:12px}
.pager a:hover{border-color:var(--accent);text-decoration:none}
main{max-width:1520px;margin:0 auto;padding:24px 28px 48px}
.hero{margin-bottom:18px}
h1{font-size:26px;font-weight:700;margin:0 0 6px;letter-spacing:-0.015em;display:flex;align-items:center;gap:10px;flex-wrap:wrap}
h2{font-size:18px;font-weight:650;margin:0 0 12px}
h3{font-size:14px;font-weight:600;margin:0 0 12px;color:var(--text)}
.muted{color:var(--muted)}.subhead{font-size:13px;color:var(--muted);margin:0}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;margin:18px 0 22px}
.card{background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:14px 16px;position:relative;overflow:hidden}
.card::before{content:"";position:absolute;top:0;left:0;right:0;height:2px;background:var(--border)}
.card.card-accent::before{background:var(--accent)}.card.card-pos::before{background:var(--pos)}.card.card-warn::before{background:var(--warn)}.card.card-neg::before{background:var(--neg)}.card.card-watch::before{background:var(--watch)}
.card-label{font-size:12px;color:var(--muted);font-weight:500}
.card b{display:block;font-size:23px;font-weight:700;margin-top:4px;font-variant-numeric:tabular-nums}
.card-sub{display:block;font-size:11px;color:var(--muted);margin-top:4px}
.spotlight-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:14px;margin:14px 0 24px}
.spot-card{background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:16px;display:flex;flex-direction:column;gap:10px;transition:border-color .15s}
.spot-card:hover{border-color:var(--accent)}
.spot-head{display:flex;justify-content:space-between;align-items:flex-start;gap:8px}
.spot-title{font-size:16px;font-weight:700;display:flex;align-items:center;gap:8px}
.spot-meta{font-size:12px;color:var(--muted)}
.spot-kpis{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;background:var(--surface-2);border-radius:8px;padding:9px 10px;font-variant-numeric:tabular-nums}
.spot-kpi span{display:block;font-size:10.5px;color:var(--muted)}
.spot-kpi b{font-size:13.5px}
.spark-svg{width:100%;height:44px;display:block}
.spot-foot{display:flex;justify-content:space-between;align-items:center;gap:8px;padding-top:8px;border-top:1px solid var(--border);font-size:12px}
.spot-cta{background:rgba(96,165,250,0.14);border:1px solid rgba(96,165,250,0.35);color:#93c5fd;padding:4px 10px;border-radius:6px;font-size:12px;font-weight:600}
.spot-cta:hover{background:rgba(96,165,250,0.24);text-decoration:none}
.grid-2{display:grid;grid-template-columns:repeat(auto-fit,minmax(360px,1fr));gap:16px;margin:16px 0 24px}
.grid-4{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:14px;margin:14px 0 20px}
.chart-card,.kv-card{background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:16px 18px}
.chart-head{display:flex;justify-content:space-between;align-items:baseline;gap:12px;flex-wrap:wrap;margin-bottom:12px}
.legend{display:flex;gap:12px;font-size:11px;color:var(--muted);align-items:center}
.dot{display:inline-block;width:8px;height:8px;border-radius:2px;margin-right:4px}
.dot-total{background:#60a5fa}.dot-ex{background:#34d399}.dot-warn{background:#fbbf24}
.kv-list{display:flex;flex-direction:column;gap:8px}
.kv-row{display:flex;justify-content:space-between;align-items:flex-start;gap:14px;padding-bottom:7px;border-bottom:1px solid rgba(37,44,58,0.65);font-size:12.5px}
.kv-row:last-child{border-bottom:none;padding-bottom:0}
.kv-label{color:var(--muted);white-space:nowrap}
.kv-val{text-align:right;font-variant-numeric:tabular-nums;word-break:break-word}
.hbar-list{display:flex;flex-direction:column;gap:9px}
.hbar-row{display:grid;grid-template-columns:minmax(130px,220px) 1fr auto;gap:10px;align-items:center;font-size:12px}
.hbar-label{color:var(--text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.hbar-track{height:10px;background:var(--surface-2);border-radius:999px;overflow:hidden}
.hbar-fill{height:100%;border-radius:999px}
.hbar-accent{background:var(--accent)}.hbar-pos{background:var(--pos)}.hbar-neg{background:var(--neg)}.hbar-warn{background:var(--warn)}
.hbar-val{font-variant-numeric:tabular-nums;color:var(--muted);white-space:nowrap}
.cmp-list{display:flex;flex-direction:column;gap:10px}
.cmp-row{display:grid;grid-template-columns:minmax(140px,190px) 1fr;gap:12px;align-items:center;font-size:12px}
.cmp-name{display:flex;align-items:center;gap:6px;white-space:nowrap;overflow:hidden}
.cmp-bars{display:flex;flex-direction:column;gap:4px}
.cmp-track{display:flex;align-items:center;gap:8px;height:12px}
.cmp-fill{height:10px;border-radius:3px;min-width:2px}
.cmp-total{background:var(--accent)}.cmp-ex{background:var(--pos)}.cmp-warn{background:var(--warn)}.cmp-neg{background:var(--neg)}
.cmp-txt{font-size:11px;color:var(--muted);font-variant-numeric:tabular-nums;white-space:nowrap}
.svg-chart{width:100%;height:auto;display:block}
section{margin:28px 0;scroll-margin-top:64px}
.toolbar{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:10px 0}
.search-input{background:var(--surface);border:1px solid var(--border);color:var(--text);padding:7px 11px;border-radius:8px;font-size:13px;min-width:220px;outline:none}
.search-input:focus{border-color:var(--accent)}
.filter-group{display:flex;gap:6px;flex-wrap:wrap}
.filter-btn{background:var(--surface);border:1px solid var(--border);color:var(--muted);padding:5px 10px;border-radius:999px;font-size:12px;cursor:pointer}
.filter-btn:hover{color:var(--text);border-color:#3a455a}
.filter-btn.active{background:rgba(96,165,250,0.16);border-color:var(--accent);color:var(--accent);font-weight:600}
.export-btn{background:var(--surface-2);border:1px solid var(--border);color:var(--text);padding:6px 11px;border-radius:8px;font-size:12px;cursor:pointer}
.export-btn:hover{border-color:var(--accent);color:var(--accent)}
.row-count{margin-left:auto;font-size:12px;font-variant-numeric:tabular-nums}
.table-wrap{overflow-x:auto;background:var(--surface);border:1px solid var(--border);border-radius:12px}
table{width:100%;border-collapse:collapse;font-size:12.5px}
th,td{padding:8px 11px;border-bottom:1px solid var(--border);text-align:left;vertical-align:middle}
tr:last-child td{border-bottom:none}tbody tr:hover{background:rgba(255,255,255,0.025)}
th{color:var(--muted);font-weight:600;background:var(--surface-2);position:sticky;top:0;white-space:nowrap;user-select:none}
th.sortable{cursor:pointer}th.sortable:hover{color:var(--text)}th .sort-ind{margin-left:4px;font-size:10px;color:var(--accent)}
th.num,td.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.pos{color:var(--pos);font-weight:600}.neg{color:var(--neg);font-weight:600}.z-high{color:#fda4af;font-weight:700}.z-med{color:var(--warn);font-weight:600}
.badge{display:inline-block;padding:2px 7px;border-radius:999px;font-size:11px;font-weight:600;text-transform:lowercase;white-space:nowrap}
.badge-high{background:rgba(248,113,113,0.18);color:#fca5a5;border:1px solid rgba(248,113,113,0.35)}
.badge-med{background:rgba(251,191,36,0.16);color:#fcd34d;border:1px solid rgba(251,191,36,0.35)}
.badge-low{background:rgba(96,165,250,0.16);color:#93c5fd;border:1px solid rgba(96,165,250,0.35)}
.badge-watch{background:rgba(167,139,250,0.16);color:#c4b5fd;border:1px solid rgba(167,139,250,0.35)}
.badge-none{background:rgba(143,155,176,0.12);color:var(--muted);border:1px solid var(--border)}
.pill{display:inline-block;padding:1px 6px;border-radius:4px;font-size:10.5px;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;background:var(--surface-2);color:#cbd5e1;border:1px solid var(--border);margin:1px 2px 1px 0;white-space:nowrap}
.pill-warn{background:rgba(251,191,36,0.12);color:#fcd34d;border-color:rgba(251,191,36,0.35)}
.player-link{font-weight:600;font-variant-numeric:tabular-nums}
.minibar-wrap{display:flex;align-items:center;gap:6px;justify-content:flex-end}
.minibar{width:54px;height:6px;background:var(--surface-2);border-radius:999px;overflow:hidden}
.minibar-fill{height:100%;border-radius:999px}.minibar-accent{background:var(--accent)}.minibar-warn{background:var(--warn)}.minibar-pos{background:var(--pos)}.minibar-neg{background:var(--neg)}
.minibar-label{font-size:11px;color:var(--muted);min-width:36px;text-align:right;font-variant-numeric:tabular-nums}
.wl-strip{display:flex;flex-wrap:wrap;gap:4px}
.wl-pip{width:22px;height:22px;border-radius:5px;display:inline-flex;align-items:center;justify-content:center;font-size:10.5px;font-weight:700;cursor:default}
.wl-win{background:rgba(52,211,153,0.18);color:#6ee7b7;border:1px solid rgba(52,211,153,0.35)}
.wl-loss{background:rgba(248,113,113,0.16);color:#fca5a5;border:1px solid rgba(248,113,113,0.35)}
.ev-summary{display:flex;gap:16px;flex-wrap:wrap;align-items:center;background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:10px 14px;margin:10px 0;font-size:12.5px;font-variant-numeric:tabular-nums}
.ev-summary span{color:var(--muted)}.ev-summary b{color:var(--text)}
.copy-id{cursor:pointer;border-bottom:1px dotted rgba(143,155,176,0.45)}.copy-id:hover{color:var(--accent);border-color:var(--accent)}.copy-id.copied{color:var(--pos);border-color:var(--pos)}
.mt-link{display:inline-block;font-size:10.5px;padding:1px 5px;border-radius:4px;border:1px solid rgba(167,139,250,0.35);background:rgba(167,139,250,0.12);color:#c4b5fd;margin-left:5px;white-space:nowrap;vertical-align:middle}
.mt-link:hover{background:rgba(167,139,250,0.24);text-decoration:none}
.ring-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:12px;margin:14px 0 22px}
.ring-card{background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:14px 16px}
.ring-head{display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;font-size:13px}
.ring-members{display:flex;flex-direction:column;gap:6px}
.ring-member{display:flex;align-items:center;gap:8px;font-size:12.5px}
.ring-profit{margin-left:auto;font-variant-numeric:tabular-nums;font-weight:600}
.ring-foot{margin-top:10px;padding-top:8px;border-top:1px solid var(--border);font-size:12px;display:flex;justify-content:space-between;gap:8px}
code{background:var(--surface-2);padding:2px 6px;border-radius:4px;font-size:12px}
`;

const PPM_JS = `
(() => {
  const getVal = (tr, idx, type) => {
    const td = tr.children[idx];
    if (!td) return type === 'num' ? -Infinity : '';
    const raw = td.getAttribute('data-sort') ?? td.textContent ?? '';
    if (type === 'num') {
      const n = Number(raw.replace(/[$,%+\\s,]/g, ''));
      return Number.isFinite(n) ? n : -Infinity;
    }
    return raw.toLowerCase();
  };
  document.querySelectorAll('table[data-table] th.sortable').forEach((th) => {
    th.addEventListener('click', () => {
      const table = th.closest('table');
      if (!table || !table.tBodies[0]) return;
      const idx = Number(th.getAttribute('data-col'));
      const type = th.getAttribute('data-type') || 'text';
      const dir = th.getAttribute('data-dir') === 'desc' ? 'asc' : 'desc';
      table.querySelectorAll('th.sortable').forEach((o) => {
        o.removeAttribute('data-dir');
        const ind = o.querySelector('.sort-ind');
        if (ind) ind.textContent = '';
      });
      th.setAttribute('data-dir', dir);
      const ind = th.querySelector('.sort-ind');
      if (ind) ind.textContent = dir === 'asc' ? '▲' : '▼';
      const rows = Array.from(table.tBodies[0].rows);
      rows.sort((a, b) => {
        const va = getVal(a, idx, type);
        const vb = getVal(b, idx, type);
        return va < vb ? (dir === 'asc' ? -1 : 1) : va > vb ? (dir === 'asc' ? 1 : -1) : 0;
      });
      rows.forEach((r) => table.tBodies[0].appendChild(r));
    });
  });
  const updateSummary = (tableId) => {
    const strip = document.querySelector('[data-ev-summary-for="' + tableId + '"]');
    const table = document.getElementById(tableId);
    if (!strip || !table || !table.tBodies[0]) return;
    let count = 0, wins = 0, risk = 0, profit = 0, evSum = 0;
    for (const row of table.tBodies[0].rows) {
      if (row.style.display === 'none') continue;
      count += 1;
      if (row.getAttribute('data-outcome') === 'win') wins += 1;
      risk += Number(row.getAttribute('data-bet') || 0);
      profit += Number(row.getAttribute('data-result') || 0);
      evSum += Number(row.getAttribute('data-ev') || 0);
    }
    const wr = count > 0 ? ((wins / count) * 100).toFixed(1) : '0.0';
    const roi = risk > 0 ? ((profit / risk) * 100).toFixed(1) : '0.0';
    const fmt = (v) => (v > 0 ? '+' : v < 0 ? '-' : '') + '$' + Math.abs(Math.round(v)).toLocaleString('en-US');
    const cls = profit > 0.005 ? 'pos' : profit < -0.005 ? 'neg' : '';
    strip.innerHTML =
      '<span>Visible: <b>' + count + '</b></span>' +
      '<span>Record: <b>' + wins + 'W-' + (count - wins) + 'L</b> (' + wr + '%)</span>' +
      '<span>Risk: <b>$' + Math.round(risk).toLocaleString('en-US') + '</b></span>' +
      '<span>P&amp;L: <b class="' + cls + '">' + fmt(profit) + '</b></span>' +
      '<span>ROI: <b class="' + cls + '">' + (profit > 0 ? '+' : '') + roi + '%</b></span>' +
      '<span>Book EV: <b>' + fmt(evSum) + '</b></span>';
  };
  const applyFilter = (targetId) => {
    const el = document.getElementById(targetId);
    if (!el) return;
    const isTable = el.tagName === 'TABLE';
    const items = isTable ? (el.tBodies[0] ? Array.from(el.tBodies[0].rows) : []) : Array.from(el.children);
    const input = document.querySelector('[data-search-for="' + targetId + '"]');
    const query = (input ? input.value : '').trim().toLowerCase();
    const groups = Array.from(document.querySelectorAll('[data-filter-for="' + targetId + '"]'));
    let shown = 0;
    for (const item of items) {
      const textMatch = !query || item.textContent.toLowerCase().includes(query);
      let filtersMatch = true;
      for (const group of groups) {
        const activeBtn = group.querySelector('.filter-btn.active');
        const filterVal = activeBtn ? (activeBtn.getAttribute('data-filter-val') || 'all') : 'all';
        if (filterVal === 'all') continue;
        const filterAttr = group.getAttribute('data-filter-attr') || 'data-severity';
        const attrVal = (item.getAttribute(filterAttr) || '').toLowerCase();
        if (filterVal === 'posev') {
          if (!(Number(item.getAttribute('data-ev') || 0) > 0)) filtersMatch = false;
        } else if (filterAttr === 'data-channels') {
          if (!attrVal.split(';').includes(filterVal)) filtersMatch = false;
        } else if (attrVal !== filterVal) {
          filtersMatch = false;
        }
      }
      const visible = textMatch && filtersMatch;
      item.style.display = visible ? '' : 'none';
      if (visible) shown += 1;
    }
    const counter = document.querySelector('[data-count-for="' + targetId + '"]');
    if (counter) counter.textContent = 'Showing ' + shown + ' of ' + items.length;
    if (isTable) updateSummary(targetId);
  };
  document.querySelectorAll('.search-input[data-search-for]').forEach((el) => {
    el.addEventListener('input', () => applyFilter(el.getAttribute('data-search-for')));
  });
  document.querySelectorAll('.filter-group .filter-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const group = btn.closest('.filter-group');
      group.querySelectorAll('.filter-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      applyFilter(group.getAttribute('data-filter-for'));
    });
  });
  document.querySelectorAll('.copy-id').forEach((el) => {
    el.addEventListener('click', () => {
      const val = el.getAttribute('data-copy') || el.textContent || '';
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(val).catch(() => {});
      el.classList.add('copied');
      setTimeout(() => el.classList.remove('copied'), 900);
    });
  });
  document.querySelectorAll('[data-export-for]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const table = document.getElementById(btn.getAttribute('data-export-for'));
      if (!table || !table.tBodies[0]) return;
      const esc = (s) => {
        const clean = String(s).replace(/\\s+/g, ' ').trim();
        return /[",\\n]/.test(clean) ? '"' + clean.replace(/"/g, '""') + '"' : clean;
      };
      const lines = [Array.from(table.tHead.rows[0].cells).map((c) => esc(c.textContent.replace(/[▲▼]/g, ''))).join(',')];
      for (const row of table.tBodies[0].rows) {
        if (row.style.display === 'none') continue;
        lines.push(Array.from(row.cells).map((c) => esc(c.textContent)).join(','));
      }
      const blob = new Blob([lines.join('\\r\\n') + '\\r\\n'], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = btn.getAttribute('data-export-name') || 'ppm-export.csv';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    });
  });
  document.querySelectorAll('[data-ev-summary-for]').forEach((el) => {
    updateSummary(el.getAttribute('data-ev-summary-for'));
  });
})();
`;

function shell(title: string, topbar: string, body: string[]): string {
  return [
    '<!doctype html>',
    '<html lang="en"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<title>' + htmlEscape(title) + '</title>',
    '<style>' + PPM_CSS + '</style></head><body>',
    topbar,
    '<main>',
    ...body,
    '</main><script>' + PPM_JS + '</script></body></html>',
  ].join('\n');
}

function zCls(v: number): string {
  return v >= 3 ? 'z-high' : v >= 2 ? 'z-med' : v <= -2 ? 'neg' : '';
}

function pCls(v: number): string {
  return v > 0.005 ? 'pos' : v < -0.005 ? 'neg' : 'muted';
}

function formatDeltaSec(sec: number | null): string {
  if (sec === null) return '—';
  const sign = sec > 0 ? '+' : sec < 0 ? '-' : '';
  const abs = Math.abs(sec);
  if (abs < 60) return sign + abs + 's';
  if (abs < 3600) {
    const m = Math.floor(abs / 60);
    const s = abs % 60;
    return sign + m + 'm ' + s + 's';
  }
  const h = Math.floor(abs / 3600);
  const m = Math.floor((abs % 3600) / 60);
  return sign + h + 'h ' + m + 'm';
}

function timingRoleBadge(role: PpmCoBetLinkRow['timingRole']): string {
  if (role === 'peer_before_leader') {
    return '<span class="badge badge-med" title="Peer usually places matching plays BEFORE the sharp account">peer before (leader)</span>';
  }
  if (role === 'peer_after_follower') {
    return '<span class="badge badge-low" title="Peer usually places matching plays AFTER the sharp account">peer after (follower)</span>';
  }
  if (role === 'simultaneous') {
    return '<span class="badge badge-high" title="Matching plays placed within seconds of each other">simultaneous</span>';
  }
  if (role === 'ip_only') {
    return '<span class="badge badge-watch" title="Shared IP cross-reference without matching gsBuilder (PPM) plays">ip match only</span>';
  }
  return '<span class="badge badge-none" title="Peer bets both before and after the sharp account">mixed timing</span>';
}

function ipCrossRefCellHtml(row: PpmCoBetLinkRow): string {
  if (row.dedicatedSharedIps) {
    return row.dedicatedSharedIps
      .split(';')
      .filter(Boolean)
      .map(
        (ip) =>
          '<span class="pill pill-warn" title="Dedicated residential/office IP (≤5 users)">DED ' +
          htmlEscape(ip) +
          '</span>',
      )
      .join(' ');
  }
  if (row.relaySharedIps) {
    return row.relaySharedIps
      .split(';')
      .filter(Boolean)
      .map(
        (ip) =>
          '<span class="pill" title="Shared Apple Private Relay / carrier CGNAT IP">RELAY ' +
          htmlEscape(ip) +
          '</span>',
      )
      .join(' ');
  }
  if (row.ipCrossRefStatus === 'both_have_ips_no_overlap') {
    return (
      '<span class="muted">No IP overlap (' +
      row.sharpIpCount +
      '/' +
      row.peerIpCount +
      ' IPs)</span>'
    );
  }
  return '<span class="muted">No IP (' + row.sharpIpCount + '/' + row.peerIpCount + ')</span>';
}

function orientLinkForPlayer(row: PpmCoBetLinkRow, playerId: string): PpmCoBetLinkRow {
  if (row.sharpPlayerId === playerId) return row;
  // Flip orientation so playerId is always the reference (sharp) side and deltaSec = other - playerId
  const flippedRole: PpmCoBetLinkRow['timingRole'] =
    row.timingRole === 'peer_before_leader'
      ? 'peer_after_follower'
      : row.timingRole === 'peer_after_follower'
        ? 'peer_before_leader'
        : row.timingRole;
  return {
    ...row,
    sharpPlayerId: row.peerPlayerId,
    sharpSeverity: row.peerSeverity,
    sharpAgent: row.peerAgent,
    peerPlayerId: row.sharpPlayerId,
    peerIsSharp: true,
    peerSeverity: row.sharpSeverity,
    peerAgent: row.sharpAgent,
    peerBeforeCount: row.peerAfterCount,
    peerAfterCount: row.peerBeforeCount,
    medianDeltaSec: row.medianDeltaSec !== null ? -row.medianDeltaSec : null,
    timingRole: flippedRole,
    sharpIpCount: row.peerIpCount,
    peerIpCount: row.sharpIpCount,
  };
}

function mechanismBadge(m: PpmCoBetLinkRow['mechanism']): string {
  if (m === 'same_price_collar_split') {
    return '<span class="badge badge-high" title="Repeated exact matches at the same decimal odds — collar splitting or shared pick feed">same-price split</span>';
  }
  if (m === 'line_moving_steam') {
    return '<span class="badge badge-med" title="Follower consistently receives worse odds after leader bets">line-moving steam</span>';
  }
  if (m === 'dedicated_ip_cluster') {
    return '<span class="badge badge-watch" title="Shared dedicated residential/office IP">dedicated IP</span>';
  }
  if (m === 'delayed_copycat') {
    return '<span class="badge badge-low" title="Directional lead/lag across matching plays">delayed follow</span>';
  }
  return '<span class="badge badge-none">mixed</span>';
}

function priceImpactBadge(impact: PpmCoBetPlayRow['priceImpact'], oddsMove: number): string {
  if (impact === 'same_price') return '<span class="pill pill-warn">same price</span>';
  if (impact === 'worse_for_follower') {
    return (
      '<span class="pill" style="color:#fca5a5;border-color:rgba(248,113,113,0.4)" title="Line worsened for follower">worse (' +
      num(oddsMove, 2) +
      ')</span>'
    );
  }
  return (
    '<span class="pill" style="color:#6ee7b7;border-color:rgba(52,211,153,0.4)" title="Follower got a better price">better (+' +
    num(oddsMove, 2) +
    ')</span>'
  );
}

function eventMtLinkHtml(eventId: string): string {
  const id = eventId.trim();
  if (!id) return '';
  return (
    ' <a class="mt-link" href="' +
    htmlEscape(managerToolsBetHistoryUrl('gsbuilder', { eventId: id })) +
    '" target="_blank" rel="noopener" title="Open event in gsBuilder Manager Tools (' +
    AUDIT_DOMAINS.gsbuilder.managerToolsHost +
    ')">MT ↗</a>'
  );
}

function renderCoBetEvidenceTableHtml(
  tableId: string,
  plays: readonly PpmCoBetPlayRow[],
  sharpSet: Set<string>,
  gsliveDossierSet: Set<string>,
  exportName: string,
): string {
  if (!plays.length) return '';
  const linkAcc = (id: string): string => {
    const gsBadge =
      sharpSet.has(id) && gsliveDossierSet.has(id)
        ? ' <a class="pill" href="../dossiers/' +
          htmlEscape(safeFileName(id)) +
          '.html" title="Also has gsLive dossier">gsLive ↗</a>'
        : '';
    if (sharpSet.has(id)) {
      return (
        '<a class="player-link" href="' +
        htmlEscape(safeFileName(id)) +
        '.html">' +
        htmlEscape(id) +
        '</a>' +
        gsBadge
      );
    }
    if (gsliveDossierSet.has(id)) {
      return (
        '<a class="player-link" href="../dossiers/' +
        htmlEscape(safeFileName(id)) +
        '.html">' +
        htmlEscape(id) +
        '</a> <span class="pill">gsLive</span>'
      );
    }
    return '<b>' + htmlEscape(id) + '</b>';
  };
  const sameCnt = plays.filter((p) => p.priceImpact === 'same_price').length;
  const worseCnt = plays.filter((p) => p.priceImpact === 'worse_for_follower').length;
  const tightCnt = plays.filter((p) => p.deltaSec <= 60).length;
  const rowsHtml = plays
    .map((p) => {
      const lTime = p.leaderBetTimeIso ? p.leaderBetTimeIso.replace('T', ' ').slice(5, 19) : '—';
      const fTime = p.followerBetTimeIso
        ? p.followerBetTimeIso.replace('T', ' ').slice(5, 19)
        : '—';
      const speedTag = p.deltaSec <= 60 ? 'sync60' : p.deltaSec <= 300 ? 'sync300' : 'later';
      const domainTag =
        gsliveDossierSet.has(p.leaderId) || gsliveDossierSet.has(p.followerId)
          ? 'cross_domain'
          : 'gsbuilder_only';
      return (
        '<tr data-impact="' +
        htmlEscape(p.priceImpact) +
        '" data-speed="' +
        speedTag +
        '" data-domain="' +
        domainTag +
        '">' +
        '<td class="num" data-sort="' +
        p.deltaSec +
        '"><b>' +
        htmlEscape(formatDeltaSec(p.deltaSec)) +
        '</b></td>' +
        '<td>' +
        linkAcc(p.leaderId) +
        ' <span class="muted" style="font-size:11px">' +
        htmlEscape(p.leaderAgent) +
        '</span><div class="muted" style="font-size:10.5px">' +
        htmlEscape(lTime) +
        '</div></td>' +
        '<td>' +
        linkAcc(p.followerId) +
        ' <span class="muted" style="font-size:11px">' +
        htmlEscape(p.followerAgent) +
        '</span><div class="muted" style="font-size:10.5px">' +
        htmlEscape(fTime) +
        '</div></td>' +
        '<td><span class="copy-id" data-copy="' +
        htmlEscape(p.eventId) +
        '"><code>' +
        htmlEscape(p.eventId) +
        '</code></span>' +
        eventMtLinkHtml(p.eventId) +
        '<div class="muted" style="font-size:11px">' +
        htmlEscape(p.sport + ' / ' + p.league) +
        '</div></td>' +
        '<td><code>' +
        htmlEscape(p.marketId) +
        '</code> <span class="pill">' +
        htmlEscape(p.marketKind) +
        '</span> ' +
        htmlEscape(p.market) +
        '<div class="muted" style="font-size:11px">' +
        htmlEscape(p.eventDetails) +
        '</div></td>' +
        '<td class="num" data-sort="' +
        p.leaderOdds +
        '">' +
        num(p.leaderOdds, 2) +
        ' → ' +
        num(p.followerOdds, 2) +
        '</td>' +
        '<td>' +
        priceImpactBadge(p.priceImpact, p.oddsMove) +
        '</td>' +
        '<td class="num" data-sort="' +
        (p.leaderRisk + p.followerRisk) +
        '">' +
        htmlEscape(money(p.leaderRisk)) +
        ' / ' +
        htmlEscape(money(p.followerRisk)) +
        '</td>' +
        '<td class="num ' +
        pCls(p.leaderResult + p.followerResult) +
        '" data-sort="' +
        (p.leaderResult + p.followerResult) +
        '">' +
        htmlEscape(moneySigned(p.leaderResult + p.followerResult)) +
        ' <span class="muted">(' +
        htmlEscape(p.leaderState) +
        ')</span></td>' +
        '<td class="num ' +
        (p.leaderEv > 0 || p.followerEv > 0 ? 'pos' : 'muted') +
        '" data-sort="' +
        (p.leaderEv + p.followerEv) +
        '">' +
        htmlEscape(moneySigned(p.leaderEv)) +
        ' / ' +
        htmlEscape(moneySigned(p.followerEv)) +
        '</td>' +
        '<td>' +
        (p.sharedIp
          ? '<span class="pill pill-warn">' + htmlEscape(p.sharedIp.split(';')[0] ?? '') + '</span>'
          : p.sameAgent
            ? '<span class="pill">same agent</span>'
            : '<span class="muted">cross-agent</span>') +
        '</td>' +
        '</tr>'
      );
    })
    .join('');

  return (
    '<div class="toolbar">' +
    '<input type="search" class="search-input" data-search-for="' +
    htmlEscape(tableId) +
    '" placeholder="Search leader, follower, event ID, market ID, prop, IP…">' +
    '<div class="filter-group" data-filter-for="' +
    htmlEscape(tableId) +
    '" data-filter-attr="data-impact">' +
    '<button type="button" class="filter-btn active" data-filter-val="all">All Prices (' +
    plays.length +
    ')</button>' +
    '<button type="button" class="filter-btn" data-filter-val="same_price">Same Price (' +
    sameCnt +
    ')</button>' +
    '<button type="button" class="filter-btn" data-filter-val="worse_for_follower">Worse / Steam (' +
    worseCnt +
    ')</button>' +
    '</div>' +
    '<div class="filter-group" data-filter-for="' +
    htmlEscape(tableId) +
    '" data-filter-attr="data-speed">' +
    '<button type="button" class="filter-btn active" data-filter-val="all">All Speeds</button>' +
    '<button type="button" class="filter-btn" data-filter-val="sync60">≤60s (' +
    tightCnt +
    ')</button>' +
    '<button type="button" class="filter-btn" data-filter-val="sync300">61s–5m</button>' +
    '</div>' +
    '<button type="button" class="export-btn" data-export-for="' +
    htmlEscape(tableId) +
    '" data-export-name="' +
    htmlEscape(exportName) +
    '">Export visible CSV</button>' +
    '<span class="row-count muted" data-count-for="' +
    htmlEscape(tableId) +
    '">Showing ' +
    plays.length +
    ' of ' +
    plays.length +
    '</span></div>' +
    '<div class="table-wrap"><table id="' +
    htmlEscape(tableId) +
    '" data-table><thead><tr>' +
    '<th class="sortable num" data-col="0" data-type="num">Δt<span class="sort-ind"></span></th>' +
    '<th class="sortable" data-col="1" data-type="text">1st (Leader)<span class="sort-ind"></span></th>' +
    '<th class="sortable" data-col="2" data-type="text">2nd (Follower)<span class="sort-ind"></span></th>' +
    '<th class="sortable" data-col="3" data-type="text">Event<span class="sort-ind"></span></th>' +
    '<th class="sortable" data-col="4" data-type="text">Market &amp; Prop<span class="sort-ind"></span></th>' +
    '<th class="sortable num" data-col="5" data-type="num">Odds (1st→2nd)<span class="sort-ind"></span></th>' +
    '<th class="sortable" data-col="6" data-type="text">Price Impact<span class="sort-ind"></span></th>' +
    '<th class="sortable num" data-col="7" data-type="num">Stakes (1st/2nd)<span class="sort-ind"></span></th>' +
    '<th class="sortable num" data-col="8" data-type="num">Combined P&amp;L<span class="sort-ind"></span></th>' +
    '<th class="sortable num" data-col="9" data-type="num">EV (1st/2nd)<span class="sort-ind"></span></th>' +
    '<th class="sortable" data-col="10" data-type="text">Link<span class="sort-ind"></span></th>' +
    '</tr></thead><tbody>' +
    rowsHtml +
    '</tbody></table></div>'
  );
}

function renderChainCardsHtml(
  chains: readonly PpmCoBetChainRow[],
  sharpSet: Set<string>,
  gsliveDossierSet: Set<string>,
): string {
  if (!chains.length) return '';
  return (
    '<div class="ring-grid">' +
    chains
      .map((c) => {
        const nodes = c.membersOrdered.split(';').filter(Boolean);
        const chainFlow = nodes
          .map((id, i) => {
            const linked = sharpSet.has(id)
              ? '<a class="player-link" href="' +
                htmlEscape(safeFileName(id)) +
                '.html">' +
                htmlEscape(id) +
                '</a>'
              : gsliveDossierSet.has(id)
                ? '<a class="player-link" href="../dossiers/' +
                  htmlEscape(safeFileName(id)) +
                  '.html">' +
                  htmlEscape(id) +
                  '</a>'
                : '<b>' + htmlEscape(id) + '</b>';
            return (
              (i === 0
                ? '<span class="pill pill-warn">1st</span> '
                : ' <span class="muted">→</span> ') + linked
            );
          })
          .join('');
        const meta: string[] = [];
        if (c.dedicatedIps)
          meta.push(
            '<span class="pill pill-warn">DED IP ' +
              htmlEscape(c.dedicatedIps.replaceAll(';', ', ')) +
              '</span>',
          );
        if (c.relayIps)
          meta.push(
            '<span class="pill">RELAY ' + htmlEscape(c.relayIps.split(';')[0] ?? '') + '</span>',
          );
        if (c.sharedGroups)
          meta.push('<code>grp:' + htmlEscape(c.sharedGroups.replaceAll(';', ',')) + '</code>');
        return (
          '<div class="ring-card">' +
          '<div class="ring-head"><div><span class="pill pill-warn">' +
          htmlEscape(c.chainId) +
          '</span> <b>' +
          htmlEscape(c.label) +
          '</b></div>' +
          '<span class="badge badge-watch">' +
          c.memberCount +
          ' accts</span></div>' +
          '<div style="font-size:13px;line-height:1.7;margin:6px 0 8px">' +
          chainFlow +
          '</div>' +
          (meta.length
            ? '<div style="margin-bottom:8px;display:flex;flex-wrap:wrap;gap:4px">' +
              meta.join(' ') +
              '</div>'
            : '') +
          '<div class="ring-foot muted"><span>' +
          c.totalEdgeMatches +
          ' matches · ' +
          c.tightSync60s +
          ' ≤60s · ' +
          percent(c.samePriceShare) +
          ' same price</span>' +
          '<span>P&amp;L: <b class="' +
          pCls(c.combinedProfit) +
          '">' +
          htmlEscape(moneySigned(c.combinedProfit)) +
          '</b></span></div></div>'
        );
      })
      .join('') +
    '</div>'
  );
}

function renderCoBetLinkRowsHtml(
  links: readonly PpmCoBetLinkRow[],
  sharpSet: Set<string>,
  gsliveDossierSet: Set<string>,
  includeSharpCol: boolean,
): string {
  const linkAccount = (id: string, isSharp: boolean): string => {
    if (isSharp || sharpSet.has(id)) {
      const gsOverlap = gsliveDossierSet.has(id)
        ? ' <a class="pill" href="../dossiers/' +
          htmlEscape(safeFileName(id)) +
          '.html" title="Cross-domain overlap: also flagged in gsLive">gsLive ↗</a>'
        : '';
      return (
        '<a class="player-link" href="' +
        htmlEscape(safeFileName(id)) +
        '.html">' +
        htmlEscape(id) +
        '</a>' +
        gsOverlap
      );
    }
    if (gsliveDossierSet.has(id)) {
      return (
        '<a class="player-link" href="../dossiers/' +
        htmlEscape(safeFileName(id)) +
        '.html">' +
        htmlEscape(id) +
        '</a> <span class="pill">gsLive</span>'
      );
    }
    return '<b>' + htmlEscape(id) + '</b>';
  };
  return links
    .map((r) => {
      const ipTag =
        r.ipCrossRefStatus === 'dedicated_ip_match'
          ? 'dedicated_ip'
          : r.ipCrossRefStatus === 'relay_ip_match'
            ? 'relay_ip'
            : r.sameAgent
              ? 'same_agent'
              : 'other';
      const domainTag =
        gsliveDossierSet.has(r.sharpPlayerId) || gsliveDossierSet.has(r.peerPlayerId)
          ? 'cross_domain'
          : 'gsbuilder_only';
      const structBits: string[] = [];
      if (r.sameAgent)
        structBits.push(
          '<span class="pill pill-warn">same agent: ' + htmlEscape(r.sharpAgent) + '</span>',
        );
      else structBits.push(htmlEscape((r.sharpAgent || '—') + ' / ' + (r.peerAgent || '—')));
      if (r.sharedUserGroups)
        structBits.push(
          '<code>grp:' + htmlEscape(r.sharedUserGroups.replaceAll(';', ',')) + '</code>',
        );
      const ratioStr =
        r.matchingPlays > 0
          ? r.peerBeforeCount +
            ' before / ' +
            r.peerAfterCount +
            ' after' +
            (r.sameSecondCount > 0 ? ' (' + r.sameSecondCount + ' =0s)' : '')
          : '—';
      const priceStr =
        r.matchingPlays > 0
          ? r.samePriceCount +
            ' same / ' +
            r.worseForFollowerCount +
            ' worse / ' +
            r.betterForFollowerCount +
            ' better'
          : '—';
      return (
        '<tr data-role="' +
        htmlEscape(r.timingRole) +
        '" data-ip="' +
        htmlEscape(ipTag) +
        '" data-domain="' +
        domainTag +
        '">' +
        (includeSharpCol
          ? '<td>' +
            linkAccount(r.sharpPlayerId, true) +
            ' ' +
            severityBadge(r.sharpSeverity) +
            '</td>'
          : '') +
        '<td>' +
        linkAccount(r.peerPlayerId, r.peerIsSharp) +
        ' ' +
        (r.peerIsSharp ? severityBadge(r.peerSeverity) : '<span class="pill">peer</span>') +
        '</td>' +
        '<td>' +
        timingRoleBadge(r.timingRole) +
        ' ' +
        mechanismBadge(r.mechanism) +
        '</td>' +
        '<td data-sort="' +
        (r.peerBeforeCount - r.peerAfterCount) +
        '">' +
        htmlEscape(ratioStr) +
        '</td>' +
        '<td class="num" data-sort="' +
        (r.medianDeltaSec ?? 999999) +
        '">' +
        htmlEscape(formatDeltaSec(r.medianDeltaSec)) +
        '</td>' +
        '<td class="num" data-sort="' +
        (r.minAbsDeltaSec ?? 999999) +
        '">' +
        htmlEscape(r.minAbsDeltaSec !== null ? formatDeltaSec(r.minAbsDeltaSec) : '—') +
        '</td>' +
        '<td class="num" data-sort="' +
        r.matchingPlays +
        '"><b>' +
        r.matchingPlays +
        '</b> <span class="muted">(' +
        r.syncWithin60s +
        ' ≤60s · ' +
        r.syncWithin300s +
        ' ≤5m · ' +
        r.distinctEvents +
        'ev)</span></td>' +
        '<td data-sort="' +
        r.samePriceCount +
        '"><span class="muted" style="font-size:11.5px">' +
        htmlEscape(priceStr) +
        '</span></td>' +
        '<td class="num ' +
        pCls(r.sharedCombinedProfit) +
        '" data-sort="' +
        r.sharedCombinedProfit +
        '">' +
        (r.matchingPlays > 0
          ? htmlEscape(moneySigned(r.sharedCombinedProfit)) +
            ' <span class="muted">(' +
            percent(r.sharedWinRate) +
            ' WR · ' +
            htmlEscape(money(r.sharedCombinedRisk)) +
            ')</span>'
          : '<span class="muted">—</span>') +
        '</td>' +
        '<td>' +
        ipCrossRefCellHtml(r) +
        '</td>' +
        '<td>' +
        structBits.join(' ') +
        '</td>' +
        '<td class="num ' +
        pCls(r.peerProfit) +
        '" data-sort="' +
        r.peerProfit +
        '">' +
        htmlEscape(moneySigned(r.peerProfit)) +
        '</td>' +
        '<td class="num" data-sort="' +
        r.confidenceScore +
        '">' +
        miniBar(r.confidenceScore / 100, r.confidenceScore >= 65 ? 'warn' : 'accent') +
        '</td>' +
        '</tr>'
      );
    })
    .join('');
}

export function buildPpmDossierHtml(
  player: PpmPlayerScoreRow,
  ppmReport: PpmReport,
  gsliveDossierSet: Set<string>,
): string {
  const sharpList = ppmReport.sharpPlayers;
  const sharpSet = new Set(sharpList.map((p) => p.playerId));
  const idx = sharpList.findIndex((p) => p.playerId === player.playerId);
  const prev = idx > 0 ? sharpList[idx - 1] : undefined;
  const next = idx >= 0 && idx < sharpList.length - 1 ? sharpList[idx + 1] : undefined;

  const legs = ppmReport.dossierLegs.filter((l) => l.playerId === player.playerId);
  const buckets = ppmReport.oddsBuckets.filter((b) => b.playerId === player.playerId);
  const playerIssues = ppmReport.issues.filter((i) => i.playerId === player.playerId);
  const playerLinks = (ppmReport.coBetLinks ?? [])
    .filter((r) => r.sharpPlayerId === player.playerId || r.peerPlayerId === player.playerId)
    .map((r) => orientLinkForPlayer(r, player.playerId));
  const playerCoBetPlays = (ppmReport.coBetEvidence ?? []).filter(
    (p) => p.leaderId === player.playerId || p.followerId === player.playerId,
  );

  const topbar =
    '<header class="topbar"><div class="topbar-inner">' +
    '<div class="brand"><span class="brand-dot"></span><a href="../index.html#gsbuilder" style="color:inherit">Betting Audit</a> <span class="muted">/</span> <a href="index.html" style="color:inherit">gsBuilder Dossiers</a> <span class="muted">/</span> ' +
    htmlEscape(player.playerId) +
    '</div>' +
    '<nav class="nav-links">' +
    '<a href="#overview">Overview</a><a href="#charts">Charts</a><a href="#profile">Profile</a>' +
    (playerLinks.length > 0
      ? '<a href="#linkage">Co-Bet &amp; IP (' + playerLinks.length + ')</a>'
      : '') +
    '<a href="#odds">Odds</a><a href="#evidence">Evidence</a>' +
    (gsliveDossierSet.has(player.playerId)
      ? '<a href="../dossiers/' +
        htmlEscape(safeFileName(player.playerId)) +
        '.html" style="color:var(--accent)">gsLive Dossier →</a>'
      : '') +
    '</nav>' +
    '<div class="pager">' +
    (prev
      ? '<a href="' +
        htmlEscape(safeFileName(prev.playerId)) +
        '.html">← ' +
        htmlEscape(prev.playerId) +
        '</a>'
      : '') +
    (next
      ? '<a href="' +
        htmlEscape(safeFileName(next.playerId)) +
        '.html">' +
        htmlEscape(next.playerId) +
        ' →</a>'
      : '') +
    '</div></div></header>';

  const peerLinks = (raw: string): string => {
    if (!raw.trim()) return '<span class="muted">none</span>';
    return raw
      .split(';')
      .filter(Boolean)
      .map((id) => {
        if (sharpSet.has(id)) {
          return (
            '<a class="player-link" href="' +
            htmlEscape(safeFileName(id)) +
            '.html">' +
            htmlEscape(id) +
            '</a> <span class="pill">gsBuilder</span>'
          );
        }
        if (gsliveDossierSet.has(id)) {
          return (
            '<a class="player-link" href="../dossiers/' +
            htmlEscape(safeFileName(id)) +
            '.html">' +
            htmlEscape(id) +
            '</a> <span class="pill">gsLive</span>'
          );
        }
        return htmlEscape(id);
      })
      .join(', ');
  };

  let runningPnl = 0;
  const evRowsHtml = legs
    .map((leg) => {
      runningPnl += leg.result;
      const bt = leg.betTimeIso ? leg.betTimeIso.replace('T', ' ').slice(0, 16) : '—';
      const gt = leg.gradeTimeIso ? leg.gradeTimeIso.replace('T', ' ').slice(0, 16) : '—';
      return (
        '<tr data-outcome="' +
        (leg.won ? 'win' : 'loss') +
        '" data-bet="' +
        leg.risk +
        '" data-result="' +
        leg.result +
        '" data-ev="' +
        leg.ev +
        '">' +
        '<td data-sort="' +
        htmlEscape(leg.betTimeIso) +
        '">' +
        htmlEscape(bt) +
        '</td>' +
        '<td data-sort="' +
        htmlEscape(leg.gradeTimeIso) +
        '">' +
        htmlEscape(gt) +
        '</td>' +
        '<td><span class="copy-id" data-copy="' +
        htmlEscape(leg.ticket) +
        '">' +
        htmlEscape(leg.ticket) +
        '</span></td>' +
        '<td><span class="copy-id" data-copy="' +
        htmlEscape(leg.eventId) +
        '">' +
        htmlEscape(leg.eventId) +
        '</span>' +
        eventMtLinkHtml(leg.eventId) +
        '</td>' +
        '<td>' +
        htmlEscape(leg.sport) +
        '</td>' +
        '<td>' +
        htmlEscape(leg.league) +
        '</td>' +
        '<td class="num" data-sort="' +
        htmlEscape(leg.marketId) +
        '"><code>' +
        htmlEscape(leg.marketId) +
        '</code></td>' +
        '<td><span class="pill">' +
        htmlEscape(leg.marketKind) +
        '</span></td>' +
        '<td>' +
        htmlEscape(leg.market) +
        '</td>' +
        '<td>' +
        htmlEscape(leg.eventDetails) +
        '</td>' +
        '<td>' +
        htmlEscape(leg.type) +
        '</td>' +
        '<td class="num" data-sort="' +
        leg.risk +
        '">' +
        htmlEscape(money(leg.risk)) +
        '</td>' +
        '<td class="num" data-sort="' +
        leg.decimalOdds +
        '">' +
        num(leg.decimalOdds, 3) +
        '</td>' +
        '<td class="num" data-sort="' +
        leg.toWin +
        '">' +
        htmlEscape(money(leg.toWin)) +
        '</td>' +
        '<td class="num ' +
        pCls(leg.result) +
        '" data-sort="' +
        leg.result +
        '">' +
        htmlEscape(moneySigned(leg.result)) +
        '</td>' +
        '<td class="num ' +
        pCls(runningPnl) +
        '" data-sort="' +
        round(runningPnl, 3) +
        '">' +
        htmlEscape(moneySigned(runningPnl)) +
        '</td>' +
        '<td class="num ' +
        (leg.ev > 0 ? 'pos' : 'muted') +
        '" data-sort="' +
        leg.ev +
        '">' +
        htmlEscape(moneySigned(leg.ev)) +
        '</td>' +
        '<td>' +
        (leg.won
          ? '<span class="badge badge-low">win</span>'
          : '<span class="badge badge-none">loss</span>') +
        '</td>' +
        '<td class="num ' +
        zCls(leg.winZContribution) +
        '" data-sort="' +
        leg.winZContribution +
        '">' +
        num(leg.winZContribution, 2) +
        '</td>' +
        '</tr>'
      );
    })
    .join('');

  const outcomeStrip =
    '<div class="chart-card" style="margin-bottom:14px"><div class="chart-head"><h3>Chronological outcome strip</h3>' +
    '<span class="muted">Hover any pill · ' +
    player.wins +
    'W – ' +
    player.losses +
    'L · ' +
    player.positiveEvLegs +
    ' +EV legs</span></div>' +
    '<div class="wl-strip">' +
    legs
      .map((l) => {
        const tip =
          l.betTimeIso.slice(0, 10) +
          ' · #' +
          l.ticket +
          ' · ev ' +
          l.eventId +
          ' · ' +
          l.sport +
          ' / ' +
          l.league +
          ' · [' +
          l.marketId +
          ' ' +
          l.marketKind +
          '] ' +
          l.market +
          ' · ' +
          moneySigned(l.result) +
          ' · EV ' +
          moneySigned(l.ev);
        return (
          '<span class="wl-pip ' +
          (l.won ? 'wl-win' : 'wl-loss') +
          '" title="' +
          htmlEscape(tip) +
          '">' +
          (l.won ? 'W' : 'L') +
          '</span>'
        );
      })
      .join('') +
    '</div></div>';

  const bucketItems = buckets.map((b: PpmOddsBucketRow) => ({
    label: b.bucket + ' (' + b.legs + ' legs)',
    value: b.profit,
    display: moneySigned(b.profit) + ' · Z ' + num(b.winZ, 2),
    tone: b.profit >= 0 ? 'pos' : 'neg',
  }));

  const bucketRowsHtml = buckets
    .map(
      (b) =>
        '<tr><td>' +
        htmlEscape(b.bucket) +
        '</td>' +
        '<td class="num">' +
        b.legs +
        '</td>' +
        '<td class="num">' +
        b.wins +
        '</td>' +
        '<td class="num">' +
        num(b.expectedWins, 2) +
        '</td>' +
        '<td class="num ' +
        zCls(b.winZ) +
        '">' +
        num(b.winZ, 2) +
        '</td>' +
        '<td class="num ' +
        pCls(b.profit) +
        '">' +
        htmlEscape(moneySigned(b.profit)) +
        '</td>' +
        '<td class="num ' +
        pCls(b.roi) +
        '">' +
        (b.roi > 0 ? '+' : '') +
        percent(b.roi) +
        '</td>' +
        '<td class="num ' +
        pCls(b.evSum) +
        '">' +
        htmlEscape(moneySigned(b.evSum)) +
        '</td></tr>',
    )
    .join('');

  return shell('gsBuilder Dossier ' + player.playerId, topbar, [
    '<div class="hero">',
    '<h1>' +
      htmlEscape(player.playerId) +
      ' ' +
      severityBadge(player.severity) +
      ' <span class="badge badge-watch">gsBuilder (PPM)</span></h1>',
    '<p class="subhead">Domain <code>' +
      AUDIT_DOMAINS.gsbuilder.managerToolsHost +
      '</code> · Agent <b>' +
      htmlEscape(player.agent) +
      '</b>' +
      (player.primaryProfile ? ' · <code>' + htmlEscape(player.primaryProfile) + '</code>' : '') +
      ' · Top Event <span class="copy-id" data-copy="' +
      htmlEscape(player.topEventId) +
      '"><code>' +
      htmlEscape(player.topEventId || '—') +
      '</code></span>' +
      eventMtLinkHtml(player.topEventId) +
      ' · ' +
      htmlEscape(player.topSport) +
      ' / ' +
      htmlEscape(player.topLeague) +
      ' · <code>' +
      htmlEscape(player.topMarketId) +
      '</code> <span class="pill">' +
      htmlEscape(player.topMarketKind) +
      '</span> ' +
      htmlEscape(player.topMarket) +
      '</p>',
    '<div style="margin-top:8px">' + flagPills(player.flags) + '</div>',
    '</div>',

    '<div class="cards" id="overview">',
    '<div class="card card-accent"><span class="card-label">gsBuilder Legs / Tickets</span><b>' +
      player.legs +
      ' / ' +
      player.tickets +
      '</b><span class="card-sub">' +
      player.wins +
      'W–' +
      player.losses +
      'L · exp ' +
      num(player.expectedWins, 1) +
      'W</span></div>',
    '<div class="card card-pos"><span class="card-label">gsBuilder Profit</span><b class="' +
      pCls(player.profit) +
      '">' +
      htmlEscape(moneySigned(player.profit)) +
      '</b><span class="card-sub">ROI ' +
      (player.roi > 0 ? '+' : '') +
      percent(player.roi) +
      ' · Risk ' +
      htmlEscape(money(player.risk)) +
      '</span></div>',
    '<div class="card ' +
      (player.topWinShare >= 0.5 ? 'card-warn' : 'card-pos') +
      '"><span class="card-label">Profit ex-Top Leg</span><b class="' +
      pCls(player.profitExTopLeg) +
      '">' +
      htmlEscape(moneySigned(player.profitExTopLeg)) +
      '</b><span class="card-sub">Max win ' +
      htmlEscape(money(player.maxWin)) +
      ' (' +
      percent(player.topWinShare) +
      ')</span></div>',
    '<div class="card card-neg"><span class="card-label">Win Z / Profit Z</span><b>' +
      num(player.winZ, 2) +
      ' / ' +
      num(player.profitZ, 2) +
      '</b><span class="card-sub">EV-Alpha Z ' +
      num(player.evAlphaZ, 2) +
      ' · CUSUM ' +
      num(player.cusumWinRatio, 2) +
      ' · Q ' +
      num(player.winQ, 4) +
      '</span></div>',
    '<div class="card card-warn"><span class="card-label">Bookmaker EV / Alpha</span><b>' +
      htmlEscape(moneySigned(player.evSum)) +
      '</b><span class="card-sub">Alpha ' +
      htmlEscape(moneySigned(player.alphaOverEv)) +
      ' · ' +
      player.positiveEvLegs +
      ' +EV legs (' +
      percent(player.positiveEvShare) +
      ')</span></div>',
    '<div class="card"><span class="card-label">Avg / Median Odds</span><b>' +
      num(player.avgOdds, 2) +
      ' / ' +
      num(player.medianOdds, 2) +
      '</b><span class="card-sub">Parlay ' +
      percent(player.parlayShare) +
      ' · Avg stake ' +
      htmlEscape(money(player.avgStake)) +
      '</span></div>',
    '<div class="card card-watch"><span class="card-label">gsLive / Combined</span><b class="' +
      pCls(player.combinedProfit) +
      '">' +
      htmlEscape(moneySigned(player.combinedProfit)) +
      '</b><span class="card-sub">gsLive ' +
      (player.gsliveSeverity === 'not_in_gslive'
        ? 'none'
        : htmlEscape(moneySigned(player.gsliveProfit)) +
          ' (' +
          htmlEscape(player.gsliveSeverity) +
          ')') +
      '</span></div>',
    '</div>',

    '<section id="charts"><div class="grid-2">' +
      renderDualCurveSvg(legs) +
      renderBarCard('Profit by Odds Bucket', bucketItems) +
      '</div></section>',

    '<section id="profile"><h2>Forensic profile</h2><div class="grid-2">' +
      renderKvCard('Identity, Concentration & Activity', [
        {
          label: 'Player / Agent',
          html:
            '<b>' +
            htmlEscape(player.playerId) +
            '</b> <span class="muted">·</span> ' +
            htmlEscape(player.agent),
        },
        {
          label: 'gsBuilder Severity',
          html: severityBadge(player.severity) + ' ' + flagPills(player.qualificationChannels),
        },
        ...(player.primaryProfile
          ? [
              {
                label: 'gsBuilder Risk Profile / Hold',
                html:
                  '<code>' +
                  htmlEscape(player.primaryProfile) +
                  '</code>' +
                  (player.profileSwitched
                    ? ' <span class="pill pill-warn" title="Switched: ' +
                      htmlEscape(player.allProfiles ?? '') +
                      '">SWITCHED</span>'
                    : player.primaryProfile.startsWith('PLAYER_')
                      ? ' <span class="pill pill-warn">custom override</span>'
                      : '') +
                  ((player.maxDelaySec ?? 0) > 0
                    ? ' <span class="muted">· delay ' + player.maxDelaySec + 's</span>'
                    : '') +
                  ((player.ipCount ?? 0) > 0
                    ? ' <span class="muted">· ' + player.ipCount + ' gsBuilder IPs</span>'
                    : ''),
              },
            ]
          : []),
        {
          label: 'Top Event ID',
          html:
            '<span class="copy-id" data-copy="' +
            htmlEscape(player.topEventId) +
            '"><code>' +
            htmlEscape(player.topEventId || '—') +
            '</code></span>' +
            eventMtLinkHtml(player.topEventId),
        },
        {
          label: 'Top Sport / League',
          html:
            '<b>' +
            htmlEscape(player.topSport) +
            '</b> <span class="muted">/</span> ' +
            htmlEscape(player.topLeague),
        },
        {
          label: 'Top Market',
          html:
            '<code>' +
            htmlEscape(player.topMarketId) +
            '</code> <span class="pill">' +
            htmlEscape(player.topMarketKind) +
            '</span> ' +
            htmlEscape(player.topMarket),
        },
        {
          label: 'Active Window',
          html:
            htmlEscape(
              (player.firstBetAt.slice(0, 10) || '—') +
                ' → ' +
                (player.lastBetAt.slice(0, 10) || '—'),
            ) +
            ' <span class="muted">(' +
            player.activeDays +
            'd · ' +
            player.distinctEvents +
            ' events)</span>',
        },
        {
          label: 'Parlay vs Straight',
          html: '<b>' + percent(player.parlayShare) + '</b> parlay legs',
        },
      ]) +
      renderKvCard('Stake, Pricing & Bookmaker EV', [
        {
          label: 'Risk / Profit / ROI',
          html:
            htmlEscape(money(player.risk)) +
            ' / <b class="' +
            pCls(player.profit) +
            '">' +
            htmlEscape(moneySigned(player.profit)) +
            '</b> / <b class="' +
            pCls(player.roi) +
            '">' +
            (player.roi > 0 ? '+' : '') +
            percent(player.roi) +
            '</b>',
        },
        {
          label: 'Profit ex-Top Leg',
          html:
            '<b class="' +
            pCls(player.profitExTopLeg) +
            '">' +
            htmlEscape(moneySigned(player.profitExTopLeg)) +
            '</b>',
        },
        {
          label: 'Top-Win Share / Streaks',
          html:
            miniBar(player.topWinShare, player.topWinShare >= 0.5 ? 'warn' : 'accent') +
            ' <span class="muted">· ' +
            player.longestWinStreak +
            'W max / ' +
            player.currentWinStreak +
            'W cur</span>',
        },
        {
          label: 'Bookmaker EV / Alpha',
          html:
            htmlEscape(moneySigned(player.evSum)) +
            ' <span class="muted">· Alpha</span> <b class="' +
            pCls(player.alphaOverEv) +
            '">' +
            htmlEscape(moneySigned(player.alphaOverEv)) +
            '</b> <span class="muted">(Z ' +
            num(player.evAlphaZ, 2) +
            ')</span>',
        },
        {
          label: 'Positive-EV Legs',
          html:
            '<b>' +
            player.positiveEvLegs +
            '</b> / ' +
            player.legs +
            ' (' +
            percent(player.positiveEvShare) +
            ')',
        },
        {
          label: 'Avg Stake / Odds',
          html:
            htmlEscape(money(player.avgStake)) +
            ' <span class="muted">·</span> ' +
            num(player.avgOdds, 2) +
            ' avg / ' +
            num(player.medianOdds, 2) +
            ' med',
        },
        {
          label: 'Cross-Platform & Peers',
          html:
            'gsLive: <b>' +
            (player.gsliveSeverity === 'not_in_gslive'
              ? 'none'
              : htmlEscape(moneySigned(player.gsliveProfit))) +
            '</b> · Same-agent peers: ' +
            peerLinks(player.sameAgentPeers) +
            ' · Issues: <b>' +
            playerIssues.length +
            '</b>',
        },
      ]) +
      '</div></section>',

    ...(playerLinks.length > 0
      ? [
          '<section id="linkage"><h2>Matching-play lead/lag &amp; IP cross-reference monitor <span class="muted" style="font-size:13px;font-weight:400">(' +
            playerLinks.length +
            ' linked accounts · Δt = peer time − ' +
            htmlEscape(player.playerId) +
            ' time; negative = peer bet BEFORE)</span></h2>' +
            '<div class="table-wrap"><table id="ppm-player-links" data-table><thead><tr>' +
            '<th class="sortable" data-col="0" data-type="text">Linked Account<span class="sort-ind"></span></th>' +
            '<th class="sortable" data-col="1" data-type="text">Timing &amp; Mechanism<span class="sort-ind"></span></th>' +
            '<th class="sortable" data-col="2" data-type="num">Before / After<span class="sort-ind"></span></th>' +
            '<th class="sortable num" data-col="3" data-type="num">Median Δt<span class="sort-ind"></span></th>' +
            '<th class="sortable num" data-col="4" data-type="num">Min Δt<span class="sort-ind"></span></th>' +
            '<th class="sortable num" data-col="5" data-type="num">Matching Plays<span class="sort-ind"></span></th>' +
            '<th class="sortable" data-col="6" data-type="num">Price Impact<span class="sort-ind"></span></th>' +
            '<th class="sortable num" data-col="7" data-type="num">Shared Play P&amp;L<span class="sort-ind"></span></th>' +
            '<th class="sortable" data-col="8" data-type="text">IP Cross-Ref<span class="sort-ind"></span></th>' +
            '<th class="sortable" data-col="9" data-type="text">Agent / Group<span class="sort-ind"></span></th>' +
            '<th class="sortable num" data-col="10" data-type="num">Peer gsBuilder P&amp;L<span class="sort-ind"></span></th>' +
            '<th class="sortable num" data-col="11" data-type="num">Conf.<span class="sort-ind"></span></th>' +
            '</tr></thead><tbody>' +
            renderCoBetLinkRowsHtml(playerLinks, sharpSet, gsliveDossierSet, false) +
            '</tbody></table></div>' +
            (playerCoBetPlays.length > 0
              ? '<h3 style="margin-top:18px">Play-by-play matching legs involving ' +
                htmlEscape(player.playerId) +
                ' (' +
                playerCoBetPlays.length +
                ')</h3>' +
                renderCoBetEvidenceTableHtml(
                  'ppm-player-cobet-plays',
                  playerCoBetPlays,
                  sharpSet,
                  gsliveDossierSet,
                  safeFileName(player.playerId) + '-cobet-plays.csv',
                )
              : '') +
            '</section>',
        ]
      : []),

    '<section id="odds"><h2>Odds bucket performance</h2>' +
      '<div class="table-wrap"><table id="ppm-buckets" data-table><thead><tr>' +
      '<th class="sortable" data-col="0" data-type="text">Bucket<span class="sort-ind"></span></th>' +
      '<th class="sortable num" data-col="1" data-type="num">Legs<span class="sort-ind"></span></th>' +
      '<th class="sortable num" data-col="2" data-type="num">Wins<span class="sort-ind"></span></th>' +
      '<th class="sortable num" data-col="3" data-type="num">Exp. wins<span class="sort-ind"></span></th>' +
      '<th class="sortable num" data-col="4" data-type="num">Win Z<span class="sort-ind"></span></th>' +
      '<th class="sortable num" data-col="5" data-type="num">Profit<span class="sort-ind"></span></th>' +
      '<th class="sortable num" data-col="6" data-type="num">ROI<span class="sort-ind"></span></th>' +
      '<th class="sortable num" data-col="7" data-type="num">Book EV<span class="sort-ind"></span></th>' +
      '</tr></thead><tbody>' +
      bucketRowsHtml +
      '</tbody></table></div></section>',

    '<section id="evidence"><h2>gsBuilder (PPM) leg evidence <span class="muted" style="font-size:13px;font-weight:400">(' +
      legs.length +
      ' scored legs, chronological)</span></h2>' +
      outcomeStrip +
      '<div class="grid-4">' +
      renderBreakdownCard('By Sport', legs, (l) => l.sport) +
      renderBreakdownCard('By League', legs, (l) => l.league) +
      renderBreakdownCard('By Market Kind', legs, (l) => l.marketKind) +
      renderBreakdownCard('By Market [ID]', legs, (l) => '[' + l.marketId + '] ' + l.market) +
      '</div>' +
      '<div class="ev-summary" data-ev-summary-for="ppm-evidence"></div>' +
      '<div class="toolbar">' +
      '<input type="search" class="search-input" data-search-for="ppm-evidence" placeholder="Search ticket, event ID, sport, league, market ID, prop…">' +
      '<div class="filter-group" data-filter-for="ppm-evidence" data-filter-attr="data-outcome">' +
      '<button type="button" class="filter-btn active" data-filter-val="all">All</button>' +
      '<button type="button" class="filter-btn" data-filter-val="win">Win</button>' +
      '<button type="button" class="filter-btn" data-filter-val="loss">Loss</button>' +
      '<button type="button" class="filter-btn" data-filter-val="posev">+EV Only</button>' +
      '</div>' +
      '<button type="button" class="export-btn" data-export-for="ppm-evidence" data-export-name="' +
      htmlEscape(safeFileName(player.playerId)) +
      '-gsbuilder-evidence.csv">Export visible CSV</button>' +
      '<span class="row-count muted" data-count-for="ppm-evidence">Showing ' +
      legs.length +
      ' of ' +
      legs.length +
      '</span></div>' +
      '<div class="table-wrap"><table id="ppm-evidence" data-table><thead><tr>' +
      '<th class="sortable" data-col="0" data-type="text">Bet time<span class="sort-ind"></span></th>' +
      '<th class="sortable" data-col="1" data-type="text">Grade time<span class="sort-ind"></span></th>' +
      '<th class="sortable" data-col="2" data-type="text">Ticket<span class="sort-ind"></span></th>' +
      '<th class="sortable" data-col="3" data-type="text">Event ID<span class="sort-ind"></span></th>' +
      '<th class="sortable" data-col="4" data-type="text">Sport<span class="sort-ind"></span></th>' +
      '<th class="sortable" data-col="5" data-type="text">League<span class="sort-ind"></span></th>' +
      '<th class="sortable num" data-col="6" data-type="num">Market ID<span class="sort-ind"></span></th>' +
      '<th class="sortable" data-col="7" data-type="text">Kind<span class="sort-ind"></span></th>' +
      '<th class="sortable" data-col="8" data-type="text">Market<span class="sort-ind"></span></th>' +
      '<th class="sortable" data-col="9" data-type="text">Event / Prop Details<span class="sort-ind"></span></th>' +
      '<th class="sortable" data-col="10" data-type="text">Type<span class="sort-ind"></span></th>' +
      '<th class="sortable num" data-col="11" data-type="num">Risk<span class="sort-ind"></span></th>' +
      '<th class="sortable num" data-col="12" data-type="num">Odds<span class="sort-ind"></span></th>' +
      '<th class="sortable num" data-col="13" data-type="num">To Win<span class="sort-ind"></span></th>' +
      '<th class="sortable num" data-col="14" data-type="num">Result<span class="sort-ind"></span></th>' +
      '<th class="sortable num" data-col="15" data-type="num">Cum. P&amp;L<span class="sort-ind"></span></th>' +
      '<th class="sortable num" data-col="16" data-type="num">EV<span class="sort-ind"></span></th>' +
      '<th class="sortable" data-col="17" data-type="text">Outcome<span class="sort-ind"></span></th>' +
      '<th class="sortable num" data-col="18" data-type="num">Win Z Δ<span class="sort-ind"></span></th>' +
      '</tr></thead><tbody>' +
      evRowsHtml +
      '</tbody></table></div></section>',
  ]);
}

export function buildPpmDossierIndexHtml(
  ppmReport: PpmReport,
  gsliveDossierSet: Set<string>,
): string {
  const sharp = ppmReport.sharpPlayers;
  const sharpSet = new Set(sharp.map((p) => p.playerId));
  const coBetLinks = ppmReport.coBetLinks ?? [];
  const coBetEvidence = ppmReport.coBetEvidence ?? [];
  const coBetChains = ppmReport.coBetChains ?? [];
  const coBetSummary = ppmReport.coBetSummary;
  const crossDomainLinksCount = coBetLinks.filter(
    (r) => gsliveDossierSet.has(r.sharpPlayerId) || gsliveDossierSet.has(r.peerPlayerId),
  ).length;
  const gsbuilderOnlyLinksCount = coBetLinks.length - crossDomainLinksCount;
  const chLinked = sharp.filter((p) =>
    p.qualificationChannels.includes('syndicate_linked_peer'),
  ).length;
  const highCount = sharp.filter((p) => p.severity === 'high').length;
  const medCount = sharp.filter((p) => p.severity === 'medium').length;
  const lowCount = sharp.filter((p) => p.severity === 'low').length;
  const watchCount = sharp.filter((p) => p.severity === 'watch').length;
  const chStat = sharp.filter(
    (p) =>
      p.qualificationChannels.includes('stat_edge') ||
      p.qualificationChannels.includes('near_threshold_z'),
  ).length;
  const chLowLeg = sharp.filter((p) => p.qualificationChannels.includes('low_leg_high_z')).length;
  const chProfit = sharp.filter((p) =>
    p.qualificationChannels.includes('high_persistent_profit'),
  ).length;
  const chEv = sharp.filter((p) => p.qualificationChannels.includes('ev_hunter')).length;
  const chGs = sharp.filter((p) =>
    p.qualificationChannels.includes('gslive_flagged_overlap'),
  ).length;
  const totalProfit = sharp.reduce((s, p) => s + p.profit, 0);
  const totalExTop = sharp.reduce((s, p) => s + p.profitExTopLeg, 0);
  const totalEv = sharp.reduce((s, p) => s + p.evSum, 0);
  const totalPosEvLegs = sharp.reduce((s, p) => s + p.positiveEvLegs, 0);
  const agentPeerCount = sharp.filter((p) => p.sameAgentPeers !== '').length;

  const legsByPlayer = new Map<string, PpmLegEvidenceRow[]>();
  for (const leg of ppmReport.dossierLegs) {
    const arr = legsByPlayer.get(leg.playerId) ?? [];
    arr.push(leg);
    legsByPlayer.set(leg.playerId, arr);
  }

  // Group multi-account PPM agent clusters (>=2 qualified profiles under same agent)
  const byAgent = new Map<string, PpmPlayerScoreRow[]>();
  for (const p of sharp) {
    if (!p.agent) continue;
    const arr = byAgent.get(p.agent) ?? [];
    arr.push(p);
    byAgent.set(p.agent, arr);
  }
  const agentClusters = [...byAgent.entries()]
    .filter(([, members]) => members.length >= 2)
    .sort(
      (a, b) =>
        b[1].length - a[1].length ||
        b[1].reduce((s, m) => s + m.profit, 0) - a[1].reduce((s, m) => s + m.profit, 0),
    );

  const clusterCardsHtml = agentClusters
    .map(([agent, members]) => {
      const sumProfit = members.reduce((s, m) => s + m.profit, 0);
      const sumPosEv = members.reduce((s, m) => s + m.positiveEvLegs, 0);
      const sumLegs = members.reduce((s, m) => s + m.legs, 0);
      const memHtml = members
        .map(
          (m) =>
            '<div class="ring-member">' +
            '<a class="player-link" href="' +
            htmlEscape(safeFileName(m.playerId)) +
            '.html">' +
            htmlEscape(m.playerId) +
            '</a> ' +
            severityBadge(m.severity) +
            ' <span class="muted">' +
            m.legs +
            'L' +
            (m.positiveEvLegs > 0 ? ' · ' + m.positiveEvLegs + '+EV' : '') +
            '</span>' +
            '<span class="ring-profit ' +
            pCls(m.profit) +
            '">' +
            htmlEscape(moneySigned(m.profit)) +
            '</span></div>',
        )
        .join('');
      return (
        '<div class="ring-card">' +
        '<div class="ring-head"><div><span class="muted">Agent</span> <b>' +
        htmlEscape(agent) +
        '</b></div>' +
        '<span class="badge badge-watch">' +
        members.length +
        ' profiles</span></div>' +
        '<div class="ring-members">' +
        memHtml +
        '</div>' +
        '<div class="ring-foot muted"><span>' +
        sumLegs +
        ' legs · ' +
        sumPosEv +
        ' +EV</span>' +
        '<span>Combined: <b class="' +
        pCls(sumProfit) +
        '">' +
        htmlEscape(moneySigned(sumProfit)) +
        '</b></span></div></div>'
      );
    })
    .join('');

  const topbar =
    '<header class="topbar"><div class="topbar-inner">' +
    '<div class="brand"><span class="brand-dot"></span><a href="../index.html#gsbuilder" style="color:inherit">Betting Audit</a> <span class="muted">/</span> gsBuilder Sharp Dossiers Showcase</div>' +
    '<nav class="nav-links">' +
    (agentClusters.length > 0
      ? '<a href="#clusters">Agent Clusters (' + agentClusters.length + ')</a>'
      : '') +
    (coBetLinks.length > 0
      ? '<a href="#linkage" style="color:var(--warn)">Co-Bet &amp; IP Linkage (' +
        coBetLinks.length +
        ')</a>'
      : '') +
    '<a href="#spotlight">Spotlight Cards</a>' +
    '<a href="#comparison">Ex-Top Comparison</a>' +
    '<a href="#matrix">Full Matrix</a>' +
    '<a href="../dossiers/index.html">gsLive Dossiers</a>' +
    '<a href="../index.html#gsbuilder">← Dashboard</a>' +
    '</nav></div></header>';

  const spotlightCards = sharp
    .map((p) => {
      const pLegs = legsByPlayer.get(p.playerId) ?? [];
      const href = htmlEscape(safeFileName(p.playerId)) + '.html';
      return (
        '<div class="spot-card" data-severity="' +
        htmlEscape(p.severity) +
        '" data-channels="' +
        htmlEscape(p.qualificationChannels) +
        '">' +
        '<div class="spot-head">' +
        '<div><div class="spot-title"><a href="' +
        href +
        '">' +
        htmlEscape(p.playerId) +
        '</a> ' +
        severityBadge(p.severity) +
        '</div>' +
        '<div class="spot-meta">Agent <b>' +
        htmlEscape(p.agent) +
        '</b> · ' +
        htmlEscape(p.topSport) +
        ' / ' +
        htmlEscape(p.topLeague) +
        '</div></div>' +
        '<div style="text-align:right"><b class="' +
        pCls(p.profit) +
        '" style="font-size:17px">' +
        htmlEscape(moneySigned(p.profit)) +
        '</b><div class="spot-meta">' +
        (p.roi > 0 ? '+' : '') +
        percent(p.roi) +
        ' ROI</div></div>' +
        '</div>' +
        renderSparklineSvg(pLegs) +
        '<div class="spot-kpis">' +
        '<div class="spot-kpi"><span>Legs / W-L</span><b>' +
        p.legs +
        ' (' +
        p.wins +
        '-' +
        p.losses +
        ')</b></div>' +
        '<div class="spot-kpi"><span>Win Z / Prof Z</span><b class="' +
        zCls(Math.max(p.winZ, p.profitZ)) +
        '">' +
        num(p.winZ, 2) +
        ' / ' +
        num(p.profitZ, 2) +
        '</b></div>' +
        '<div class="spot-kpi"><span>Ex-Top / +EV</span><b>' +
        htmlEscape(moneySigned(p.profitExTopLeg)) +
        ' · ' +
        p.positiveEvLegs +
        '+EV</b></div>' +
        '</div>' +
        '<div class="spot-meta">Top: <code>' +
        htmlEscape(p.topMarketId) +
        '</code> <span class="pill">' +
        htmlEscape(p.topMarketKind) +
        '</span> ' +
        htmlEscape(p.topMarket) +
        ' · Ev <code>' +
        htmlEscape(p.topEventId || '—') +
        '</code>' +
        eventMtLinkHtml(p.topEventId) +
        '</div>' +
        '<div>' +
        flagPills(p.qualificationChannels) +
        '</div>' +
        '<div class="spot-foot">' +
        '<span class="muted">gsLive: ' +
        (p.gsliveSeverity === 'not_in_gslive'
          ? 'gsBuilder-only'
          : '<b class="' +
            pCls(p.gsliveProfit) +
            '">' +
            htmlEscape(moneySigned(p.gsliveProfit)) +
            '</b>') +
        (p.sameAgentPeers ? ' · <span class="pill pill-warn">agent peer</span>' : '') +
        '</span>' +
        '<a class="spot-cta" href="' +
        href +
        '">Open Dossier →</a>' +
        '</div></div>'
      );
    })
    .join('');

  const topProfitProfiles = [...sharp]
    .filter((p) => p.profit > 0)
    .sort((a, b) => b.profit - a.profit)
    .slice(0, 30);
  const maxAbs = Math.max(
    ...topProfitProfiles.flatMap((p) => [Math.abs(p.profit), Math.abs(p.profitExTopLeg)]),
    1,
  );
  const cmpRows = topProfitProfiles
    .map((p) => {
      const pPct = Math.max(2, round((Math.max(0, p.profit) / maxAbs) * 100, 1));
      const exPct = Math.max(2, round((Math.abs(p.profitExTopLeg) / maxAbs) * 100, 1));
      return (
        '<div class="cmp-row">' +
        '<div class="cmp-name"><a class="player-link" href="' +
        htmlEscape(safeFileName(p.playerId)) +
        '.html">' +
        htmlEscape(p.playerId) +
        '</a> ' +
        severityBadge(p.severity) +
        '</div>' +
        '<div class="cmp-bars">' +
        '<div class="cmp-track"><div class="cmp-fill cmp-total" style="width:' +
        pPct +
        '%"></div><span class="cmp-txt">' +
        htmlEscape(moneySigned(p.profit)) +
        '</span></div>' +
        '<div class="cmp-track"><div class="cmp-fill ' +
        (p.profitExTopLeg >= 0 ? (p.topWinShare >= 0.5 ? 'cmp-warn' : 'cmp-ex') : 'cmp-neg') +
        '" style="width:' +
        exPct +
        '%"></div><span class="cmp-txt">' +
        htmlEscape(moneySigned(p.profitExTopLeg)) +
        ' ex-top (' +
        percent(p.topWinShare) +
        ' max)</span></div>' +
        '</div></div>'
      );
    })
    .join('');

  const matrixRows = sharp
    .map(
      (p) =>
        '<tr data-severity="' +
        htmlEscape(p.severity) +
        '" data-channels="' +
        htmlEscape(p.qualificationChannels) +
        '" data-bet="' +
        p.risk +
        '" data-result="' +
        p.profit +
        '" data-ev="' +
        p.evSum +
        '" data-outcome="' +
        (p.profit > 0 ? 'win' : 'loss') +
        '">' +
        '<td><a class="player-link" href="' +
        htmlEscape(safeFileName(p.playerId)) +
        '.html">' +
        htmlEscape(p.playerId) +
        '</a></td>' +
        '<td>' +
        htmlEscape(p.agent) +
        '</td>' +
        '<td>' +
        severityBadge(p.severity) +
        '</td>' +
        '<td>' +
        flagPills(p.qualificationChannels) +
        '</td>' +
        '<td><span class="copy-id" data-copy="' +
        htmlEscape(p.topEventId) +
        '">' +
        htmlEscape(p.topEventId || '—') +
        '</span>' +
        eventMtLinkHtml(p.topEventId) +
        '</td>' +
        '<td>' +
        htmlEscape(p.topSport) +
        ' <span class="muted">/ ' +
        htmlEscape(p.topLeague) +
        '</span></td>' +
        '<td class="num" data-sort="' +
        htmlEscape(p.topMarketId) +
        '"><code>' +
        htmlEscape(p.topMarketId) +
        '</code></td>' +
        '<td><span class="pill">' +
        htmlEscape(p.topMarketKind) +
        '</span> ' +
        htmlEscape(p.topMarket) +
        '</td>' +
        '<td class="num">' +
        p.legs +
        '</td>' +
        '<td class="num ' +
        pCls(p.profit) +
        '" data-sort="' +
        p.profit +
        '">' +
        htmlEscape(moneySigned(p.profit)) +
        '</td>' +
        '<td class="num ' +
        pCls(p.profitExTopLeg) +
        '" data-sort="' +
        p.profitExTopLeg +
        '">' +
        htmlEscape(moneySigned(p.profitExTopLeg)) +
        '</td>' +
        '<td class="num" data-sort="' +
        p.topWinShare +
        '">' +
        miniBar(p.topWinShare, p.topWinShare >= 0.5 ? 'warn' : 'accent') +
        '</td>' +
        '<td class="num ' +
        zCls(p.winZ) +
        '" data-sort="' +
        p.winZ +
        '">' +
        num(p.winZ, 2) +
        '</td>' +
        '<td class="num ' +
        zCls(p.profitZ) +
        '" data-sort="' +
        p.profitZ +
        '">' +
        num(p.profitZ, 2) +
        '</td>' +
        '<td class="num ' +
        pCls(p.evSum) +
        '" data-sort="' +
        p.evSum +
        '">' +
        htmlEscape(moneySigned(p.evSum)) +
        '</td>' +
        '<td class="num">' +
        p.positiveEvLegs +
        '</td>' +
        '<td class="num">' +
        p.longestWinStreak +
        '</td>' +
        '<td class="num ' +
        pCls(p.gsliveProfit) +
        '" data-sort="' +
        p.gsliveProfit +
        '">' +
        (p.gsliveSeverity === 'not_in_gslive'
          ? '<span class="muted">gsBuilder-only</span>'
          : gsliveDossierSet.has(p.playerId)
            ? '<a href="../dossiers/' +
              htmlEscape(safeFileName(p.playerId)) +
              '.html">' +
              htmlEscape(moneySigned(p.gsliveProfit)) +
              '</a>'
            : htmlEscape(moneySigned(p.gsliveProfit))) +
        '</td>' +
        '<td class="num ' +
        pCls(p.combinedProfit) +
        '" data-sort="' +
        p.combinedProfit +
        '">' +
        htmlEscape(moneySigned(p.combinedProfit)) +
        '</td>' +
        '<td>' +
        flagPills(p.flags) +
        '</td></tr>',
    )
    .join('');

  return shell('gsBuilder Sharp Player Dossiers Showcase', topbar, [
    '<div class="hero">',
    '<h1>gsBuilder Sharp Player Dossiers Showcase <span class="badge badge-watch">' +
      sharp.length +
      ' profiles</span></h1>',
    '<p class="subhead">Domain: <code>' +
      AUDIT_DOMAINS.gsbuilder.managerToolsHost +
      '</code> (Props &amp; Parlays / PPM) · 5-channel multi-signal qualification (<b>Statistical Edge</b> Z≥2.0 / CUSUM, <b>Low-Leg High-Z Burst</b> 5–9 legs, <b>High Persistent Profit</b> ≥$1k / ≥$750 ex-top, <b>Bookmaker +EV Hunters</b>, and <b>Cross-Domain gsLive Flagged Overlap</b>) — 100% of profiles surfaced in <code>#gsbuilder</code> have an individual dossier.</p>',
    '</div>',

    '<div class="cards">',
    '<div class="card card-watch"><span class="card-label">gsBuilder Dossiers (All Tiers)</span><b>' +
      sharp.length +
      '</b><span class="card-sub">' +
      highCount +
      ' high · ' +
      medCount +
      ' med · ' +
      lowCount +
      ' low · ' +
      watchCount +
      ' watch</span></div>',
    '<div class="card card-pos"><span class="card-label">Combined gsBuilder Profit</span><b class="' +
      pCls(totalProfit) +
      '">' +
      htmlEscape(moneySigned(totalProfit)) +
      '</b><span class="card-sub">Ex-top leg: ' +
      htmlEscape(moneySigned(totalExTop)) +
      '</span></div>',
    '<div class="card card-warn"><span class="card-label">Book EV vs. Realized Alpha</span><b>' +
      htmlEscape(moneySigned(totalProfit - totalEv)) +
      '</b><span class="card-sub">Book EV ' +
      htmlEscape(moneySigned(totalEv)) +
      ' · ' +
      totalPosEvLegs +
      ' +EV legs</span></div>',
    '<div class="card card-accent"><span class="card-label">Multi-Account Agent Clusters</span><b>' +
      agentClusters.length +
      '</b><span class="card-sub">' +
      agentPeerCount +
      ' profiles share agent with a peer</span></div>',
    '</div>',

    ...(agentClusters.length > 0
      ? [
          '<section id="clusters"><h2>Same-Agent gsBuilder Clusters (' +
            agentClusters.length +
            ' rings)</h2>',
          '<div class="ring-grid">' + clusterCardsHtml + '</div>',
          '</section>',
        ]
      : []),

    ...(coBetLinks.length > 0
      ? [
          '<section id="linkage"><h2>gsBuilder (PPM) Matching-Play Lead/Lag (Before vs. After) &amp; IP Cross-Reference Monitor (' +
            coBetLinks.length +
            ' pairs)</h2>',
          '<p class="subhead" style="margin-bottom:14px">Cross-references every exact gsBuilder (PPM) play (<code>Event ID + Market ID + Period + Side + Figure + Prop</code>) across all <b>' +
            ppmReport.summary.players.toLocaleString('en-US') +
            '</b> gsBuilder accounts against the <b>' +
            sharp.length +
            '</b> sharp profiles, measuring whether each linked peer bets <b>BEFORE</b> (potential leader / steam source, negative Δt) or <b>AFTER</b> (follower / copycat, positive Δt), fused with <b>gsLive + 50-col gsBuilder IP addresses</b> (<b>' +
            (coBetSummary?.sharpsWithIpCoverage ?? 0) +
            '/' +
            sharp.length +
            '</b> sharps have IP coverage · <b>' +
            crossDomainLinksCount +
            '</b> pairs overlap gsLive dossiers).</p>',
          '<div class="cards">' +
            '<div class="card card-warn"><span class="card-label">Firing Chains / Pairs</span><b>' +
            coBetChains.length +
            ' / ' +
            coBetLinks.length +
            '</b><span class="card-sub">' +
            (coBetSummary?.tightSync60sPairs ?? 0) +
            ' tight-sync (≤60s) · ' +
            (coBetSummary?.promotedShadowPeers ?? 0) +
            ' shadow peers promoted to dossiers</span></div>' +
            '<div class="card card-warn"><span class="card-label">Peer Bets BEFORE Sharp</span><b>' +
            (coBetSummary?.peerBeforeLeaders ?? 0) +
            '</b><span class="card-sub">Potential leaders / earlier steam accounts</span></div>' +
            '<div class="card card-accent"><span class="card-label">Peer Bets AFTER Sharp</span><b>' +
            (coBetSummary?.peerAfterFollowers ?? 0) +
            '</b><span class="card-sub">Followers / copycats (' +
            (coBetSummary?.simultaneousPairs ?? 0) +
            ' simultaneous)</span></div>' +
            '<div class="card card-neg"><span class="card-label">IP Cross-Ref Matches</span><b>' +
            (coBetSummary?.dedicatedIpMatches ?? 0) +
            ' ded · ' +
            (coBetSummary?.relayIpMatches ?? 0) +
            ' relay</b><span class="card-sub">Dedicated residential/office vs. Apple/CGNAT relay</span></div>' +
            '</div>',
          ...(coBetChains.length > 0
            ? [
                '<h3 style="margin-top:8px">Directed Firing-Order Syndicate Chains (' +
                  coBetChains.length +
                  ' rings — ordered 1st leader → followers)</h3>' +
                  renderChainCardsHtml(coBetChains, sharpSet, gsliveDossierSet),
              ]
            : []),
          '<h3 style="margin-top:16px">All Monitored Co-Betting &amp; IP Cross-Reference Pairs (' +
            coBetLinks.length +
            ')</h3>',
          '<div class="toolbar">' +
            '<input type="search" class="search-input" data-search-for="ppm-cobet-monitor" placeholder="Search sharp, peer, agent, IP, group, event ID…">' +
            '<div class="filter-group" data-filter-for="ppm-cobet-monitor" data-filter-attr="data-role">' +
            '<button type="button" class="filter-btn active" data-filter-val="all">All Timing</button>' +
            '<button type="button" class="filter-btn" data-filter-val="peer_before_leader">Peer BEFORE (' +
            (coBetSummary?.peerBeforeLeaders ?? 0) +
            ')</button>' +
            '<button type="button" class="filter-btn" data-filter-val="peer_after_follower">Peer AFTER (' +
            (coBetSummary?.peerAfterFollowers ?? 0) +
            ')</button>' +
            '<button type="button" class="filter-btn" data-filter-val="simultaneous">Simultaneous (' +
            (coBetSummary?.simultaneousPairs ?? 0) +
            ')</button>' +
            '<button type="button" class="filter-btn" data-filter-val="mixed">Mixed</button>' +
            '<button type="button" class="filter-btn" data-filter-val="ip_only">IP Only</button>' +
            '</div>' +
            '<div class="filter-group" data-filter-for="ppm-cobet-monitor" data-filter-attr="data-ip">' +
            '<button type="button" class="filter-btn active" data-filter-val="all">All Link Types</button>' +
            '<button type="button" class="filter-btn" data-filter-val="dedicated_ip">Dedicated IP (' +
            (coBetSummary?.dedicatedIpMatches ?? 0) +
            ')</button>' +
            '<button type="button" class="filter-btn" data-filter-val="relay_ip">Relay IP (' +
            (coBetSummary?.relayIpMatches ?? 0) +
            ')</button>' +
            '<button type="button" class="filter-btn" data-filter-val="same_agent">Same Agent</button>' +
            '</div>' +
            '<div class="filter-group" data-filter-for="ppm-cobet-monitor" data-filter-attr="data-domain">' +
            '<button type="button" class="filter-btn active" data-filter-val="all">All Domains</button>' +
            '<button type="button" class="filter-btn" data-filter-val="cross_domain">gsBuilder + gsLive (' +
            crossDomainLinksCount +
            ')</button>' +
            '<button type="button" class="filter-btn" data-filter-val="gsbuilder_only">gsBuilder Only (' +
            gsbuilderOnlyLinksCount +
            ')</button>' +
            '</div>' +
            '<button type="button" class="export-btn" data-export-for="ppm-cobet-monitor" data-export-name="gsbuilder-cobet-ip-linkage.csv">Export visible CSV</button>' +
            '<span class="row-count muted" data-count-for="ppm-cobet-monitor">Showing ' +
            coBetLinks.length +
            ' of ' +
            coBetLinks.length +
            '</span></div>',
          '<div class="table-wrap"><table id="ppm-cobet-monitor" data-table><thead><tr>' +
            '<th class="sortable" data-col="0" data-type="text">Sharp Profile<span class="sort-ind"></span></th>' +
            '<th class="sortable" data-col="1" data-type="text">Matching Peer<span class="sort-ind"></span></th>' +
            '<th class="sortable" data-col="2" data-type="text">Timing &amp; Mechanism<span class="sort-ind"></span></th>' +
            '<th class="sortable" data-col="3" data-type="num">Before / After<span class="sort-ind"></span></th>' +
            '<th class="sortable num" data-col="4" data-type="num">Median Δt<span class="sort-ind"></span></th>' +
            '<th class="sortable num" data-col="5" data-type="num">Min Δt<span class="sort-ind"></span></th>' +
            '<th class="sortable num" data-col="6" data-type="num">Matching Plays<span class="sort-ind"></span></th>' +
            '<th class="sortable" data-col="7" data-type="num">Price Impact<span class="sort-ind"></span></th>' +
            '<th class="sortable num" data-col="8" data-type="num">Shared Play P&amp;L<span class="sort-ind"></span></th>' +
            '<th class="sortable" data-col="9" data-type="text">IP Cross-Ref<span class="sort-ind"></span></th>' +
            '<th class="sortable" data-col="10" data-type="text">Agent / Group<span class="sort-ind"></span></th>' +
            '<th class="sortable num" data-col="11" data-type="num">Peer gsBuilder P&amp;L<span class="sort-ind"></span></th>' +
            '<th class="sortable num" data-col="12" data-type="num">Conf.<span class="sort-ind"></span></th>' +
            '</tr></thead><tbody>' +
            renderCoBetLinkRowsHtml(coBetLinks, sharpSet, gsliveDossierSet, true) +
            '</tbody></table></div>',
          ...(coBetEvidence.length > 0
            ? [
                '<h3 id="cobet-plays" style="margin-top:22px">Side-by-Side Play-by-Play Co-Bet Evidence Ledger (' +
                  coBetEvidence.length +
                  ' tightest high-confidence matches)</h3>',
                renderCoBetEvidenceTableHtml(
                  'ppm-cobet-plays',
                  coBetEvidence,
                  sharpSet,
                  gsliveDossierSet,
                  'gsbuilder-cobet-evidence.csv',
                ),
              ]
            : []),
          '</section>',
        ]
      : []),

    '<section id="spotlight"><h2>Profile Showcase (' + sharp.length + ' Dossiers)</h2>',
    '<div class="toolbar">' +
      '<input type="search" class="search-input" data-search-for="ppm-spotlight-grid" placeholder="Filter spotlight cards by player, agent, sport, market, event ID…">' +
      '<div class="filter-group" data-filter-for="ppm-spotlight-grid" data-filter-attr="data-severity">' +
      '<button type="button" class="filter-btn active" data-filter-val="all">All (' +
      sharp.length +
      ')</button>' +
      '<button type="button" class="filter-btn" data-filter-val="high">High (' +
      highCount +
      ')</button>' +
      '<button type="button" class="filter-btn" data-filter-val="medium">Medium (' +
      medCount +
      ')</button>' +
      '<button type="button" class="filter-btn" data-filter-val="low">Low (' +
      lowCount +
      ')</button>' +
      '<button type="button" class="filter-btn" data-filter-val="watch">Watch (' +
      watchCount +
      ')</button>' +
      '</div>' +
      '<div class="filter-group" data-filter-for="ppm-spotlight-grid" data-filter-attr="data-channels">' +
      '<button type="button" class="filter-btn active" data-filter-val="all">All Channels</button>' +
      '<button type="button" class="filter-btn" data-filter-val="stat_edge">Stat Edge</button>' +
      '<button type="button" class="filter-btn" data-filter-val="near_threshold_z">Near Z (2.0–2.5)</button>' +
      '<button type="button" class="filter-btn" data-filter-val="low_leg_high_z">Low-Leg (' +
      chLowLeg +
      ')</button>' +
      '<button type="button" class="filter-btn" data-filter-val="high_persistent_profit">High Profit (' +
      chProfit +
      ')</button>' +
      '<button type="button" class="filter-btn" data-filter-val="ev_hunter">+EV Hunter (' +
      chEv +
      ')</button>' +
      '<button type="button" class="filter-btn" data-filter-val="gslive_flagged_overlap">gsLive Overlap (' +
      chGs +
      ')</button>' +
      '<button type="button" class="filter-btn" data-filter-val="syndicate_linked_peer">Linked Peer (' +
      chLinked +
      ')</button>' +
      '</div>' +
      '<span class="row-count muted" data-count-for="ppm-spotlight-grid">Showing ' +
      sharp.length +
      ' of ' +
      sharp.length +
      '</span></div>',
    '<div class="spotlight-grid" id="ppm-spotlight-grid">' + spotlightCards + '</div>',
    '</section>',

    '<section id="comparison"><div class="chart-card"><div class="chart-head"><h3>Top 30 Profitable gsBuilder Profiles: Total Profit vs. Ex-Top Leg</h3>' +
      '<div class="legend"><span class="dot dot-total"></span>Total profit <span class="dot dot-ex"></span>Ex-top leg <span class="dot dot-warn"></span>≥50% single-leg share</div></div>' +
      '<div class="cmp-list">' +
      cmpRows +
      '</div></div></section>',

    '<section id="matrix"><h2>Full gsBuilder Qualified Triage Matrix (' +
      sharp.length +
      ' profiles · Stat ' +
      chStat +
      ' · Low-Leg ' +
      chLowLeg +
      ' · Profit ' +
      chProfit +
      ' · +EV ' +
      chEv +
      ' · gsLive ' +
      chGs +
      ')</h2>',
    '<div class="toolbar">' +
      '<input type="search" class="search-input" data-search-for="ppm-dossier-matrix" placeholder="Search player, agent, event ID, sport, league, market ID, kind, channel, flag…">' +
      '<div class="filter-group" data-filter-for="ppm-dossier-matrix" data-filter-attr="data-severity">' +
      '<button type="button" class="filter-btn active" data-filter-val="all">All</button>' +
      '<button type="button" class="filter-btn" data-filter-val="high">High (' +
      highCount +
      ')</button>' +
      '<button type="button" class="filter-btn" data-filter-val="medium">Medium (' +
      medCount +
      ')</button>' +
      '<button type="button" class="filter-btn" data-filter-val="low">Low (' +
      lowCount +
      ')</button>' +
      '<button type="button" class="filter-btn" data-filter-val="watch">Watch (' +
      watchCount +
      ')</button>' +
      '</div>' +
      '<div class="filter-group" data-filter-for="ppm-dossier-matrix" data-filter-attr="data-channels">' +
      '<button type="button" class="filter-btn active" data-filter-val="all">All Channels</button>' +
      '<button type="button" class="filter-btn" data-filter-val="stat_edge">Stat Edge</button>' +
      '<button type="button" class="filter-btn" data-filter-val="near_threshold_z">Near Z</button>' +
      '<button type="button" class="filter-btn" data-filter-val="low_leg_high_z">Low-Leg</button>' +
      '<button type="button" class="filter-btn" data-filter-val="high_persistent_profit">High Profit</button>' +
      '<button type="button" class="filter-btn" data-filter-val="ev_hunter">+EV Hunter</button>' +
      '<button type="button" class="filter-btn" data-filter-val="gslive_flagged_overlap">gsLive Overlap</button>' +
      '<button type="button" class="filter-btn" data-filter-val="syndicate_linked_peer">Linked Peer</button>' +
      '</div>' +
      '<button type="button" class="export-btn" data-export-for="ppm-dossier-matrix" data-export-name="gsbuilder-sharp-dossiers.csv">Export visible CSV</button>' +
      '<span class="row-count muted" data-count-for="ppm-dossier-matrix">Showing ' +
      sharp.length +
      ' of ' +
      sharp.length +
      '</span></div>',
    '<div class="table-wrap"><table id="ppm-dossier-matrix" data-table><thead><tr>' +
      '<th class="sortable" data-col="0" data-type="text">Player<span class="sort-ind"></span></th>' +
      '<th class="sortable" data-col="1" data-type="text">Agent<span class="sort-ind"></span></th>' +
      '<th class="sortable" data-col="2" data-type="text">Tier<span class="sort-ind"></span></th>' +
      '<th class="sortable" data-col="3" data-type="text">Channels<span class="sort-ind"></span></th>' +
      '<th class="sortable" data-col="4" data-type="text">Top Event ID<span class="sort-ind"></span></th>' +
      '<th class="sortable" data-col="5" data-type="text">Sport / League<span class="sort-ind"></span></th>' +
      '<th class="sortable num" data-col="6" data-type="num">Mkt ID<span class="sort-ind"></span></th>' +
      '<th class="sortable" data-col="7" data-type="text">Kind &amp; Market<span class="sort-ind"></span></th>' +
      '<th class="sortable num" data-col="8" data-type="num">Legs<span class="sort-ind"></span></th>' +
      '<th class="sortable num" data-col="9" data-type="num">Profit<span class="sort-ind"></span></th>' +
      '<th class="sortable num" data-col="10" data-type="num">Ex-top<span class="sort-ind"></span></th>' +
      '<th class="sortable num" data-col="11" data-type="num">Top-win %<span class="sort-ind"></span></th>' +
      '<th class="sortable num" data-col="12" data-type="num">Win Z<span class="sort-ind"></span></th>' +
      '<th class="sortable num" data-col="13" data-type="num">Profit Z<span class="sort-ind"></span></th>' +
      '<th class="sortable num" data-col="14" data-type="num">Book EV<span class="sort-ind"></span></th>' +
      '<th class="sortable num" data-col="15" data-type="num">+EV<span class="sort-ind"></span></th>' +
      '<th class="sortable num" data-col="16" data-type="num">Streak<span class="sort-ind"></span></th>' +
      '<th class="sortable num" data-col="17" data-type="num">gsLive<span class="sort-ind"></span></th>' +
      '<th class="sortable num" data-col="18" data-type="num">Combined<span class="sort-ind"></span></th>' +
      '<th class="sortable" data-col="19" data-type="text">Flags<span class="sort-ind"></span></th>' +
      '</tr></thead><tbody>' +
      matrixRows +
      '</tbody></table></div></section>',
  ]);
}
