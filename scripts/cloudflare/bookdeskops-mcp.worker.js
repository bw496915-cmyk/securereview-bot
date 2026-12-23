const TOOLS = [
  {
    name: 'r2_list_reports',
    description: 'List objects in sportsdesk-ops-reports R2 bucket by optional prefix.',
    inputSchema: {
      type: 'object',
      properties: {
        prefix: { type: 'string', default: '' },
        limit: { type: 'integer', minimum: 1, maximum: 500, default: 100 },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'r2_head_object',
    description:
      'Read R2 object metadata (size, uploaded, etag, customMetadata) without downloading body.',
    inputSchema: {
      type: 'object',
      properties: { key: { type: 'string' } },
      required: ['key'],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'r2_get_json_report',
    description: 'Fetch and parse a JSON object from sportsdesk-ops-reports R2.',
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string' },
        maxBytes: { type: 'integer', default: 262144 },
      },
      required: ['key'],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'r2_feed_freshness',
    description: 'Check upload age in minutes for R2 keys against maxAgeMinutes SLA.',
    inputSchema: {
      type: 'object',
      properties: {
        keys: { type: 'array', items: { type: 'string' } },
        maxAgeMinutes: { type: 'number', default: 60 },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'wager_search',
    description:
      'Search live wagers and bet-ticker R2 snapshots by customerId or rotNum (substring match over the whole row; no state/date filters, extra arguments are ignored). Each source includes additive freshness/warnings metadata when row timestamps are stale. For typed filters (state/from/to) with explicit errors use wager_query; for columns use wager_describe.',
    inputSchema: {
      type: 'object',
      properties: {
        customerId: { type: 'string' },
        rotNum: { type: 'string' },
        limit: { type: 'integer', default: 50 },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'wager_query',
    description:
      'Typed, client-side filter over the two R2 snapshots (live-wagers/latest.json, f402-bet-ticker/latest.json). Supported filters: customerId (exact, case-insensitive), rotNum (#rotation in ShortDesc), state, from, to (snapshot-local timestamps, no zone; compared to InsertDateTime), limit (1-200, default 50). Unknown filters return UNSUPPORTED_FILTERS. A filter whose column is absent from every snapshot returns FILTER_FIELD_MISSING. Zero matches return matchedCount 0 with a message. Includes additive freshness/warnings when row content dates are older than today. Rows exist only in these snapshots; there is no ledger/history query.',
    inputSchema: {
      type: 'object',
      properties: {
        customerId: { type: 'string' },
        rotNum: {
          type: 'string',
          description: 'Rotation digits, e.g. "901" (numbers also accepted)',
        },
        state: {
          type: 'string',
          description:
            'Matched against a state/status column if a snapshot has one; today neither snapshot does.',
        },
        from: {
          type: 'string',
          description: 'YYYY-MM-DD or YYYY-MM-DD[T ]HH:MM[:SS[.sss]], snapshot-local, inclusive',
        },
        to: {
          type: 'string',
          description:
            'YYYY-MM-DD (whole day inclusive) or YYYY-MM-DD[T ]HH:MM[:SS[.sss]], snapshot-local, inclusive',
        },
        limit: { type: 'integer', minimum: 1, maximum: 200, default: 50 },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'wager_describe',
    description:
      'Describe the two wager snapshots: row array key, row counts, columns with types, state column and values (if any), InsertDateTime range, and content freshness warnings. Returns no row contents.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'customer_pattern_search',
    description:
      'Search customer-patterns/latest.json in R2 by exact customerId, substring query (matches customerId, agentId, masterAgentId, ringClusterId, styles), style (e.g. closing_line_sharp), or ringClusterId. Returns totalRows, matchedCount (all matching rows), returnedCount, matched (up to limit), and freshness/warnings metadata.',
    inputSchema: {
      type: 'object',
      properties: {
        customerId: { type: 'string' },
        query: { type: 'string' },
        style: { type: 'string' },
        ringClusterId: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 200, default: 50 },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'ops_freshness_summary',
    description:
      'Single-call SLA freshness audit across 15 known sportsdesk-ops-reports R2 keys (live, rollup, manifest, and legacy) plus capture-health/latest.json inline. Note: checks R2 upload age; pair with wager_describe for row content date windows.',
    inputSchema: {
      type: 'object',
      properties: {
        slaMinutes: { type: 'number', minimum: 1, maximum: 10080, default: 60 },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'gslive_tally_summary',
    description:
      'Read gslive-tally/latest.json pointer, its referenced rollup JSON, and wagers-by-state/latest.json in one call (note: manifests/gslive-tally/latest is not used).',
    inputSchema: {
      type: 'object',
      properties: {
        includeCells: { type: 'boolean', default: true },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'f402_pending_summary',
    description:
      'Read f402-pending/latest.json rollup cells with optional sport, rotation, and period filters, sorted by totalStakeCents descending.',
    inputSchema: {
      type: 'object',
      properties: {
        sport: { type: 'string' },
        rotation: { type: 'string' },
        period: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 200, default: 50 },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'agent_lookup',
    description:
      'Look up an agent in agent-index/latest.json and agent-tree/latest.json by exact agentId, substring query, or return hierarchy summary (roots and collisions).',
    inputSchema: {
      type: 'object',
      properties: {
        agentId: { type: 'string' },
        query: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 50, default: 20 },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
];

const WORKER_VERSION = '1.2.3';

const WAGER_SOURCES = ['live-wagers/latest.json', 'f402-bet-ticker/latest.json'];
const WAGER_QUERY_FILTERS = ['customerId', 'rotNum', 'state', 'from', 'to', 'limit'];
const ROW_ARRAY_KEYS = [
  'wagers',
  'tickets',
  'items',
  'LIST',
  'data',
  'rows',
  'customers',
  'patterns',
];
const STATE_COLUMNS = [
  'state',
  'State',
  'STATE',
  'status',
  'Status',
  'WagerStatus',
  'TicketStatus',
  'Result',
];
const DATE_COLUMNS = ['InsertDateTime', 'placedAt', 'placed_at', 'AcceptedDateTime'];

class ToolError extends Error {
  constructor(code, message, details = {}) {
    super(code + ': ' + message);
    this.payload = { error: { code, message, ...details } };
  }
}

function isoAgeMinutes(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const v = value.trim();
  const hasZone = /Z$|[+-]\d{2}:?\d{2}$/.test(v);
  const ms = Date.parse(hasZone ? v : v.replace(' ', 'T') + 'Z');
  if (!Number.isFinite(ms)) return null;
  return Math.round(((Date.now() - ms) / 60000) * 100) / 100;
}

function buildFreshnessMeta(opts = {}) {
  const slaMinutes =
    typeof opts.slaMinutes === 'number' && opts.slaMinutes > 0 ? opts.slaMinutes : 60;
  const uploadedAgeMinutes = isoAgeMinutes(opts.uploadedAt);
  const generatedAgeMinutes = isoAgeMinutes(opts.generatedAt);
  const uploadAges = [uploadedAgeMinutes, generatedAgeMinutes].filter((n) => typeof n === 'number');
  const bestUploadAge = uploadAges.length ? Math.min(...uploadAges) : null;
  const uploadStale = bestUploadAge !== null && bestUploadAge > slaMinutes;
  const contentMaxDate =
    typeof opts.contentMaxDate === 'string' && /^\d{4}-\d{2}-\d{2}/.test(opts.contentMaxDate)
      ? opts.contentMaxDate.slice(0, 10)
      : null;
  const todayUtc = new Date().toISOString().slice(0, 10);
  const contentStale = Boolean(contentMaxDate && contentMaxDate < todayUtc);
  const warnings = [];
  if (uploadStale) {
    const refAge =
      generatedAgeMinutes !== null && generatedAgeMinutes >= bestUploadAge
        ? generatedAgeMinutes
        : uploadedAgeMinutes;
    const ageDays = refAge / 1440;
    warnings.push(
      (opts.label || 'Snapshot') +
        ' is stale: snapshot age ' +
        (ageDays >= 1 ? '~' + ageDays.toFixed(1) + ' days' : Math.round(refAge) + ' min') +
        ' exceeds SLA of ' +
        slaMinutes +
        ' min (generatedAt=' +
        (opts.generatedAt || 'n/a') +
        ', uploaded=' +
        (opts.uploadedAt || 'n/a') +
        '). Do not treat as current behavior.',
    );
  }
  if (contentStale) {
    warnings.push(
      'Row content window ends at ' +
        contentMaxDate +
        ' (before today ' +
        todayUtc +
        ") even if the R2 object upload is recent — these are historical window rows, not today's live wagers.",
    );
  }
  return {
    checkedAt: new Date().toISOString(),
    slaMinutes,
    uploadedAt: opts.uploadedAt ?? null,
    generatedAt: opts.generatedAt ?? null,
    uploadedAgeMinutes,
    generatedAgeMinutes,
    contentMaxDate,
    uploadStale,
    contentStale,
    stale: uploadStale || contentStale,
    warnings,
  };
}

function withFreshness(out, opts) {
  const meta = buildFreshnessMeta(opts || {});
  const result = { ...out, freshness: meta };
  if (meta.warnings.length) result.warnings = meta.warnings;
  return result;
}

function snapshotRows(raw) {
  if (Array.isArray(raw)) return { rowsKey: '(root array)', rows: raw };
  for (const k of ROW_ARRAY_KEYS)
    if (raw && Array.isArray(raw[k])) return { rowsKey: k, rows: raw[k] };
  return { rowsKey: null, rows: [] };
}

async function loadWagerSnapshots(bucket) {
  return Promise.all(
    WAGER_SOURCES.map(async (key) => {
      const obj = await bucket.get(key);
      if (!obj) return { key, exists: false, uploaded: null, rowsKey: null, rows: [] };
      const raw = await obj.json();
      const { rowsKey, rows } = snapshotRows(raw);
      const topKeys = raw && !Array.isArray(raw) ? Object.keys(raw) : [];
      const asOf = raw?._meta?.asOf ?? raw?.observedAt ?? raw?.generatedAt ?? null;
      return { key, exists: true, uploaded: obj.uploaded, asOf, rowsKey, rows, topKeys };
    }),
  );
}

function firstColumn(rows, candidates) {
  for (const c of candidates)
    if (rows.some((r) => r && typeof r === 'object' && r[c] != null)) return c;
  return null;
}

// Snapshot timestamps carry no zone (e.g. "2026-12-12 08:24:24.227"); compare as normalized naive strings.
function normTs(v) {
  if (typeof v !== 'string') return null;
  const m = v
    .trim()
    .match(/^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?)?$/);
  if (!m) return null;
  return {
    date: m[1],
    ts:
      m[1] +
      'T' +
      (m[2] ?? '00') +
      ':' +
      (m[3] ?? '00') +
      ':' +
      (m[4] ?? '00') +
      '.' +
      (m[5] ?? '0').padEnd(3, '0'),
    dateOnly: m[2] == null,
  };
}

function rotOf(row) {
  const d =
    typeof row?.ShortDesc === 'string'
      ? row.ShortDesc
      : typeof row?.description === 'string'
        ? row.description
        : '';
  return [...d.replace(/&#x?[0-9a-f]+;/gi, ' ').matchAll(/#(\d+)/g)].map((m) => m[1]);
}

function validateWagerQuery(args) {
  if (args == null || typeof args !== 'object' || Array.isArray(args))
    throw new ToolError('INVALID_FILTER_VALUE', 'arguments must be an object');
  const unsupported = Object.keys(args).filter((k) => !WAGER_QUERY_FILTERS.includes(k));
  if (unsupported.length) {
    throw new ToolError(
      'UNSUPPORTED_FILTERS',
      'Filters not supported by wager_query: ' +
        unsupported.join(', ') +
        '. Rows exist only in the R2 snapshot files.',
      { unsupported, supported: WAGER_QUERY_FILTERS },
    );
  }
  const bad = (field, why) => {
    throw new ToolError('INVALID_FILTER_VALUE', field + ' ' + why, {
      field,
      supported: WAGER_QUERY_FILTERS,
    });
  };
  const q = {};
  if (args.customerId != null) {
    if (typeof args.customerId !== 'string' || !args.customerId.trim())
      bad('customerId', 'must be a non-empty string');
    q.customerId = args.customerId.trim().toUpperCase();
  }
  if (args.rotNum != null) {
    const r = String(args.rotNum).trim().replace(/^#/, '');
    if (!/^\d+$/.test(r)) bad('rotNum', 'must be digits');
    q.rotNum = String(Number(r));
  }
  if (args.state != null) {
    if (typeof args.state !== 'string' || !args.state.trim())
      bad('state', 'must be a non-empty string');
    q.state = args.state.trim().toLowerCase();
  }
  for (const f of ['from', 'to']) {
    if (args[f] == null) continue;
    const n = normTs(args[f]);
    if (!n)
      bad(f, 'must be YYYY-MM-DD or YYYY-MM-DD[T ]HH:MM[:SS[.sss]] with no zone (snapshot-local)');
    q[f] = f === 'to' && n.dateOnly ? n.date + 'T23:59:59.999' : n.ts;
  }
  if (q.from && q.to && q.from > q.to) bad('from', 'is after to');
  if (args.limit != null) {
    if (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > 200)
      bad('limit', 'must be an integer 1-200');
  }
  q.limit = args.limit ?? 50;
  return q;
}

async function wagerQuery(bucket, args) {
  const q = validateWagerQuery(args);
  const snaps = await loadWagerSnapshots(bucket);
  const stateCol = new Map(snaps.map((s) => [s.key, firstColumn(s.rows, STATE_COLUMNS)]));
  const dateCol = new Map(snaps.map((s) => [s.key, firstColumn(s.rows, DATE_COLUMNS)]));
  const missing = [];
  if (q.state && ![...stateCol.values()].some(Boolean))
    missing.push({ filter: 'state', lookedFor: STATE_COLUMNS });
  if ((q.from || q.to) && ![...dateCol.values()].some(Boolean))
    missing.push({ filter: q.from ? 'from' : 'to', lookedFor: DATE_COLUMNS });
  if (
    q.customerId &&
    !snaps.some((s) => s.rows.some((r) => (r && r.CustomerID != null) || r?.customerId != null))
  )
    missing.push({ filter: 'customerId', lookedFor: ['CustomerID', 'customerId'] });
  if (missing.length) {
    throw new ToolError(
      'FILTER_FIELD_MISSING',
      'No snapshot row has a column for: ' +
        missing.map((m) => m.filter).join(', ') +
        '. Call wager_describe for available columns.',
      {
        missing,
        sources: snaps.map((s) => ({
          key: s.key,
          exists: s.exists,
          rowsKey: s.rowsKey,
          totalRows: s.rows.length,
        })),
        supported: WAGER_QUERY_FILTERS,
      },
    );
  }
  const sources = [];
  const matched = [];
  let matchedCount = 0;
  let overallContentMaxDate = null;
  for (const s of snaps) {
    const sc = stateCol.get(s.key),
      dc = dateCol.get(s.key);
    const notes = [];
    let minDate = null,
      maxDate = null;
    if (!s.exists) notes.push('snapshot missing');
    else if (!s.rowsKey)
      notes.push('no row array (aggregate-only keys: ' + s.topKeys.join(', ') + ')');
    if (q.state && s.rows.length && !sc)
      notes.push('no state column; every row excluded by state filter');
    if ((q.from || q.to) && s.rows.length && !dc)
      notes.push('no date column; every row excluded by from/to filter');
    let n = 0;
    for (const r of s.rows) {
      if (!r || typeof r !== 'object') continue;
      if (dc) {
        const rawTs = String(r[dc] ?? '');
        const norm = normTs(rawTs.replace('Z', ''));
        const d = norm ? norm.date : /^\d{4}-\d{2}-\d{2}/.test(rawTs) ? rawTs.slice(0, 10) : null;
        if (d) {
          if (!minDate || d < minDate) minDate = d;
          if (!maxDate || d > maxDate) maxDate = d;
        }
      }
      if (
        q.customerId &&
        String(r.CustomerID ?? r.customerId ?? '')
          .trim()
          .toUpperCase() !== q.customerId
      )
        continue;
      if (q.rotNum && !rotOf(r).some((x) => String(Number(x)) === q.rotNum)) continue;
      if (
        q.state &&
        (!sc ||
          String(r[sc] ?? '')
            .trim()
            .toLowerCase() !== q.state)
      )
        continue;
      if (q.from || q.to) {
        const t = dc ? normTs(String(r[dc] ?? '').replace('Z', ''))?.ts : null;
        if (!t || (q.from && t < q.from) || (q.to && t > q.to)) continue;
      }
      n++;
      if (matched.length < q.limit) matched.push({ source: s.key, ...r });
    }
    if (maxDate && (!overallContentMaxDate || maxDate > overallContentMaxDate))
      overallContentMaxDate = maxDate;
    matchedCount += n;
    sources.push({
      key: s.key,
      exists: s.exists,
      uploaded: s.uploaded ?? null,
      asOf: s.asOf ?? null,
      rowsKey: s.rowsKey,
      totalRows: s.rows.length,
      matchedCount: n,
      stateColumn: sc,
      dateColumn: dc,
      contentWindow: minDate || maxDate ? { minDate, maxDate } : null,
      notes,
    });
  }
  const applied = Object.fromEntries(Object.entries(q).filter(([k]) => k !== 'limit'));
  const out = {
    filters: applied,
    limit: q.limit,
    matchedCount,
    returnedCount: matched.length,
    truncated: matchedCount > matched.length,
    sources,
  };
  if (matchedCount === 0) {
    out.message =
      '0 rows matched ' +
      (Object.keys(applied).length ? JSON.stringify(applied) : '(no filters)') +
      ' across ' +
      sources.filter((x) => x.totalRows).length +
      ' snapshot(s) with rows (' +
      sources.map((x) => x.key + '=' + x.totalRows).join(', ') +
      '). Snapshots hold only the latest capture window; see sources[].notes and wager_describe.';
  }
  out.matched = matched;
  return withFreshness(out, {
    slaMinutes: 1440,
    contentMaxDate: overallContentMaxDate,
    label: 'wager row snapshots',
  });
}

async function wagerDescribe(bucket) {
  const snaps = await loadWagerSnapshots(bucket);
  let overallContentMaxDate = null;
  const sources = snaps.map((s) => {
    const cols = {};
    for (const r of s.rows)
      if (r && typeof r === 'object')
        for (const [k, v] of Object.entries(r)) {
          const c = (cols[k] ??= { present: 0, types: new Set() });
          c.present++;
          c.types.add(v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
        }
    const sc = firstColumn(s.rows, STATE_COLUMNS),
      dc = firstColumn(s.rows, DATE_COLUMNS);
    let stateValues = null;
    if (sc) {
      stateValues = {};
      for (const r of s.rows) {
        const v = String(r?.[sc] ?? '').trim();
        stateValues[v] = (stateValues[v] ?? 0) + 1;
      }
    }
    let dateRange = null;
    if (dc) {
      let min = null,
        max = null,
        parsed = 0;
      for (const r of s.rows) {
        const t = normTs(String(r?.[dc] ?? '').replace('Z', ''))?.ts;
        if (!t) continue;
        parsed++;
        if (!min || t < min) min = t;
        if (!max || t > max) max = t;
      }
      dateRange = {
        column: dc,
        min,
        max,
        parsedRows: parsed,
        zone: 'none in data (snapshot-local)',
      };
      if (max) {
        const d = max.slice(0, 10);
        if (!overallContentMaxDate || d > overallContentMaxDate) overallContentMaxDate = d;
      }
    }
    return {
      key: s.key,
      exists: s.exists,
      uploaded: s.uploaded ?? null,
      asOf: s.asOf ?? null,
      rowsKey: s.rowsKey,
      rowCount: s.rows.length,
      topKeys: s.topKeys ?? [],
      columns: Object.entries(cols).map(([name, c]) => ({
        name,
        present: c.present,
        types: [...c.types],
      })),
      stateColumn: sc,
      stateValues,
      dateRange,
      notes: !s.exists
        ? ['snapshot missing']
        : !s.rowsKey
          ? ['no row array; aggregate-only snapshot']
          : [],
    };
  });
  return withFreshness(
    { supportedQueryFilters: WAGER_QUERY_FILTERS, sources },
    { slaMinutes: 1440, contentMaxDate: overallContentMaxDate, label: 'wager row snapshots' },
  );
}

const OPS_FRESHNESS_KEYS = [
  'live-wagers/latest.json',
  'capture-health/latest.json',
  'agent-index/latest.json',
  'agent-tree/latest.json',
  'wagers-by-state/latest.json',
  'manifests/wagers-by-state/latest',
  'gslive-tally/latest.json',
  'f402-pending/latest.json',
  'f402-bet-ticker/latest.json',
  'manifests/f402-weblog/latest',
  'manifests/ops-supervisor/latest',
  'customer-patterns/latest.json',
  'grading/status.json',
  '_audit/latest-freshness/latest.json',
  'ppm-live-ticks/latest.json',
];

async function opsFreshnessSummary(bucket, args) {
  const slaMinutes =
    typeof args.slaMinutes === 'number' && args.slaMinutes > 0
      ? Math.min(args.slaMinutes, 10080)
      : 60;
  const now = Date.now();
  const [keyResults, capObj] = await Promise.all([
    Promise.all(
      OPS_FRESHNESS_KEYS.map(async (key) => {
        const h = await bucket.head(key);
        if (!h) return { key, status: 'MISSING', size: null, lastModified: null, ageMinutes: null };
        const ageMinutes = Math.round(((now - new Date(h.uploaded).getTime()) / 60000) * 100) / 100;
        return {
          key,
          status: ageMinutes > slaMinutes ? 'STALE' : 'FRESH',
          size: h.size,
          lastModified: h.uploaded,
          ageMinutes,
        };
      }),
    ),
    bucket.get('capture-health/latest.json'),
  ]);
  const counts = { fresh: 0, stale: 0, missing: 0 };
  for (const r of keyResults) {
    if (r.status === 'FRESH') counts.fresh++;
    else if (r.status === 'STALE') counts.stale++;
    else counts.missing++;
  }
  let captureHealth = null;
  if (capObj) {
    try {
      captureHealth = await capObj.json();
    } catch {
      captureHealth = { parseError: true };
    }
  }
  return {
    checkedAt: new Date(now).toISOString(),
    slaMinutes,
    counts,
    keys: keyResults,
    captureHealth,
  };
}

async function gsliveTallySummary(bucket, args) {
  const includeCells = args.includeCells !== false;
  const [ptrObj, wbsObj] = await Promise.all([
    bucket.get('gslive-tally/latest.json'),
    bucket.get('wagers-by-state/latest.json'),
  ]);
  const pointer = ptrObj ? await ptrObj.json() : null;
  let rollup = null;
  if (pointer && typeof pointer.key === 'string' && pointer.key.startsWith('gslive-tally/')) {
    const rObj = await bucket.get(pointer.key);
    if (rObj) {
      const full = await rObj.json();
      rollup = includeCells
        ? full
        : {
            ...full,
            cells: undefined,
            cellCount: Array.isArray(full?.cells) ? full.cells.length : 0,
          };
    }
  }
  const wagersByState = wbsObj ? await wbsObj.json() : null;
  return { pointer, rollup, wagersByState };
}

async function f402PendingSummary(bucket, args) {
  const obj = await bucket.get('f402-pending/latest.json');
  if (!obj) return { exists: false };
  const raw = await obj.json();
  const sportQ = typeof args.sport === 'string' ? args.sport.trim().toLowerCase() : '';
  const rotQ = args.rotation != null ? String(args.rotation).trim() : '';
  const periodQ = typeof args.period === 'string' ? args.period.trim().toLowerCase() : '';
  const limit =
    Number.isInteger(args.limit) && args.limit >= 1 && args.limit <= 200 ? args.limit : 50;
  const allCells = Array.isArray(raw.cells) ? raw.cells : [];
  const filtered = allCells.filter((c) => {
    if (
      sportQ &&
      !String(c.sport ?? '')
        .toLowerCase()
        .includes(sportQ)
    )
      return false;
    if (rotQ && String(c.rotation ?? '') !== rotQ) return false;
    if (
      periodQ &&
      !String(c.period ?? '')
        .toLowerCase()
        .includes(periodQ)
    )
      return false;
    return true;
  });
  filtered.sort((a, b) => (Number(b.totalStakeCents) || 0) - (Number(a.totalStakeCents) || 0));
  return {
    exists: true,
    uploaded: obj.uploaded,
    _meta: raw._meta ?? null,
    deskDate: raw.deskDate ?? null,
    generatedAt: raw.generatedAt ?? null,
    rowCount: raw.rowCount ?? 0,
    ticketCount: raw.ticketCount ?? 0,
    legCount: raw.legCount ?? 0,
    totals: raw.totals ?? null,
    suppressed: raw.suppressed ?? null,
    gates: raw.gates ?? [],
    filter: { sport: sportQ || null, rotation: rotQ || null, period: periodQ || null, limit },
    totalCellCount: allCells.length,
    matchedCellCount: filtered.length,
    returnedCellCount: Math.min(filtered.length, limit),
    cells: filtered.slice(0, limit),
  };
}

async function agentLookup(bucket, args) {
  const [idxObj, treeObj] = await Promise.all([
    bucket.get('agent-index/latest.json'),
    bucket.get('agent-tree/latest.json'),
  ]);
  const idx = idxObj ? await idxObj.json() : null;
  const tree = treeObj ? await treeObj.json() : null;
  const agents = idx?.agents && typeof idx.agents === 'object' ? idx.agents : {};
  const nodes = tree?.nodes && typeof tree.nodes === 'object' ? tree.nodes : {};
  const agentId = typeof args.agentId === 'string' ? args.agentId.trim().toUpperCase() : '';
  const query = typeof args.query === 'string' ? args.query.trim().toUpperCase() : '';
  const limit =
    Number.isInteger(args.limit) && args.limit >= 1 && args.limit <= 50 ? args.limit : 20;

  if (agentId) {
    const idxVal = agents[agentId] ?? null;
    const treeVal = nodes[agentId] ?? null;
    return {
      found: idxVal !== null || treeVal !== null,
      agentId,
      index: idxVal,
      tree: treeVal,
      roots: tree?.roots ?? [],
      collisions: tree?.collisions ?? [],
    };
  }
  if (query) {
    const keys = [...new Set([...Object.keys(agents), ...Object.keys(nodes)])];
    const matches = [];
    for (const k of keys) {
      if (
        k.toUpperCase().includes(query) ||
        JSON.stringify(agents[k] ?? '')
          .toUpperCase()
          .includes(query)
      ) {
        matches.push({ agentId: k, index: agents[k] ?? null, tree: nodes[k] ?? null });
        if (matches.length >= limit) break;
      }
    }
    return { query, returnedCount: matches.length, limit, matches };
  }
  return {
    agentCount: idx?.agentCount ?? Object.keys(agents).length,
    treeAgentCount: tree?.agentCount ?? Object.keys(nodes).length,
    roots: tree?.roots ?? [],
    collisions: tree?.collisions ?? [],
  };
}

const MAX_MCP_BODY_BYTES = 1_048_576; // 1 MiB
const BASE_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'x-content-type-options': 'nosniff',
  'cache-control': 'no-store',
};

function jsonResponse(payload, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...BASE_HEADERS, ...extraHeaders },
  });
}

function jsonRpc(id, result) {
  return jsonResponse({ jsonrpc: '2.0', id, result }, 200);
}

function jsonRpcError(id, code, message, status = 200) {
  return jsonResponse({ jsonrpc: '2.0', id, error: { code, message } }, status);
}

async function readTextBodyWithLimit(request, maxBytes = MAX_MCP_BODY_BYTES) {
  const cl = request.headers.get('content-length');
  if (cl !== null) {
    const declared = Number(cl);
    if (Number.isFinite(declared) && declared > maxBytes) {
      if (request.body) {
        try {
          await request.body.cancel();
        } catch {
          /* best-effort body cancel */
        }
      }
      return { ok: false, status: 413, bytes: declared };
    }
  }
  if (!request.body) return { ok: true, text: '' };
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      try {
        await reader.cancel();
      } catch {
        /* best-effort reader cancel */
      }
      return { ok: false, status: 413, bytes: total };
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return { ok: true, text: new TextDecoder().decode(merged) };
}

function parseJsonText(raw) {
  if (!raw || !raw.trim()) return { ok: false, error: 'Empty request body' };
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Invalid JSON' };
  }
}

async function handleTool(name, args, env) {
  const bucket = env.REPORTS_BUCKET;
  if (name === 'r2_list_reports') {
    const listed = await bucket.list({
      prefix: args.prefix || '',
      limit: Math.min(args.limit || 100, 500),
    });
    return {
      objects: listed.objects.map((o) => ({ key: o.key, size: o.size, uploaded: o.uploaded })),
      truncated: listed.truncated,
    };
  }
  if (name === 'r2_head_object') {
    const obj = await bucket.head(args.key);
    if (!obj) return { found: false, key: args.key };
    return {
      found: true,
      key: obj.key,
      size: obj.size,
      uploaded: obj.uploaded,
      etag: obj.etag,
      customMetadata: obj.customMetadata,
    };
  }
  if (name === 'r2_get_json_report') {
    const obj = await bucket.get(args.key);
    if (!obj) return { found: false, key: args.key };
    const text = await obj.text();
    const maxBytes = args.maxBytes || 262144;
    if (text.length > maxBytes) {
      return {
        found: true,
        key: args.key,
        truncated: true,
        totalBytes: text.length,
        preview: text.slice(0, maxBytes),
      };
    }
    try {
      return { found: true, key: args.key, uploaded: obj.uploaded, data: JSON.parse(text) };
    } catch {
      return { found: true, key: args.key, uploaded: obj.uploaded, text };
    }
  }
  if (name === 'r2_feed_freshness') {
    const keys =
      args.keys && args.keys.length
        ? args.keys
        : [
            'live-wagers/latest.json',
            'f402-bet-ticker/latest.json',
            'customer-patterns/latest.json',
            '_audit/latest-freshness/latest.json',
          ];
    const sla = args.maxAgeMinutes || 60;
    const now = Date.now();
    const results = await Promise.all(
      keys.map(async (k) => {
        const h = await bucket.head(k);
        if (!h) return { key: k, exists: false, stale: true };
        const ageMin = (now - new Date(h.uploaded).getTime()) / 60000;
        return {
          key: k,
          exists: true,
          size: h.size,
          uploaded: h.uploaded,
          ageMinutes: Math.round(ageMin * 100) / 100,
          stale: ageMin > sla,
        };
      }),
    );
    return { slaMinutes: sla, results };
  }
  if (name === 'wager_search') {
    const cid = (args.customerId || '').toUpperCase();
    const rot = String(args.rotNum || '');
    const limit = Math.min(args.limit || 50, 200);
    const sources = ['live-wagers/latest.json', 'f402-bet-ticker/latest.json'];
    const out = {};
    for (const src of sources) {
      const obj = await bucket.get(src);
      if (!obj) {
        out[src] = { exists: false };
        continue;
      }
      const raw = await obj.json();
      const rows = Array.isArray(raw)
        ? raw
        : raw.wagers || raw.tickets || raw.items || raw.LIST || raw.data || raw.rows || [];
      let maxDt = '';
      for (const r of rows) {
        if (r && typeof r === 'object') {
          const d = r.InsertDateTime ?? r.insertedAt ?? '';
          if (typeof d === 'string' && d > maxDt) maxDt = d;
        }
      }
      const matched = [];
      for (const r of rows) {
        const s = JSON.stringify(r).toUpperCase();
        if ((cid && !s.includes(cid)) || (rot && !s.includes(rot.toUpperCase()))) continue;
        matched.push(r);
        if (matched.length >= limit) break;
      }
      out[src] = withFreshness(
        {
          exists: true,
          uploaded: obj.uploaded,
          totalRows: rows.length,
          matchedCount: matched.length,
          matched,
        },
        {
          uploadedAt: obj.uploaded,
          slaMinutes: 1440,
          contentMaxDate: maxDt ? maxDt.slice(0, 10) : null,
        },
      );
    }
    return out;
  }
  if (name === 'wager_query') return wagerQuery(bucket, args);
  if (name === 'wager_describe') return wagerDescribe(bucket);
  if (name === 'customer_pattern_search') {
    const obj = await bucket.get('customer-patterns/latest.json');
    if (!obj) return { exists: false };
    const raw = await obj.json();
    const { rowsKey, rows } = snapshotRows(raw);
    const cid = typeof args.customerId === 'string' ? args.customerId.trim().toUpperCase() : '';
    const q = typeof args.query === 'string' ? args.query.trim().toUpperCase() : '';
    const styleQ = typeof args.style === 'string' ? args.style.trim().toLowerCase() : '';
    const ringQ = typeof args.ringClusterId === 'string' ? args.ringClusterId.trim() : '';
    const limit =
      Number.isInteger(args.limit) && args.limit >= 1 && args.limit <= 200 ? args.limit : 50;
    const filtered = rows.filter((r) => {
      if (!r || typeof r !== 'object') return false;
      if (
        cid &&
        String(r.customerId ?? '')
          .trim()
          .toUpperCase() !== cid
      )
        return false;
      if (styleQ) {
        const styles = Array.isArray(r.styles) ? r.styles.map((s) => String(s).toLowerCase()) : [];
        if (!styles.includes(styleQ)) return false;
      }
      if (ringQ && String(r.ringClusterId ?? '') !== ringQ) return false;
      if (q) {
        const hay = [
          r.customerId,
          r.agentId,
          r.masterAgentId,
          r.ringClusterId,
          ...(Array.isArray(r.styles) ? r.styles : []),
        ]
          .map((v) => String(v ?? '').toUpperCase())
          .join(' ');
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    const out = {
      exists: true,
      rowsKey: rowsKey ?? null,
      uploaded: obj.uploaded,
      generatedAt: raw && typeof raw === 'object' ? (raw.generatedAt ?? null) : null,
      windowDays: raw && typeof raw === 'object' ? (raw.windowDays ?? null) : null,
      filter: {
        customerId: cid || null,
        query: q || null,
        style: styleQ || null,
        ringClusterId: ringQ || null,
        limit,
      },
      totalRows: rows.length,
      matchedCount: filtered.length,
      returnedCount: Math.min(filtered.length, limit),
      truncated: filtered.length > limit,
      matched: filtered.slice(0, limit),
    };
    return withFreshness(out, {
      uploadedAt: obj.uploaded,
      generatedAt: out.generatedAt,
      slaMinutes: 60,
      label: 'customer-patterns snapshot',
    });
  }
  if (name === 'ops_freshness_summary') return opsFreshnessSummary(bucket, args);
  if (name === 'gslive_tally_summary') return gsliveTallySummary(bucket, args);
  if (name === 'f402_pending_summary') return f402PendingSummary(bucket, args);
  if (name === 'agent_lookup') return agentLookup(bucket, args);
  throw new Error('Unknown tool: ' + name);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const isHealthPath =
      url.pathname === '/health' || url.pathname === '/healthz' || url.pathname === '/';
    if (isHealthPath) {
      if (request.method === 'GET' || request.method === 'HEAD') {
        const body = JSON.stringify({
          ok: true,
          service: 'bookdeskops-mcp',
          version: WORKER_VERSION,
          toolCount: TOOLS.length,
          maxBodyBytes: MAX_MCP_BODY_BYTES,
          bucket: 'sportsdesk-ops-reports',
        });
        return new Response(request.method === 'HEAD' ? null : body, {
          status: 200,
          headers: BASE_HEADERS,
        });
      }
      return new Response('Method Not Allowed', {
        status: 405,
        headers: {
          allow: 'GET, HEAD',
          'x-content-type-options': 'nosniff',
          'cache-control': 'no-store',
        },
      });
    }
    if (request.method !== 'POST') {
      return new Response('Method Not Allowed', {
        status: 405,
        headers: {
          allow: 'POST',
          'x-content-type-options': 'nosniff',
          'cache-control': 'no-store',
        },
      });
    }

    try {
      const readRes = await readTextBodyWithLimit(request, MAX_MCP_BODY_BYTES);
      if (!readRes.ok) {
        return jsonRpcError(
          null,
          -32600,
          'Payload too large (max ' + MAX_MCP_BODY_BYTES + ' bytes)',
          413,
        );
      }
      const parsed = parseJsonText(readRes.text);
      if (!parsed.ok) {
        return jsonRpcError(null, -32700, 'Parse error: ' + parsed.error, 400);
      }
      const body = parsed.value;
      if (
        !body ||
        typeof body !== 'object' ||
        Array.isArray(body) ||
        typeof body.method !== 'string'
      ) {
        return jsonRpcError(
          null,
          -32600,
          'Invalid Request: expected JSON-RPC object with string method',
          400,
        );
      }
      const { id = null, method, params } = body;
      if (method === 'initialize') {
        return jsonRpc(id, {
          protocolVersion: params?.protocolVersion || '2025-03-26',
          capabilities: { tools: {} },
          serverInfo: { name: 'bookdeskops-mcp', version: WORKER_VERSION },
        });
      }
      if (method === 'notifications/initialized') {
        return new Response(null, {
          status: 202,
          headers: { 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' },
        });
      }
      if (method === 'ping') {
        return jsonRpc(id, {});
      }
      if (method === 'tools/list') {
        return jsonRpc(id, { tools: TOOLS });
      }
      if (method === 'tools/call') {
        try {
          const data = await handleTool(params?.name, params?.arguments || {}, env);
          return jsonRpc(id, { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] });
        } catch (err) {
          const text =
            err instanceof ToolError
              ? JSON.stringify(err.payload, null, 2)
              : String(err?.message || err);
          return jsonRpc(id, { isError: true, content: [{ type: 'text', text }] });
        }
      }
      return jsonRpcError(id, -32601, 'Method not found: ' + method);
    } catch (err) {
      return jsonRpcError(
        null,
        -32603,
        'Internal error: ' + (err instanceof Error ? err.message : String(err)),
        500,
      );
    }
  },
};
