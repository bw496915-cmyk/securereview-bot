/*
 * gsLive / gsBuilder (PPM) Manager Tools authenticated browser collector (Deep Pull Edition).
 *
 * Usage:
 *   1. Open an authenticated Manager Tools page in Chrome (same origin as the report,
 *      either gsLive at https://plive.sportswidgets.pro/manager-tools/
 *      or gsBuilder at https://ppm.sportswidgets.pro/manager-tools/).
 *   2. Paste this entire file into DevTools Console and press Enter.
 *   3. Run one of:
 *        await window.gsliveCollectFromHash({ partnerId: 118 })
 *
 *        await window.gsliveCollect({
 *          from: '2026-12-13T05:00:00Z',
 *          to: '2026-12-21T04:59:59Z',
 *          partnerId: 118,
 *          dateFilterBys: ['calcTime', 'logTime', 'eventStartTime', 'resultTime'],
 *          includePendingState: true,
 *          chunkDays: 1,
 *          historyLookbackDays: 60,
 *          windowPadDays: 2,
 *          postWindowDays: 1,
 *          collectLogs: true,
 *          maxLogBets: 250,
 *          maxEventLogs: 80,
 *          maxLineEvents: 40,
 *          collectWarehouseLines: true,
 *          logConcurrency: 4,
 *          maxActivityPages: 10,
 *          focusPlayerIds: []
 *        })
 *
 *        await window.gsliveCollectPlayerDeep({
 *          partnerId: 118,
 *          playerIds: ['EMM102', 'RILYYOR569', 'BREN1023'],
 *          days: 30,
 *          maxLogBets: 500
 *        })
 *   4. Save the downloaded gslive-audit-bundle-<timestamp>.json
 *      (or gsbuilder-audit-bundle-<timestamp>.json; legacy: ppm-audit-bundle-<timestamp>.json)
 *      into data/gslive/ (or data/ppm/ for gsBuilder). Both are gitignored.
 *
 * The bundle format is:
 *   { flavor, metadata, events, users, summary, openBets, bettorReport,
 *     eventsEv, usersEv, summaryEv, weeklyPlayers, profilesReport,
 *     externalLimits, vigsReport, partnerPreferences, systemPlayers,
 *     botDelay, playerRatings, partnerRatingTranches, groupSettings,
 *     partnerConfig, reportPeriods, warehouseLines,
 *     activityLog, betLogs, eventLogs, priceSnapshots,
 *     reportErrors, bets, source }
 * The audit CLI ingests every field in this bundle directly when placed in the data directory.
 */
(function () {
  'use strict';

  if (typeof window === 'undefined') return;

  var DEFAULT_BASES = ['calcTime', 'logTime', 'eventStartTime', 'resultTime'];

  function parseRetryAfterMs(headerVal) {
    if (!headerVal || typeof headerVal !== 'string') return null;
    var trimmed = headerVal.trim();
    if (!trimmed) return null;
    var ms = null;
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      var secs = Number(trimmed);
      if (Number.isFinite(secs)) ms = Math.round(secs * 1000);
    } else {
      var parsedDate = Date.parse(trimmed);
      if (Number.isFinite(parsedDate)) ms = Math.round(parsedDate - Date.now());
    }
    if (ms === null || !Number.isFinite(ms)) return null;
    return Math.min(60000, Math.max(500, ms));
  }

  function waitBackoff(attempt, retryAfterHeader) {
    var parsedRetry = parseRetryAfterMs(retryAfterHeader);
    var delayMs = parsedRetry !== null ? parsedRetry : Math.min(4000, 400 * Math.pow(2, attempt));
    return new Promise(function (resolve) {
      window.setTimeout(function () {
        resolve(delayMs);
      }, delayMs);
    });
  }

  function toUnixSeconds(value, label) {
    if (typeof value === 'number' && Number.isFinite(value)) return Math.floor(value);
    if (typeof value === 'string' && /^\d+(\.\d+)?$/.test(value.trim())) {
      return Math.floor(Number(value.trim()));
    }
    var millis = Date.parse(String(value));
    if (!Number.isFinite(millis)) throw new Error('Invalid ' + label + ' timestamp: ' + value);
    return Math.floor(millis / 1000);
  }

  async function fetchJson(url, options, maxRetries) {
    var retries = typeof maxRetries === 'number' ? maxRetries : 2;
    var attempt = 0;
    for (;;) {
      var response = await fetch(url, Object.assign({ credentials: 'include' }, options || {}));
      var text = await response.text();
      if (response.ok) {
        try {
          return JSON.parse(text);
        } catch {
          throw new Error('Invalid JSON from ' + url + ': ' + text.slice(0, 200));
        }
      }
      var transient =
        response.status === 429 ||
        response.status === 502 ||
        response.status === 503 ||
        response.status === 504;
      if (!transient || attempt >= retries) {
        var err = new Error('HTTP ' + response.status + ' for ' + url + ': ' + text.slice(0, 300));
        err.httpStatus = response.status;
        throw err;
      }
      var currentAttempt = attempt;
      attempt += 1;
      await waitBackoff(currentAttempt, response.headers.get('retry-after'));
    }
  }

  async function runPool(items, concurrency, worker) {
    var list = Array.isArray(items) ? items : [];
    var limit = Math.max(1, Math.min(12, Math.floor(concurrency || 4)));
    var cursor = 0;
    var workers = [];
    for (var w = 0; w < Math.min(limit, list.length); w += 1) {
      workers.push(
        (async function () {
          while (cursor < list.length) {
            var idx = cursor;
            cursor += 1;
            await worker(list[idx], idx);
          }
        })(),
      );
    }
    await Promise.all(workers);
  }

  function getMetadata() {
    if (typeof window.gsDefine !== 'function') return Promise.resolve(null);
    return new Promise(function (resolve) {
      var settled = false;
      var timer = setTimeout(function () {
        if (!settled) {
          settled = true;
          resolve(null);
        }
      }, 15000);
      try {
        window.gsDefine(null, ['manager-tools'], function (result) {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          try {
            var raw = Array.isArray(result) ? result[0] : result;
            // Intentional JSON round-trip to strip non-JSON values from host gsDefine payload.
            // eslint-disable-next-line unicorn/prefer-structured-clone
            resolve(raw ? JSON.parse(JSON.stringify(raw)) : null);
          } catch {
            resolve(null);
          }
        });
      } catch {
        settled = true;
        clearTimeout(timer);
        resolve(null);
      }
    });
  }

  async function fetchBetChunk(partnerId, fromUnix, toUnix, dateFilterBy, extraParams) {
    var payload = Object.assign(
      {
        action: 'getBetReport',
        partnerIds: [partnerId],
        from: fromUnix,
        to: toUnix,
        dateFilterBy: dateFilterBy || 'logTime',
      },
      extraParams || {},
    );
    var response = await fetchJson(
      '/manager-tools/ajax.php',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      },
      2,
    );
    if (!response || !response.r || !Array.isArray(response.r.bets)) {
      throw new Error(
        'Unexpected getBetReport response: ' + JSON.stringify(response).slice(0, 300),
      );
    }
    return response.r.bets;
  }

  async function fetchBetRangeWithSplit(
    partnerId,
    startUnix,
    endUnix,
    basis,
    extraParams,
    minSpanSeconds,
  ) {
    var span = endUnix - startUnix + 1;
    try {
      var rows = await fetchBetChunk(partnerId, startUnix, endUnix, basis, extraParams);
      return { rows: rows, chunks: 1 };
    } catch (err) {
      var msg = String(err && err.message ? err.message : err);
      var isGatewayOrSize = /HTTP (50[0234]|413)\b|tooMuchData|timeout/i.test(msg);
      if (!isGatewayOrSize || span <= (minSpanSeconds || 7200)) throw err;
      var mid = startUnix + Math.floor((endUnix - startUnix) / 2);
      console.warn(
        '[gsliveCollect] ' +
          basis +
          ' ' +
          startUnix +
          '..' +
          endUnix +
          ' failed; splitting into 2 sub-chunks',
      );
      var left = await fetchBetRangeWithSplit(
        partnerId,
        startUnix,
        mid,
        basis,
        extraParams,
        minSpanSeconds,
      );
      var right = await fetchBetRangeWithSplit(
        partnerId,
        mid + 1,
        endUnix,
        basis,
        extraParams,
        minSpanSeconds,
      );
      return {
        rows: left.rows.concat(right.rows),
        chunks: left.chunks + right.chunks,
      };
    }
  }

  function basisRangeFor(
    basis,
    reportFromUnix,
    reportToUnix,
    historyLookbackDays,
    windowPadDays,
    postWindowDays,
  ) {
    if (basis === 'logTime') {
      return {
        from: reportFromUnix - Math.max(0, historyLookbackDays) * 86400,
        to: reportToUnix + Math.max(0, postWindowDays) * 86400,
      };
    }
    return {
      from: reportFromUnix - Math.max(0, windowPadDays) * 86400,
      to: reportToUnix + Math.max(0, postWindowDays) * 86400,
    };
  }

  async function fetchBets(options) {
    var partnerId = options.partnerId;
    var reportFromUnix = options.fromUnix;
    var reportToUnix = options.toUnix;
    var chunkSeconds = Math.max(1, Math.floor(options.chunkDays || 1)) * 86400;
    var bases =
      Array.isArray(options.dateFilterBys) && options.dateFilterBys.length > 0
        ? options.dateFilterBys
        : DEFAULT_BASES;
    var historyLookbackDays = Math.max(0, Math.floor(options.historyLookbackDays ?? 60));
    var windowPadDays = Math.max(0, Math.floor(options.windowPadDays ?? 2));
    var postWindowDays = Math.max(0, Math.floor(options.postWindowDays ?? 1));
    var extraParams = options.extraParams || {};
    var includePendingState = options.includePendingState !== false;

    var byId = new Map();
    var basisCounts = {};
    var chunks = 0;

    for (var b = 0; b < bases.length; b += 1) {
      var basis = bases[b];
      var range = basisRangeFor(
        basis,
        reportFromUnix,
        reportToUnix,
        historyLookbackDays,
        windowPadDays,
        postWindowDays,
      );
      var addedForBasis = 0;
      for (var start = range.from; start <= range.to; start += chunkSeconds) {
        var end = Math.min(start + chunkSeconds - 1, range.to);
        var result = await fetchBetRangeWithSplit(partnerId, start, end, basis, extraParams, 7200);
        chunks += result.chunks;
        var rows = result.rows;
        for (var i = 0; i < rows.length; i += 1) {
          var row = rows[i];
          if (row && row.id !== undefined && row.id !== null) {
            var key = String(row.id);
            if (!byId.has(key)) addedForBasis += 1;
            byId.set(key, row);
          }
        }
        console.log(
          '[gsliveCollect] basis=' +
            basis +
            ' chunk ' +
            chunks +
            ': ' +
            rows.length +
            ' legs, total unique ' +
            byId.size,
        );
      }
      basisCounts[basis] = addedForBasis;
    }

    if (includePendingState) {
      try {
        var pendingRows = await fetchBetChunk(
          partnerId,
          reportFromUnix - Math.max(7, windowPadDays) * 86400,
          reportToUnix + Math.max(1, postWindowDays) * 86400,
          'calcTime',
          Object.assign({}, extraParams, { state: 'pending' }),
        );
        var pendingAdded = 0;
        for (var p = 0; p < pendingRows.length; p += 1) {
          var pRow = pendingRows[p];
          if (pRow && pRow.id !== undefined && pRow.id !== null) {
            var pKey = String(pRow.id);
            if (!byId.has(pKey)) {
              byId.set(pKey, pRow);
              pendingAdded += 1;
            }
          }
        }
        basisCounts['state:pending'] = pendingAdded;
        chunks += 1;
      } catch (err) {
        console.warn('[gsliveCollect] optional pending-state sweep skipped: ' + String(err));
      }
    }

    return {
      bets: Array.from(byId.values()),
      chunks: chunks,
      bases: bases,
      basisCounts: basisCounts,
    };
  }

  async function fetchReport(kind, partnerId, fromUnix, toUnix, extraQuery) {
    var params = new URLSearchParams(
      Object.assign(
        {
          kind: kind,
          partnerId: String(partnerId),
          from: String(fromUnix),
          to: String(toUnix),
        },
        extraQuery || {},
      ),
    );
    return fetchJson('/manager-tools/reports/?' + params.toString());
  }

  async function fetchOptional(label, fn, errors) {
    try {
      return await fn();
    } catch (err) {
      errors[label] = String(err && err.message ? err.message : err);
      console.warn('[gsliveCollect] optional ' + label + ' skipped: ' + errors[label]);
      return null;
    }
  }

  async function fetchActivityLogPaginated(
    partnerId,
    fromUnix,
    toUnix,
    maxPages,
    extraQuery,
    errors,
  ) {
    var limitPages = Math.max(1, Math.min(50, Math.floor(maxPages || 10)));
    var rows = [];
    var seenIds = new Set();
    var cursor = null;
    var page = 0;
    while (page < limitPages) {
      var query = Object.assign(
        {
          partnerId: String(partnerId),
          from: String(fromUnix),
          to: String(toUnix),
          includeBulk: '1',
          includeBotGrants: '1',
          includeProfileChanges: '1',
          includePlatformWide: '0',
          limit: '200',
        },
        extraQuery || {},
      );
      if (cursor) query.cursor = String(cursor);
      var params = new URLSearchParams(query);
      var data = await fetchOptional(
        'activityLog:page' + (page + 1),
        function () {
          return fetchJson('/manager-tools/reports/activityLog/?' + params.toString());
        },
        errors,
      );
      if (!data) break;
      var pageRows = Array.isArray(data)
        ? data
        : Array.isArray(data.rows)
          ? data.rows
          : Array.isArray(data.r)
            ? data.r
            : [];
      for (var i = 0; i < pageRows.length; i += 1) {
        var entry = pageRows[i];
        var entryKey =
          entry && entry.id !== undefined && entry.id !== null
            ? String(entry.id)
            : JSON.stringify(entry);
        if (!seenIds.has(entryKey)) {
          seenIds.add(entryKey);
          rows.push(entry);
        }
      }
      page += 1;
      var nextCursor = data && data.nextCursor ? String(data.nextCursor) : null;
      if (!nextCursor || pageRows.length === 0) break;
      cursor = nextCursor;
    }
    return { rows: rows, pagesFetched: page };
  }

  function parseJsonSafe(raw) {
    if (!raw) return null;
    if (typeof raw === 'object') return raw;
    if (typeof raw !== 'string') return null;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  function parseLocalAcceptLatency(acceptTime, logTime) {
    var logSec = Number(logTime);
    if (!acceptTime || !Number.isFinite(logSec) || logSec <= 0) return null;
    var text = String(acceptTime).trim();
    if (!text) return null;
    var iso = text.includes('T') ? text : text.replace(' ', 'T') + 'Z';
    var ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return null;
    var diff = ms / 1000 - logSec;
    var hrOffset = Math.round(diff / 3600) * 3600;
    if (Math.abs(hrOffset) > 14 * 3600) return null;
    var elapsed = diff - hrOffset;
    return Math.abs(elapsed) <= 600 ? elapsed : null;
  }

  function scoreBetForDeepLogs(row, focusPlayers) {
    if (!row || !row.id) return 0;
    var score = 0;
    var playerId = String(row.partnerUserID || '').toUpperCase();
    if (focusPlayers && focusPlayers.has(playerId)) score += 1000;
    if (String(row.manualLogExists || '') === '1') score += 520;
    if (row.adminUser && String(row.adminUser).trim() !== '') score += 500;
    if (Number(row.reversedCredit) > 0) score += 420;
    if (String(row.isWin || '') === '-2') score += 360;
    if (String(row.state || '') === '-1' || String(row.state || '') === '3') score += 310;
    if (
      String(row.state || '') === '1' &&
      row.betGroupResult !== null &&
      row.betGroupResult !== undefined &&
      row.betGroupResult !== ''
    ) {
      score += 340;
    }
    if (/manually graded|confirmation failed|no action/i.test(String(row.eventResult || ''))) {
      score += 350;
    }
    if (String(row.isSuspectedBot || '') === '1') score += 260;

    var delay = Number(row.delay || 0);
    if (delay >= 15) score += 230;
    else if (delay >= 10) score += 150;

    var lat = parseLocalAcceptLatency(row.acceptTime, row.logTime);
    if (lat !== null && delay > 0) {
      var delta = lat - delay;
      if (delay >= 3 && delta < -1.5) score += 320;
      else if (delta > 20) score += 250;
    }

    var supp = parseJsonSafe(row.supplementalConfirmation);
    if (supp && supp.state && String(supp.state).toUpperCase() !== 'ACCEPTED') {
      score += 300;
    } else if (supp && Number(row.bet || 0) >= 250) {
      score += 110;
    }

    var bd = parseJsonSafe(row.betDetails);
    if (bd) {
      if (bd.f && String(bd.f) !== 'omega') score += 220;
      if (bd.ms) score += 120;
      if (bd.lg && Number(row.betGroupResult || 0) >= 250) score += 130;
      var lim = Number(bd.lim || 0);
      var betAmt = Number(row.bet || 0);
      var toWinAmt = Number(row.betGroupToWin || 0);
      if (
        lim > 0 &&
        (betAmt >= lim * 0.95 || toWinAmt >= lim * 0.95) &&
        Math.max(betAmt, toWinAmt) >= 250
      ) {
        score += 140;
      }
    }

    if (
      String(row.profile || '').indexOf('PLAYER_') === 0 &&
      Number(row.betGroupResult || 0) >= 200
    ) {
      score += 135;
    }

    var openOdds = Number(row.fVal || 0);
    var finalOdds = Number(row.fVal_new || 0);
    if (openOdds > 1 && finalOdds > 1 && Math.abs(finalOdds - openOdds) / openOdds > 0.5) {
      score += 180;
    }
    if (Number(row.ev) >= 10) score += 190;
    if (
      row.timeUntilScore !== null &&
      row.timeUntilScore !== undefined &&
      row.timeUntilScore !== '' &&
      Number(row.timeUntilScore) <= 20
    ) {
      score += 290;
    }

    return score;
  }

  function extractPriceSnapshotsFromEventLogs(eventLogs, betsById) {
    var snapshots = [];
    var keys = Object.keys(eventLogs || {});
    for (var i = 0; i < keys.length; i += 1) {
      var betId = keys[i];
      var entries = eventLogs[betId];
      var bet = betsById.get(betId);
      if (!Array.isArray(entries)) continue;
      for (var j = 0; j < entries.length; j += 1) {
        var item = entries[j];
        if (!item || typeof item !== 'object') continue;
        var odds = Number(
          item.odds ?? item.decimalOdds ?? item.price ?? item.fVal_new ?? Number.NaN,
        );
        var ts = item.timestamp ?? item.time ?? item.logTime ?? (bet ? bet.eventStartTime : null);
        if (!Number.isFinite(odds) || odds <= 1) continue;
        var bd = bet ? parseJsonSafe(bet.betDetails) : null;
        snapshots.push({
          eventId: String(item.eventId ?? (bet ? bet.eID : '') ?? ''),
          marketId: String(item.marketId ?? (bd ? bd.m : '') ?? ''),
          period: String(item.period ?? (bet ? bet.period : '') ?? 'm'),
          selection: String(item.selection ?? (bd ? bd.sk : '') ?? ''),
          line: Number.isFinite(Number(item.line ?? (bd ? bd.k : Number.NaN)))
            ? Number(item.line ?? (bd ? bd.k : Number.NaN))
            : undefined,
          odds: odds,
          capturedAt: ts,
          source: 'eventLog:' + betId,
        });
      }
    }
    return snapshots;
  }

  async function fetchAuditLogs(bets, partnerId, options, errors) {
    var maxLogBets = Math.max(0, Math.floor(options.maxLogBets ?? 250));
    var maxEventLogs = Math.max(0, Math.floor(options.maxEventLogs ?? 80));
    var concurrency = Math.max(1, Math.min(10, Math.floor(options.logConcurrency ?? 4)));
    var focusSet = new Set(
      (Array.isArray(options.focusPlayerIds) ? options.focusPlayerIds : []).map(function (id) {
        return String(id).trim().toUpperCase();
      }),
    );

    var betLogs = {};
    var eventLogs = {};
    var betsById = new Map();
    for (var b = 0; b < bets.length; b += 1) {
      if (bets[b] && bets[b].id) betsById.set(String(bets[b].id), bets[b]);
    }
    if (maxLogBets === 0) return { betLogs: betLogs, eventLogs: eventLogs, priceSnapshots: [] };

    var scored = [];
    for (var i = 0; i < bets.length; i += 1) {
      var row = bets[i];
      var s = scoreBetForDeepLogs(row, focusSet);
      if (s > 0) scored.push({ row: row, score: s });
    }
    scored.sort(function (a, bItem) {
      return bItem.score - a.score || Number(bItem.row.bet || 0) - Number(a.row.bet || 0);
    });

    var candidates = scored.slice(0, maxLogBets).map(function (item) {
      return item.row;
    });

    console.log(
      '[gsliveCollect] pulling getBetLog for ' +
        candidates.length +
        ' priority legs (of ' +
        scored.length +
        ' scored candidates, concurrency=' +
        concurrency +
        ')',
    );

    var abortReason = null;
    await runPool(candidates, concurrency, async function (row) {
      if (abortReason) return;
      var betId = String(row.id);
      var bLog = await fetchOptional(
        'betLog:' + betId,
        async function () {
          try {
            return await fetchJson('/manager-tools/ajax.php', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ action: 'getBetLog', betId: betId, partnerId: partnerId }),
            });
          } catch (err) {
            if (err && (err.httpStatus === 401 || err.httpStatus === 429)) {
              abortReason = 'HTTP ' + err.httpStatus + ' on getBetLog';
              errors._aborted = abortReason;
            }
            throw err;
          }
        },
        errors,
      );
      if (bLog && Array.isArray(bLog.r)) betLogs[betId] = bLog.r;
    });

    var seenEventBuckets = new Set();
    var eventCandidates = [];
    for (
      var e = 0;
      !abortReason && e < candidates.length && eventCandidates.length < maxEventLogs;
      e += 1
    ) {
      var eRow = candidates[e];
      if (!eRow.eID || !eRow.logTime) continue;
      var bucketKey = String(eRow.eID) + ':' + Math.floor(Number(eRow.logTime) / 120);
      if (seenEventBuckets.has(bucketKey)) continue;
      seenEventBuckets.add(bucketKey);
      eventCandidates.push(eRow);
    }

    if (!abortReason) {
      await runPool(eventCandidates, concurrency, async function (row) {
        if (abortReason) return;
        var betId = String(row.id);
        var eLog = await fetchOptional(
          'eventLog:' + betId,
          async function () {
            try {
              return await fetchJson('/manager-tools/ajax.php', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                  action: 'getEventLog',
                  betId: betId,
                  eventId: String(row.eID),
                  logTime: String(row.logTime),
                }),
              });
            } catch (err) {
              if (err && (err.httpStatus === 401 || err.httpStatus === 429)) {
                abortReason = 'HTTP ' + err.httpStatus + ' on getEventLog';
                errors._aborted = abortReason;
              }
              throw err;
            }
          },
          errors,
        );
        if (eLog && Array.isArray(eLog.r)) eventLogs[betId] = eLog.r;
      });
    }

    var priceSnapshots = extractPriceSnapshotsFromEventLogs(eventLogs, betsById);
    return { betLogs: betLogs, eventLogs: eventLogs, priceSnapshots: priceSnapshots };
  }

  function detectFlavor() {
    if (typeof window.FLAVOR === 'string' && window.FLAVOR) return window.FLAVOR;
    if (window.location && /ppm\.|gsbuilder/i.test(String(window.location.hostname || '')))
      return 'prematch';
    return 'live';
  }

  function detectDomain(flavor) {
    if (typeof window.AUDIT_DOMAIN === 'string' && window.AUDIT_DOMAIN) return window.AUDIT_DOMAIN;
    var host = window.location ? String(window.location.hostname || '').toLowerCase() : '';
    if (host.includes('ppm.') || host.includes('gsbuilder') || flavor === 'prematch') {
      return 'gsbuilder';
    }
    return 'gslive';
  }

  function downloadJson(filename, payload) {
    var blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(function () {
      URL.revokeObjectURL(url);
    }, 60000);
  }

  window.gsliveCollect = async function (options) {
    var config = options || {};
    var partnerId = Number(config.partnerId);
    if (!Number.isFinite(partnerId) || partnerId <= 0) {
      throw new Error('gsliveCollect requires a positive numeric partnerId');
    }
    if (!config.from || !config.to)
      throw new Error('gsliveCollect requires from and to timestamps');
    var fromUnix = toUnixSeconds(config.from, 'from');
    var toOffset = Number.isFinite(Number(config.toTime))
      ? Math.max(0, Math.floor(Number(config.toTime)))
      : 0;
    var toUnix = toUnixSeconds(config.to, 'to') + toOffset;
    if (toUnix < fromUnix) throw new Error('to must be after from');

    var bases =
      Array.isArray(config.dateFilterBys) && config.dateFilterBys.length > 0
        ? config.dateFilterBys
        : config.dateFilterBy
          ? [config.dateFilterBy]
          : DEFAULT_BASES;
    var extraParams = {};
    if (config.minVolume !== undefined) extraParams.minVolume = Number(config.minVolume);
    if (config.maxTimeUntilScore !== undefined) {
      extraParams.maxTimeUntilScore = Number(config.maxTimeUntilScore);
    }
    if (config.partnerUserId) extraParams.partnerUserId = String(config.partnerUserId);
    if (config.agent) extraParams.agent = String(config.agent);

    console.log(
      '[gsliveCollect] starting partner ' +
        partnerId +
        ' window ' +
        fromUnix +
        '..' +
        toUnix +
        ' bases=' +
        bases.join(','),
    );
    var flavor = detectFlavor();
    var domain = detectDomain(flavor);
    var reportErrors = {};
    var metadata = await getMetadata();
    var events = await fetchReport('events-report', partnerId, fromUnix, toUnix);
    var users = await fetchReport('users-report', partnerId, fromUnix, toUnix);
    var summary = await fetchReport('summary-report', partnerId, fromUnix, toUnix);

    var optionalReports = await Promise.all([
      fetchOptional(
        'open-bet-report',
        function () {
          return fetchReport('open-bet-report', partnerId, fromUnix, toUnix);
        },
        reportErrors,
      ),
      fetchOptional(
        'bettor-report',
        function () {
          return fetchReport('bettor-report', partnerId, fromUnix, toUnix);
        },
        reportErrors,
      ),
      fetchOptional(
        'events-ev-report',
        function () {
          return fetchReport('events-ev-report', partnerId, fromUnix, toUnix);
        },
        reportErrors,
      ),
      fetchOptional(
        'users-ev-report',
        function () {
          return fetchReport('users-ev-report', partnerId, fromUnix, toUnix);
        },
        reportErrors,
      ),
      fetchOptional(
        'summary-ev-report',
        function () {
          return fetchReport('summary-ev-report', partnerId, fromUnix, toUnix);
        },
        reportErrors,
      ),
      fetchOptional(
        'weekly-players',
        function () {
          return fetchReport('weekly-players', partnerId, fromUnix, toUnix);
        },
        reportErrors,
      ),
      fetchOptional(
        'profiles-report',
        function () {
          return fetchReport('profiles-report', partnerId, fromUnix, toUnix);
        },
        reportErrors,
      ),
      fetchOptional(
        'external-limits',
        function () {
          return fetchReport('external-limits', partnerId, fromUnix, toUnix);
        },
        reportErrors,
      ),
      fetchOptional(
        'vigs-report',
        function () {
          return fetchReport('vigs-report', partnerId, fromUnix, toUnix);
        },
        reportErrors,
      ),
      fetchOptional(
        'partner-preferences-report',
        function () {
          return fetchReport('partner-preferences-report', partnerId, fromUnix, toUnix);
        },
        reportErrors,
      ),
      fetchOptional(
        'systemPlayers',
        function () {
          var spParams = new URLSearchParams({ partnerId: String(partnerId) });
          return fetchJson('/manager-tools/reports/systemPlayers/?' + spParams.toString());
        },
        reportErrors,
      ),
      fetchOptional(
        'botDelay',
        function () {
          return fetchJson('/manager-tools/groups/botDelay/index.php');
        },
        reportErrors,
      ),
      fetchOptional(
        'playerRatings',
        function () {
          return fetchJson('/manager-tools/playerRatings/');
        },
        reportErrors,
      ),
      fetchOptional(
        'partnerRatingTranches',
        function () {
          return fetchJson('/manager-tools/partnerRatingTranches/');
        },
        reportErrors,
      ),
      fetchOptional(
        'groupSettings',
        function () {
          return fetchJson('/manager-tools/groups/settings/');
        },
        reportErrors,
      ),
      fetchOptional(
        'partnerConfig',
        function () {
          return fetchJson('/manager-tools/partnerConfig/');
        },
        reportErrors,
      ),
      fetchOptional(
        'reportPeriods',
        function () {
          return fetchJson('/manager-tools/reports/periods/index.php');
        },
        reportErrors,
      ),
    ]);

    var openBets = optionalReports[0];
    var bettorReport = optionalReports[1];
    var eventsEv = optionalReports[2];
    var usersEv = optionalReports[3];
    var summaryEv = optionalReports[4];
    var weeklyPlayers = optionalReports[5];
    var profilesReport = optionalReports[6];
    var externalLimits = optionalReports[7];
    var vigsReport = optionalReports[8];
    var partnerPreferences = optionalReports[9];
    var systemPlayers = optionalReports[10];
    var botDelay = optionalReports[11];
    var playerRatings = optionalReports[12];
    var partnerRatingTranches = optionalReports[13];
    var groupSettings = optionalReports[14];
    var partnerConfig = optionalReports[15];
    var reportPeriods = optionalReports[16];

    var activityResult = await fetchActivityLogPaginated(
      partnerId,
      fromUnix,
      toUnix,
      config.maxActivityPages ?? 10,
      null,
      reportErrors,
    );

    var chunkDays = Math.max(1, Math.floor(config.chunkDays || 1));
    var historyLookbackDays = Math.max(0, Math.floor(config.historyLookbackDays ?? 60));
    var windowPadDays = Math.max(0, Math.floor(config.windowPadDays ?? 2));
    var postWindowDays = Math.max(0, Math.floor(config.postWindowDays ?? 1));
    var betFetchFromUnix = fromUnix - historyLookbackDays * 86400;

    var betResult = await fetchBets({
      partnerId: partnerId,
      fromUnix: fromUnix,
      toUnix: toUnix,
      chunkDays: chunkDays,
      dateFilterBys: bases,
      historyLookbackDays: historyLookbackDays,
      windowPadDays: windowPadDays,
      postWindowDays: postWindowDays,
      includePendingState: config.includePendingState !== false,
      extraParams: extraParams,
    });

    var logResult =
      config.collectLogs === false
        ? { betLogs: {}, eventLogs: {}, priceSnapshots: [] }
        : await fetchAuditLogs(
            betResult.bets,
            partnerId,
            {
              maxLogBets: config.maxLogBets ?? 250,
              maxEventLogs: config.maxEventLogs ?? 80,
              logConcurrency: config.logConcurrency ?? 4,
              focusPlayerIds: config.focusPlayerIds || [],
            },
            reportErrors,
          );

    var warehouseLines = {};
    var maxLineEvents = Math.max(0, Math.floor(config.maxLineEvents ?? 40));
    if (config.collectWarehouseLines !== false && maxLineEvents > 0) {
      var focusSet = new Set(
        (config.focusPlayerIds || []).map(function (p) {
          return String(p).trim().toUpperCase();
        }),
      );
      var priorityEventIds = [];
      var otherEventIds = [];
      var seenEventIds = new Set();
      for (var bi = 0; bi < betResult.bets.length; bi += 1) {
        var bRow = betResult.bets[bi];
        if (!bRow || !bRow.eventId) continue;
        var evId = String(bRow.eventId).trim();
        if (!evId || seenEventIds.has(evId)) continue;
        seenEventIds.add(evId);
        var bUser = String(bRow.partnerUserId || bRow.player || '')
          .trim()
          .toUpperCase();
        if (focusSet.has(bUser)) priorityEventIds.push(evId);
        else otherEventIds.push(evId);
      }
      var lineEventIds = priorityEventIds.concat(otherEventIds).slice(0, maxLineEvents);
      await runPool(lineEventIds, config.logConcurrency ?? 4, async function (eventId) {
        var lines = await fetchOptional(
          'warehouseLines:' + eventId,
          function () {
            var q = new URLSearchParams({ eventId: eventId });
            return fetchJson('/manager-tools/eventsWarehouse/getLines.php?' + q.toString());
          },
          reportErrors,
        );
        if (lines !== null && lines !== undefined) warehouseLines[eventId] = lines;
      });
    }

    var stamp = new Date().toISOString().replace(/[:.]/g, '-');
    var bundle = {
      generatedAt: new Date().toISOString(),
      domain: domain,
      flavor: flavor,
      source: {
        collectorVersion: '2.1-deep',
        domain: domain,
        origin: window.location ? String(window.location.origin || '') : '',
        flavor: flavor,
        partnerId: partnerId,
        from: new Date(fromUnix * 1000).toISOString(),
        to: new Date(toUnix * 1000).toISOString(),
        fromUnix: fromUnix,
        toUnix: toUnix,
        betFetchFromUnix: betFetchFromUnix,
        betFetchToUnix: toUnix + postWindowDays * 86400,
        historyLookbackDays: historyLookbackDays,
        windowPadDays: windowPadDays,
        postWindowDays: postWindowDays,
        dateFilterBy: bases.join(','),
        basisCounts: betResult.basisCounts,
        chunkDays: chunkDays,
        chunks: betResult.chunks,
        activityPagesFetched: activityResult.pagesFetched,
      },
      metadata: metadata,
      events: events,
      users: users,
      summary: summary,
      openBets: openBets,
      bettorReport: bettorReport,
      eventsEv: eventsEv,
      usersEv: usersEv,
      summaryEv: summaryEv,
      weeklyPlayers: weeklyPlayers,
      profilesReport: profilesReport,
      externalLimits: externalLimits,
      vigsReport: vigsReport,
      partnerPreferences: partnerPreferences,
      systemPlayers: systemPlayers,
      botDelay: botDelay,
      playerRatings: playerRatings,
      partnerRatingTranches: partnerRatingTranches,
      groupSettings: groupSettings,
      partnerConfig: partnerConfig,
      reportPeriods: reportPeriods,
      warehouseLines: warehouseLines,
      activityLog: activityResult.rows,
      betLogs: logResult.betLogs,
      eventLogs: logResult.eventLogs,
      priceSnapshots: logResult.priceSnapshots,
      reportErrors: reportErrors,
      bets: betResult.bets,
    };
    var prefix = domain === 'gsbuilder' ? 'gsbuilder-audit-bundle-' : 'gslive-audit-bundle-';
    var filename = prefix + stamp + '.json';
    downloadJson(filename, bundle);
    console.log(
      '[gsliveCollect] downloaded ' +
        filename +
        ' [' +
        domain +
        '] (' +
        betResult.bets.length +
        ' legs across ' +
        bases.join('+') +
        ', ' +
        (Array.isArray(events) ? events.length : 0) +
        ' events, ' +
        Object.keys(logResult.betLogs).length +
        ' betLogs, ' +
        Object.keys(logResult.eventLogs).length +
        ' eventLogs, ' +
        activityResult.rows.length +
        ' activityLog rows, ' +
        Object.keys(warehouseLines).length +
        ' warehouseLines)',
    );
    return {
      filename: filename,
      domain: domain,
      flavor: flavor,
      bets: betResult.bets.length,
      basisCounts: betResult.basisCounts,
      events: Array.isArray(events) ? events.length : 0,
      betLogs: Object.keys(logResult.betLogs).length,
      eventLogs: Object.keys(logResult.eventLogs).length,
      warehouseLineEvents: Object.keys(warehouseLines).length,
      activityLogRows: activityResult.rows.length,
      systemPlayers: Array.isArray(systemPlayers)
        ? systemPlayers.length
        : systemPlayers && Array.isArray(systemPlayers.rows)
          ? systemPlayers.rows.length
          : 0,
      priceSnapshots: logResult.priceSnapshots.length,
      reportErrors: reportErrors,
      metadata: metadata !== null,
    };
  };

  window.gsliveCollectPlayerDeep = async function (options) {
    var config = options || {};
    var partnerId = Number(config.partnerId || 118);
    var playerIds = Array.isArray(config.playerIds)
      ? config.playerIds
          .map(function (p) {
            return String(p).trim();
          })
          .filter(Boolean)
      : [];
    if (playerIds.length === 0) {
      throw new Error('gsliveCollectPlayerDeep requires a non-empty playerIds array');
    }
    var nowSec = Math.floor(Date.now() / 1000);
    var days = Math.max(1, Math.floor(config.days || 30));
    var toUnix = config.to ? toUnixSeconds(config.to, 'to') : nowSec;
    var fromUnix = config.from ? toUnixSeconds(config.from, 'from') : toUnix - days * 86400;

    var byId = new Map();
    var reportErrors = {};
    var activityRows = [];

    for (var i = 0; i < playerIds.length; i += 1) {
      var pid = playerIds[i];
      for (var b = 0; b < DEFAULT_BASES.length; b += 1) {
        var basis = DEFAULT_BASES[b];
        var rows = await fetchOptional(
          'playerBets:' + pid + ':' + basis,
          function () {
            return fetchBetChunk(partnerId, fromUnix, toUnix, basis, { partnerUserId: pid });
          },
          reportErrors,
        );
        if (Array.isArray(rows)) {
          for (var r = 0; r < rows.length; r += 1) {
            if (rows[r] && rows[r].id) byId.set(String(rows[r].id), rows[r]);
          }
        }
      }
      var act = await fetchActivityLogPaginated(
        partnerId,
        fromUnix,
        toUnix,
        5,
        { playerName: pid },
        reportErrors,
      );
      activityRows = activityRows.concat(act.rows);
    }

    var bets = Array.from(byId.values());
    var logResult = await fetchAuditLogs(
      bets,
      partnerId,
      {
        maxLogBets: config.maxLogBets ?? 500,
        maxEventLogs: config.maxEventLogs ?? 150,
        logConcurrency: config.logConcurrency ?? 4,
        focusPlayerIds: playerIds,
      },
      reportErrors,
    );

    var metadata = await getMetadata();
    var stamp = new Date().toISOString().replace(/[:.]/g, '-');
    var filename = 'gslive-player-deep-' + playerIds.slice(0, 3).join('_') + '-' + stamp + '.json';
    downloadJson(filename, {
      generatedAt: new Date().toISOString(),
      flavor: detectFlavor(),
      source: {
        collectorVersion: '2.0-player-deep',
        partnerId: partnerId,
        focusPlayerIds: playerIds,
        from: new Date(fromUnix * 1000).toISOString(),
        to: new Date(toUnix * 1000).toISOString(),
        fromUnix: fromUnix,
        toUnix: toUnix,
      },
      metadata: metadata,
      bets: bets,
      betLogs: logResult.betLogs,
      eventLogs: logResult.eventLogs,
      activityLog: activityRows,
      priceSnapshots: logResult.priceSnapshots,
      reportErrors: reportErrors,
    });
    return {
      filename: filename,
      players: playerIds,
      bets: bets.length,
      betLogs: Object.keys(logResult.betLogs).length,
      eventLogs: Object.keys(logResult.eventLogs).length,
      activityLogRows: activityRows.length,
    };
  };

  window.gsliveCollectFromHash = async function (overrides) {
    var hash = String(window.location.hash || '');
    var qIndex = hash.indexOf('?');
    var params = new URLSearchParams(qIndex >= 0 ? hash.slice(qIndex + 1) : window.location.search);
    var hashBasis = params.get('dateFilterBy');
    var bases =
      overrides && Array.isArray(overrides.dateFilterBys) && overrides.dateFilterBys.length > 0
        ? overrides.dateFilterBys
        : hashBasis
          ? Array.from(new Set([hashBasis].concat(DEFAULT_BASES)))
          : DEFAULT_BASES;
    var opts = Object.assign(
      {
        partnerId: 118,
        from: params.get('from'),
        to: params.get('to'),
        toTime: params.has('toTime') ? Number(params.get('toTime')) : 0,
        dateFilterBys: bases,
        minVolume: params.has('minVolume') ? Number(params.get('minVolume')) : undefined,
        maxTimeUntilScore: params.has('maxTimeUntilScore')
          ? Number(params.get('maxTimeUntilScore'))
          : undefined,
      },
      overrides || {},
    );
    return window.gsliveCollect(opts);
  };

  console.log(
    '[gsliveCollect 2.1-deep] ready. Call await window.gsliveCollectFromHash({partnerId: 118}), window.gsliveCollect({...}), or window.gsliveCollectPlayerDeep({partnerId: 118, playerIds: [...]}).',
  );
})();
