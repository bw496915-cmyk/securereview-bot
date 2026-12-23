function resolvePublicLogoUrl(publicBaseUrl?: string): string {
  const raw = (
    publicBaseUrl ??
    process.env.PUBLIC_BASE_URL ??
    process.env.MINIAPP_PUBLIC_URL ??
    process.env.TELEGRAM_MINIAPP_URL ??
    ''
  ).trim();
  if (!raw) return '/logo.png';
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return new URL('/logo.png', parsed.origin).href;
    }
  } catch {
    // Fall back to relative path when env URL is malformed.
  }
  return '/logo.png';
}

export function buildMiniAppHtml(options?: { publicBaseUrl?: string }): string {
  const ogLogoUrl = resolvePublicLogoUrl(options?.publicBaseUrl);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
  <title>Security &amp; Betting Integrity Mini App</title>
  <meta name="application-name" content="Securereview Audit Bot">
  <meta name="description" content="Independent cross-domain sportsbook integrity, pricing, settlement &amp; forensic audit console across gsLive, gsBuilder (PPM), and Fantasy402.">
  <meta name="theme-color" content="#0c0f15">
  <meta name="color-scheme" content="dark">
  <link rel="icon" type="image/png" href="/brand/icon.png?size=64">
  <link rel="shortcut icon" href="/favicon.ico">
  <link rel="apple-touch-icon" sizes="192x192" href="/apple-touch-icon.png">
  <link rel="manifest" href="/manifest.webmanifest">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="Securereview Audit Bot">
  <meta property="og:title" content="Betting Integrity &amp; Pricing Audit — Mini App">
  <meta property="og:description" content="Independent cross-domain sportsbook audit across gsLive, gsBuilder (PPM), and Fantasy402.">
  <meta property="og:image" content="${ogLogoUrl}">
  <meta property="og:image:type" content="image/png">
  <meta name="twitter:card" content="summary">
  <meta name="twitter:title" content="Betting Integrity &amp; Pricing Audit — Mini App">
  <meta name="twitter:image" content="${ogLogoUrl}">
  <script src="https://telegram.org/js/telegram-web-app.js"></script>
  <style>
    :root {
      --bg: #0c0f15;
      --surface: #141923;
      --surface-2: #1b2230;
      --border: #252e40;
      --text: #edf1f8;
      --muted: #8b98b1;
      --accent: #60a5fa;
      --pos: #34d399;
      --neg: #f87171;
      --warn: #fbbf24;
      --watch: #a78bfa;
    }
    * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
    body {
      margin: 0;
      font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      font-size: 13.5px;
      line-height: 1.45;
      padding-bottom: 76px;
    }
    a { color: var(--accent); text-decoration: none; }
    .hdr {
      position: sticky; top: 0; z-index: 30;
      background: rgba(12, 15, 21, 0.94);
      backdrop-filter: blur(12px);
      border-bottom: 1px solid var(--border);
      padding: 10px 14px;
      display: flex; align-items: center; justify-content: space-between; gap: 10px;
    }
    .hdr-title { font-weight: 700; font-size: 14.5px; display: flex; align-items: center; gap: 8px; }
    .hdr-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--pos); box-shadow: 0 0 8px var(--pos); }
    .hdr-actions { display: flex; gap: 6px; }
    .btn {
      background: var(--surface-2); border: 1px solid var(--border); color: var(--text);
      border-radius: 8px; padding: 6px 10px; font-size: 12px; font-weight: 600; cursor: pointer;
    }
    .btn:active { transform: scale(0.97); }
    .btn-accent { background: rgba(96,165,250,0.16); border-color: rgba(96,165,250,0.4); color: #93c5fd; }
    .btn-warn { background: rgba(251,191,36,0.14); border-color: rgba(251,191,36,0.4); color: #fcd34d; }
    .wrap { max-width: 1120px; margin: 0 auto; padding: 12px 14px; }
    .tab-pane { display: none; }
    .tab-pane.active { display: block; }
    .kpis { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; margin-bottom: 14px; }
    @media (min-width: 680px) { .kpis { grid-template-columns: repeat(4, 1fr); } }
    .kpi {
      background: var(--surface); border: 1px solid var(--border); border-radius: 12px;
      padding: 11px 12px; position: relative; overflow: hidden;
    }
    .kpi::before { content: ""; position: absolute; left: 0; right: 0; top: 0; height: 2px; background: var(--border); }
    .kpi.accent::before { background: var(--accent); }
    .kpi.pos-top::before { background: var(--pos); }
    .kpi.warn-top::before { background: var(--warn); }
    .kpi.watch-top::before { background: var(--watch); }
    .kpi.neg-top::before { background: var(--neg); }
    .kpi-lbl { font-size: 11px; color: var(--muted); }
    .kpi-val { font-size: 20px; font-weight: 700; margin-top: 2px; font-variant-numeric: tabular-nums; }
    .kpi-sub { font-size: 10.5px; color: var(--muted); margin-top: 2px; }
    .sec-h { font-size: 14px; font-weight: 700; margin: 16px 0 8px; display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .card {
      background: var(--surface); border: 1px solid var(--border); border-radius: 12px;
      padding: 12px; margin-bottom: 10px;
    }
    .card.clickable { cursor: pointer; transition: border-color .15s; }
    .card.clickable:hover { border-color: var(--accent); }
    .row-between { display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; }
    .chips { display: flex; gap: 6px; flex-wrap: wrap; margin: 8px 0 10px; }
    .chip {
      background: var(--surface); border: 1px solid var(--border); color: var(--muted);
      border-radius: 999px; padding: 5px 10px; font-size: 11.5px; cursor: pointer;
    }
    .chip.active { background: rgba(96,165,250,0.18); border-color: var(--accent); color: var(--accent); font-weight: 600; }
    .search {
      width: 100%; background: var(--surface); border: 1px solid var(--border); color: var(--text);
      border-radius: 10px; padding: 9px 12px; font-size: 13.5px; outline: none; margin-bottom: 10px;
    }
    .search:focus { border-color: var(--accent); }
    .badge { display: inline-block; padding: 2px 7px; border-radius: 999px; font-size: 10.5px; font-weight: 600; white-space: nowrap; }
    .b-high { background: rgba(248,113,113,0.18); color: #fca5a5; border: 1px solid rgba(248,113,113,0.35); }
    .b-med { background: rgba(251,191,36,0.16); color: #fcd34d; border: 1px solid rgba(251,191,36,0.35); }
    .b-low { background: rgba(96,165,250,0.16); color: #93c5fd; border: 1px solid rgba(96,165,250,0.35); }
    .b-watch { background: rgba(167,139,250,0.16); color: #c4b5fd; border: 1px solid rgba(167,139,250,0.35); }
    .b-none { background: rgba(139,152,177,0.12); color: var(--muted); border: 1px solid var(--border); }
    .pill {
      display: inline-block; padding: 1px 6px; border-radius: 5px; font-size: 10.5px;
      font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
      background: var(--surface-2); color: #cbd5e1; border: 1px solid var(--border); margin: 1px 2px 1px 0;
    }
    .pill-warn { background: rgba(251,191,36,0.12); color: #fcd34d; border-color: rgba(251,191,36,0.38); }
    .pill-pos { background: rgba(52,211,153,0.14); color: #6ee7b7; border-color: rgba(52,211,153,0.35); }
    .pill-neg { background: rgba(248,113,113,0.14); color: #fca5a5; border-color: rgba(248,113,113,0.35); }
    .pos { color: var(--pos); font-weight: 600; }
    .neg { color: var(--neg); font-weight: 600; }
    .muted { color: var(--muted); }
    .meta { font-size: 11.5px; color: var(--muted); margin-top: 4px; }
    .chain-flow { font-size: 13px; line-height: 1.8; margin: 6px 0; }
    .chain-node {
      display: inline-block; padding: 2px 8px; border-radius: 6px; font-weight: 700; cursor: pointer;
      background: var(--surface-2); border: 1px solid var(--border); color: var(--accent);
    }
    .chain-node:hover { border-color: var(--accent); }
    .grid-2 { display: grid; grid-template-columns: 1fr; gap: 10px; }
    @media (min-width: 720px) { .grid-2 { grid-template-columns: repeat(2, 1fr); } }
    .nav {
      position: fixed; bottom: 0; left: 0; right: 0; z-index: 40;
      background: rgba(12, 15, 21, 0.96); backdrop-filter: blur(12px);
      border-top: 1px solid var(--border);
      display: grid; grid-template-columns: repeat(6, 1fr);
      padding: 6px 4px calc(6px + env(safe-area-inset-bottom, 0px));
    }
    .nav-btn {
      background: none; border: none; color: var(--muted); font-size: 10.5px; font-weight: 600;
      display: flex; flex-direction: column; align-items: center; gap: 2px; cursor: pointer; padding: 4px 2px;
    }
    .nav-btn .ico { font-size: 17px; }
    .nav-btn.active { color: var(--accent); }
    .drawer-bg {
      position: fixed; inset: 0; z-index: 60; background: rgba(0,0,0,0.68);
      display: none; align-items: flex-end; justify-content: center;
    }
    .drawer-bg.open { display: flex; }
    .drawer {
      background: var(--bg); border-top: 1px solid var(--border);
      border-radius: 16px 16px 0 0; width: 100%; max-width: 920px;
      max-height: 89vh; overflow-y: auto; padding: 14px 16px 28px;
    }
    .drawer-head {
      position: sticky; top: -14px; background: var(--bg); padding: 8px 0 10px;
      border-bottom: 1px solid var(--border); display: flex; justify-content: space-between; align-items: center; z-index: 2;
    }
    .tbl-wrap { overflow-x: auto; border: 1px solid var(--border); border-radius: 10px; background: var(--surface); }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    th, td { padding: 7px 9px; border-bottom: 1px solid var(--border); text-align: left; white-space: nowrap; }
    th { background: var(--surface-2); color: var(--muted); font-weight: 600; }
    td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
    .svg-box { width: 100%; height: auto; display: block; margin: 8px 0; }
    .domain-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; }
    .domain-desc { font-size: 11.5px; color: var(--muted); margin: 4px 0 8px; }
    .view-row { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 6px 0; border-bottom: 1px solid var(--border); }
    .view-row:last-child { border-bottom: none; }
    .view-cmd { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 11px; color: #cbd5e1; }
    .view-desc { font-size: 11px; color: var(--muted); }
    .toast {
      position: fixed; top: 56px; left: 50%; transform: translateX(-50%); z-index: 90;
      background: var(--surface-2); border: 1px solid var(--accent); color: var(--text);
      padding: 7px 14px; border-radius: 999px; font-size: 12px; display: none;
    }

    body { background: radial-gradient(1200px 520px at 50% -12%, rgba(96,165,250,0.10), transparent 62%), var(--bg); }
    .wrap { max-width: 1480px; }
    .hdr-sub { font-size: 10.5px; color: var(--muted); font-weight: 500; margin-top: 2px; }
    .live-pill { display: inline-flex; align-items: center; gap: 5px; font-size: 10.5px; color: var(--muted); border: 1px solid var(--border); border-radius: 999px; padding: 2px 8px; white-space: nowrap; }
    .live-pill .dot { width: 6px; height: 6px; border-radius: 50%; background: var(--muted); }
    .live-pill.on { color: #6ee7b7; border-color: rgba(52,211,153,0.35); background: rgba(52,211,153,0.08); }
    .live-pill.on .dot { background: var(--pos); box-shadow: 0 0 8px var(--pos); }
    .fresh-banner { border-radius: 12px; padding: 10px 12px; margin-bottom: 10px; border: 1px solid var(--border); background: var(--surface); font-size: 12px; }
    .fresh-banner.warn { border-color: rgba(251,191,36,0.4); background: rgba(251,191,36,0.08); }
    .fresh-banner.ok { border-color: rgba(52,211,153,0.3); background: rgba(52,211,153,0.06); }
    .fresh-banner.err { border-color: rgba(248,113,113,0.45); background: rgba(248,113,113,0.08); }
    .fresh-grid { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 6px; }
    .fresh-pill { background: var(--surface-2); border: 1px solid var(--border); border-radius: 8px; padding: 4px 8px; font-size: 10.5px; color: var(--muted); }
    .fresh-pill b { color: var(--text); }
    .auth-gate[hidden] { display: none !important; }
    .auth-gate { position: fixed; inset: 0; z-index: 80; background: rgba(6,9,14,0.86); backdrop-filter: blur(10px); display: flex; align-items: center; justify-content: center; padding: 18px; }
    .auth-card { width: min(420px, 100%); background: var(--surface); border: 1px solid var(--border); border-radius: 16px; padding: 20px; box-shadow: 0 24px 80px rgba(0,0,0,0.45); }
    .auth-card h2 { margin: 8px 0 4px; font-size: 18px; }
    .auth-card p { margin: 0 0 12px; color: var(--muted); font-size: 12px; }
    .auth-card input { width: 100%; background: var(--bg); border: 1px solid var(--border); color: var(--text); border-radius: 10px; padding: 10px 12px; font-size: 13px; margin-bottom: 10px; outline: none; }
    .auth-card input:focus { border-color: var(--accent); }
    .auth-card .btn { width: 100%; padding: 10px; font-size: 13px; }
    .loading-card { display: flex; align-items: center; gap: 10px; color: var(--muted); }
    .spinner { width: 14px; height: 14px; border-radius: 50%; border: 2px solid var(--border); border-top-color: var(--accent); animation: spin 0.8s linear infinite; }
    @keyframes spin { to { transform: rotate(360deg); } }
  </style>
</head>
<body>
  <header class="hdr">
    <div class="hdr-title">
      <img src="/brand/icon.png?size=64" width="28" height="28" style="border-radius:7px;flex-shrink:0" alt="">
      <div>
        <div style="display:flex;align-items:center;gap:7px"><span class="hdr-dot"></span>Security &amp; Betting Integrity</div>
        <div class="hdr-sub">gsLive &amp; gsBuilder Audit · Fantasy402</div>
      </div>
      <span class="live-pill" id="live-pill"><span class="dot"></span><span id="live-text">Connecting…</span></span>
    </div>
    <div class="hdr-actions">
      <button class="btn" id="btn-refresh" title="Reload snapshot data">↻ Refresh</button>
      <button class="btn btn-accent" id="btn-rerun">🔄 Re-Run</button>
      <a class="btn" href="/reports/index.html" target="_blank">Dashboard ↗</a>
    </div>
  </header>

  <div class="wrap" style="padding-bottom:0">
    <div class="chips" id="domain-switch" style="margin:0">
      <button class="chip active" data-dom="all">🌐 All Domains</button>
      <button class="chip" data-dom="gslive">🟢 gsLive (plive)</button>
      <button class="chip" data-dom="gsbuilder">🟣 gsBuilder (PPM)</button>
      <button class="chip" data-dom="fantasy402">🔵 Fantasy402</button>
    </div>
  </div>

  <div class="toast" id="toast"></div>

  <main class="wrap">
    <!-- TAB 1: OVERVIEW -->
    <section class="tab-pane active" id="tab-overview">
      <div id="ov-freshness"></div>
      <div class="kpis" id="ov-kpis"></div>
      <div class="sec-h">
        <span>🧭 Domain Catalog &amp; Views</span>
        <span class="muted" id="ov-updated" style="font-size:11px;font-weight:500"></span>
      </div>
      <div class="grid-2" id="ov-domains"></div>
      <div class="sec-h"><span>🕸 Cross-Domain Audit &amp; Connections</span></div>
      <div id="ov-cross-domain"></div>
      <div class="sec-h">
        <span>🔴 Dedicated IP &amp; Firing-Chain Alerts</span>
        <button class="btn" onclick="switchTab('chains')">All Chains →</button>
      </div>
      <div id="ov-chains"></div>
      <div class="sec-h">
        <span id="ov-leaders-title">🎯 Top gsLive Live Alerts &amp; 🔥 Top gsBuilder Sharps</span>
        <button class="btn" onclick="switchTab('profiles')">All Profiles →</button>
      </div>
      <div class="grid-2" id="ov-leaders"></div>
      <div class="sec-h"><span>📄 Interactive Full HTML Reports</span></div>
      <div class="card" style="display:flex;gap:8px;flex-wrap:wrap">
        <a class="btn btn-accent" href="/reports/index.html" target="_blank">Main Audit Dashboard ↗</a>
        <a class="btn" href="/reports/dossiers/index.html" target="_blank">🟢 gsLive Dossiers ↗</a>
        <a class="btn btn-warn" href="/reports/gsbuilder-dossiers/index.html" target="_blank">🟣 gsBuilder Showcase ↗</a>
        <a class="btn" href="/reports/gsbuilder-dossiers/index.html#linkage" target="_blank">🔗 gsBuilder #linkage ↗</a>
      </div>
    </section>

    <!-- TAB 2: CHAINS & CO-BET -->
    <section class="tab-pane" id="tab-chains">
      <div class="sec-h">
        <span>🔗 Directed Firing-Order Syndicate Chains (1st Leader → Followers)</span>
        <a class="btn btn-warn" href="/reports/gsbuilder-dossiers/index.html#linkage" target="_blank">Open Full #linkage Report ↗</a>
      </div>
      <div id="chains-list" class="grid-2"></div>

      <div class="sec-h"><span>🤝 Co-Betting Lead/Lag &amp; IP Monitor</span></div>
      <input class="search" id="cobet-q" placeholder="Filter by player, agent, IP, event ID…">
      <div class="chips" id="cobet-chips">
        <button class="chip active" data-f="all">All</button>
        <button class="chip" data-f="before">⏪ Peer BEFORE</button>
        <button class="chip" data-f="after">⏩ Peer AFTER</button>
        <button class="chip" data-f="sync">⚡ ≤60s Sync</button>
        <button class="chip" data-f="ded_ip">🔴 Dedicated IP</button>
        <button class="chip" data-f="sameprice">🎯 Same-Price Split</button>
      </div>
      <div id="cobet-list"></div>

      <div class="sec-h"><span>📋 Side-by-Side Play-by-Play Co-Bet Ledger</span></div>
      <input class="search" id="plays-q" placeholder="Search leader, follower, event ID, prop…">
      <div class="tbl-wrap"><table id="plays-tbl"><thead><tr>
        <th>Δt</th><th>1st (Leader)</th><th>2nd (Follower)</th><th>Event / Market</th><th>Odds</th><th>Impact</th><th class="num">P&amp;L</th>
      </tr></thead><tbody></tbody></table></div>
    </section>

    <!-- TAB 3: PROFILES & WATCHLIST -->
    <section class="tab-pane" id="tab-profiles">
      <div class="chips" id="prof-source">
        <button class="chip active" data-src="gsbuilder">🟣 gsBuilder Dossiers</button>
        <button class="chip" data-src="gslive">🟢 gsLive Alerts</button>
        <button class="chip" data-src="fantasy402">🔵 Fantasy402</button>
        <button class="chip" data-src="customers">🧾 Customer Audit</button>
        <button class="chip" data-src="canonical">📐 Canonical</button>
        <button class="chip" data-src="watchlist">⭐ Watchlist</button>
      </div>
      <input class="search" id="prof-q" placeholder="Filter player, agent, sport, market ID, channel…">
      <div class="chips" id="prof-channels">
        <button class="chip active" data-ch="all">All</button>
        <button class="chip" data-ch="stat_edge">Stat Edge</button>
        <button class="chip" data-ch="low_leg_high_z">Low-Leg Burst</button>
        <button class="chip" data-ch="high_persistent_profit">High Profit</button>
        <button class="chip" data-ch="ev_hunter">+EV Hunter</button>
        <button class="chip" data-ch="gslive_flagged_overlap">gsLive Live Overlap</button>
        <button class="chip" data-ch="syndicate_linked_peer">Linked Peer</button>
      </div>
      <div id="prof-list" class="grid-2"></div>
    </section>

    <!-- TAB 4: SEARCH & IP -->
    <section class="tab-pane" id="tab-search">
      <div class="sec-h"><span>🔍 Universal Lookup (Player · IP · Agent · Event ID)</span></div>
      <input class="search" id="uni-q" placeholder="Type TOWN111, EMM102, 66.56.60.67, KFLATS69, 197770021…">
      <div id="uni-results"></div>
      <div class="sec-h"><span>🌐 All Dedicated &amp; Relay IP Cross-References</span></div>
      <div id="ip-list"></div>
    </section>

    <!-- TAB 5: WINNERS BREAKDOWNS, +EV & ISSUES -->
    <section class="tab-pane" id="tab-ev">
      <div class="sec-h"><span>🏆 Winners, P&amp;L &amp; Open Risk Breakdowns</span><a class="btn" id="win-html-link" href="/reports/winner_breakdowns/index.html" target="_blank" style="font-size:11px;padding:4px 8px">Full HTML ↗</a></div>
      <div class="kpis" id="win-domain-cards"></div>
      <div class="chips" id="win-dim">
        <button class="chip active" data-wdim="subSport">🏈 Sub-Sport</button>
        <button class="chip" data-wdim="channel">📡 Channel</button>
        <button class="chip" data-wdim="betType">🎟 Bet Type</button>
        <button class="chip" data-wdim="marketId">🏷 Market ID</button>
        <button class="chip" data-wdim="subSport_betType">Sub×Type</button>
        <button class="chip" data-wdim="channel_subSport">Ch×Sub</button>
        <button class="chip" data-wdim="subSport_marketId">Sub×Mkt</button>
      </div>
      <div class="chips" id="win-dom">
        <button class="chip active" data-wdom="">All Domains</button>
        <button class="chip" data-wdom="gslive">🟢 gsLive</button>
        <button class="chip" data-wdom="gsbuilder">🟣 gsBuilder</button>
        <button class="chip" data-wdom="fantasy402">🔵 F402 Open</button>
      </div>
      <div class="chips" id="win-sort">
        <button class="chip active" data-wsort="risk">Largest Risk</button>
        <button class="chip" data-wsort="net">Bettor Net Win</button>
        <button class="chip" data-wsort="winrate">Win % (n≥20)</button>
        <button class="chip" data-wsort="hold">Book Hold %</button>
      </div>
      <input class="search" id="win-q" placeholder="Filter NFL, alert, 2630, parlay, stat_edge…">
      <div class="meta" id="win-note" style="margin:4px 0 8px"></div>
      <div id="win-list"></div>
      <div class="sec-h"><span>📐 19-Dim Period, Market, Latency &amp; Value Slices</span><a class="btn" href="/reports/index.html#profiling" target="_blank" style="font-size:11px;padding:4px 8px">Dashboard #profiling ↗</a></div>
      <div class="chips" id="slice-dim">
        <button class="chip active" data-sdim="sport_period">🏟 Sport×Period</button>
        <button class="chip" data-sdim="period">⏱ Period</button>
        <button class="chip" data-sdim="market_period">🎯 Market×Period</button>
        <button class="chip" data-sdim="subSport_market_period">🏈 Sub×Mkt×Per</button>
        <button class="chip" data-sdim="market">📊 Market</button>
        <button class="chip" data-sdim="profile">⚙️ Profile</button>
        <button class="chip" data-sdim="agent">🏢 Agent</button>
      </div>
      <div class="chips" id="slice-dom">
        <button class="chip active" data-sdom="all">🌐 All Domains</button>
        <button class="chip" data-sdom="gslive">🟢 gsLive</button>
        <button class="chip" data-sdom="gsbuilder">🟣 gsBuilder</button>
        <button class="chip" data-sdom="fantasy402">🔵 F402 Open</button>
      </div>
      <div class="chips" id="slice-sort">
        <button class="chip active" data-ssort="netUsd">Bettor Net</button>
        <button class="chip" data-ssort="riskUsd">Settled Risk</button>
        <button class="chip" data-ssort="latencyP90">🐢 Accept p90</button>
        <button class="chip" data-ssort="slippageBps">📉 Slippage bps</button>
        <button class="chip" data-ssort="evBps">⚡ PPM EV bps</button>
        <button class="chip" data-ssort="clvBps">💎 Cust CLV bps</button>
      </div>
      <input class="search" id="slice-q" placeholder="Filter 1Q, 1H, FULL_GAME, NBA, SPREAD, TOTAL, Omega…">
      <div class="meta" id="slice-note" style="margin:4px 0 8px"></div>
      <div id="slice-list"></div>
      <div class="sec-h"><span>⚡ Top +EV Leaking gsBuilder Markets &amp; Events</span></div>
      <div class="grid-2" id="ev-grid"></div>
      <div class="sec-h"><span>⚠️ Deterministic Issues (gsLive Live &amp; gsBuilder)</span></div>
      <div class="chips" id="iss-src">
        <button class="chip active" data-src="gslive">🟢 gsLive Live Issues</button>
        <button class="chip" data-src="gsbuilder">🟣 gsBuilder Issues</button>
        <button class="chip" data-src="fantasy402">🔵 Fantasy402 Flags</button>
        <button class="chip" data-src="all">🌐 All</button>
      </div>
      <input class="search" id="iss-q" placeholder="Filter by rule code, player, event ID, market…">
      <div id="iss-list"></div>
    </section>

    <!-- TAB 6: MCP INTEGRATIONS -->
    <section class="tab-pane" id="tab-mcp">
      <div class="sec-h">
        <span>🔌 MCP Integrations (Cloudflare &amp; SportsDesk)</span>
        <div style="display:flex;gap:6px;align-items:center">
          <span class="muted" id="mcp-updated" style="font-size:11px;font-weight:500"></span>
          <button class="btn" id="mcp-probe-btn">🛰 Probe Live</button>
          <button class="btn" id="mcp-audit-btn">🌐 CF + R2 Audit</button>
        </div>
      </div>
      <div class="grid-2" id="mcp-list"></div>
      <div id="mcp-tools-box" style="margin-bottom:12px"></div>
      <div class="sec-h"><span>⚡ SportsDesk / BookDeskOps R2 Ops MCP</span></div>
      <div class="card">
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px">
          <button class="chip" data-sdop="freshness">📡 R2 Freshness</button>
          <button class="chip" data-sdop="gslive">🟢 gsLive Tally</button>
          <button class="chip" data-sdop="pending">⏳ F402 Pending</button>
          <button class="chip" data-sdop="agents">🕸 Agents</button>
          <button class="chip" data-sdop="patterns">👥 Sharp Patterns</button>
          <button class="chip" data-sdop="wagers">🎟 Wagers</button>
          <button class="chip" data-sdop="describe">🔍 Schema</button>
          <button class="chip" data-sdop="r2">📦 R2 Keys</button>
        </div>
        <input class="search" id="mcp-sd-q" placeholder="Optional filter (customerId, agent, sport, pattern, or R2 prefix)..." style="margin-bottom:6px">
        <div id="mcp-sd-out" style="margin-top:8px"></div>
      </div>
      <div class="sec-h"><span>☁️ Cloudflare Docs &amp; MCP Portal</span></div>
      <div class="card">
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px">
          <input class="search" id="mcp-cf-docs-q" placeholder="Search Cloudflare Docs MCP (auth-free), e.g. Access service token" style="flex:1;min-width:180px">
          <button class="btn btn-accent" id="mcp-cf-docs-btn">Search Docs</button>
          <button class="btn" id="mcp-portal-list-btn">🚪 Portal Upstreams</button>
          <button class="btn" id="mcp-portal-tools-btn">🔧 Portal Tools</button>
        </div>
        <div id="mcp-cf-out" style="margin-top:8px"></div>
      </div>
      <div class="sec-h"><span>🧠 DeepWiki Repository Q&amp;A</span></div>
      <div class="card">
        <input class="search" id="mcp-repo" placeholder="Repository owner/name, e.g. facebook/react" style="margin-bottom:8px">
        <input class="search" id="mcp-q" placeholder="Ask a question about this repository." style="margin-bottom:8px">
        <button class="btn btn-accent" id="mcp-ask-btn">Ask DeepWiki</button>
        <div id="mcp-answer" style="margin-top:10px"></div>
      </div>
    </section>
  </main>

  <nav class="nav">
    <button class="nav-btn active" data-tab="overview"><span class="ico">📊</span>Overview</button>
    <button class="nav-btn" data-tab="chains"><span class="ico">🔗</span>Chains</button>
    <button class="nav-btn" data-tab="profiles"><span class="ico">🔥</span>Profiles</button>
    <button class="nav-btn" data-tab="search"><span class="ico">🔍</span>Search/IP</button>
    <button class="nav-btn" data-tab="ev"><span class="ico">⚡</span>+EV/Issues</button>
    <button class="nav-btn" data-tab="mcp"><span class="ico">🔌</span>MCP</button>
  </nav>

  <!-- PLAYER FORENSIC DRAWER -->
  <div class="drawer-bg" id="drawer-bg">
    <div class="drawer" id="drawer">
      <div class="drawer-head">
        <div id="drawer-title" style="font-weight:700;font-size:16px"></div>
        <div style="display:flex;gap:6px">
          <button class="btn btn-warn" id="drawer-watch">⭐ Watch</button>
          <button class="btn" id="drawer-close">✕ Close</button>
        </div>
      </div>
      <div id="drawer-body"></div>
    </div>
  </div>


<div class="auth-gate" id="auth-gate" hidden>
  <div class="auth-card">
    <div style="font-size:26px">🔐</div>
    <h2>Mini App API key required</h2>
    <p id="auth-msg">Enter the Mini App API key to load live audit data. Telegram launches include it automatically.</p>
    <input id="auth-key" type="password" placeholder="Paste Mini App API key" autocomplete="off" spellcheck="false">
    <button class="btn btn-accent" id="auth-connect">Unlock audit data</button>
    <p style="margin-top:10px;margin-bottom:0">Local key file: <code>data/miniapp-api-key.txt</code></p>
  </div>
</div>

<script>
(() => {
  const pageParams = new URLSearchParams(location.search);
  let miniApiKey = (() => {
    const fromUrl = pageParams.get('api_key') || '';
    try { return fromUrl || sessionStorage.getItem('miniapp_api_key') || ''; } catch { return fromUrl; }
  })();
  const withKey = (u) => {
    if (!miniApiKey) return u;
    const sep = u.includes('?') ? '&' : '?';
    return u + sep + 'api_key=' + encodeURIComponent(miniApiKey);
  };
  const rewriteReportLinks = (root) => {
    (root || document).querySelectorAll('a[href^="/reports/"]').forEach((a) => {
      const orig = a.getAttribute('data-orig-href') || a.getAttribute('href');
      a.setAttribute('data-orig-href', orig);
      a.setAttribute('href', withKey(orig));
    });
  };
  const tg = window.Telegram && window.Telegram.WebApp;
  if (tg) {
    tg.ready();
    tg.expand();
    const tp = tg.themeParams || {};
    if (tp.bg_color) document.documentElement.style.setProperty('--bg', tp.bg_color);
    if (tp.secondary_bg_color) document.documentElement.style.setProperty('--surface', tp.secondary_bg_color);
    if (tp.text_color) document.documentElement.style.setProperty('--text', tp.text_color);
    if (tp.hint_color) document.documentElement.style.setProperty('--muted', tp.hint_color);
    if (tp.button_color) document.documentElement.style.setProperty('--accent', tp.button_color);
  }
  const haptic = () => { try { tg && tg.HapticFeedback && tg.HapticFeedback.impactOccurred('light'); } catch {} };
  const esc = (s) => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  const money = (v) => { const n = Number(v||0); return (n < 0 ? '-$' : '$') + Math.abs(Math.round(n)).toLocaleString('en-US'); };
  const moneyS = (v) => { const n = Number(v||0); return (n > 0.005 ? '+' : '') + money(n); };
  const pct = (v) => (Number(v||0) * 100).toFixed(1) + '%';
  const pCls = (v) => Number(v||0) > 0.005 ? 'pos' : Number(v||0) < -0.005 ? 'neg' : 'muted';
  const sevBadge = (s) => {
    const c = s === 'high' ? 'b-high' : s === 'medium' ? 'b-med' : s === 'low' ? 'b-low' : s === 'watch' ? 'b-watch' : 'b-none';
    return '<span class="badge ' + c + '">' + esc(s || 'none') + '</span>';
  };
  const fmtDelta = (v) => {
    if (v === null || v === undefined || v === '') return '—';
    const n = Number(v); if (!Number.isFinite(n)) return '—';
    const sign = n > 0 ? '+' : n < 0 ? '-' : '';
    const a = Math.abs(Math.round(n));
    if (a < 60) return sign + a + 's';
    if (a < 3600) return sign + Math.floor(a/60) + 'm ' + (a%60) + 's';
    return sign + Math.floor(a/3600) + 'h ' + Math.floor((a%3600)/60) + 'm';
  };
  const toast = (msg) => {
    const el = document.getElementById('toast');
    el.textContent = msg; el.style.display = 'block';
    clearTimeout(window._tTimer);
    window._tTimer = setTimeout(() => { el.style.display = 'none'; }, 2400);
  };

  let liveSocket = null;
  let liveRetryTimer = null;
  function setLive(on, text) {
    const pill = document.getElementById('live-pill');
    const lbl = document.getElementById('live-text');
    if (pill) pill.classList.toggle('on', Boolean(on));
    if (lbl) lbl.textContent = text || (on ? 'Live' : 'Offline');
  }
  function activeTabName() {
    const pane = document.querySelector('.tab-pane.active');
    return pane ? pane.id.replace('tab-', '') : 'overview';
  }
  async function loadTabData(tab) {
    if (tab === 'chains') { await loadChains(); await loadCoBet(); await loadPlays(); return; }
    if (tab === 'profiles') { await loadProfiles(); return; }
    if (tab === 'search') { await loadIps(); return; }
    if (tab === 'ev') { await loadWinners(); await loadSlices(); await loadEv(); await loadIssues(); return; }
    if (tab === 'mcp') { await loadMcp(); }
  }
  async function refreshAll() {
    await loadOverview();
    await loadDomainCatalog();
    const tab = activeTabName();
    if (tab !== 'overview') await loadTabData(tab);
  }
  function connectLive() {
    try {
      if (liveSocket && (liveSocket.readyState === 0 || liveSocket.readyState === 1)) return;
      if (liveRetryTimer) { clearTimeout(liveRetryTimer); liveRetryTimer = null; }
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = proto + '//' + location.host + '/ws' + (miniApiKey ? '?api_key=' + encodeURIComponent(miniApiKey) : '');
      const ws = new WebSocket(wsUrl);
      liveSocket = ws;
      ws.onopen = function () { setLive(true, 'Live'); };
      ws.onmessage = function (ev) {
        let msg = null;
        try { msg = JSON.parse(String(ev.data)); } catch (e) { return; }
        if (!msg || !msg.type) return;
        if (msg.type === 'audit_reloaded' || msg.type === 'fantasy402_refreshed' || msg.type === 'customer_audit_refreshed') {
          setLive(true, 'Updating…');
          refreshAll().then(function () { setLive(true, 'Live'); toast('✅ Data updated'); })
            .catch(function (e) { setLive(false, 'Offline'); toast('⚠️ Refresh failed: ' + e.message); });
        }
      };
      ws.onclose = function () {
        if (liveSocket === ws) liveSocket = null;
        setLive(false, 'Reconnecting…');
        if (!authGateShown) {
          if (liveRetryTimer) clearTimeout(liveRetryTimer);
          liveRetryTimer = setTimeout(connectLive, 4000);
        }
      };
      ws.onerror = function () {};
    } catch (e) {
      setLive(false, 'Offline');
    }
  }
  function renderFreshness(d) {
    const el = document.getElementById('ov-freshness');
    if (!el) return;
    const sk = d && d.domainSkew;
    const fr = d && d.freshness;
    if (!sk && !fr) { el.innerHTML = ''; return; }
    const bad = Boolean((sk && sk.skewed) || (fr && fr.coherent === false));
    const bits = [];
    if (sk && sk.skewed) {
      bits.push('⚠️ <b>Snapshot skew detected</b> — max spread <b>' + fmtDelta(sk.maxSkewSec) + '</b>' +
        ((sk.missingDomains && sk.missingDomains.length) ? ' · missing: ' + esc(sk.missingDomains.join(', ')) : '') +
        ((sk.invalidDomains && sk.invalidDomains.length) ? ' · invalid: ' + esc(sk.invalidDomains.join(', ')) : ''));
    } else if (sk) {
      bits.push('✓ <b>Per-domain snapshots aligned</b> — max spread ' + fmtDelta(sk.maxSkewSec));
    }
    if (fr && fr.coherent === false && !(sk && sk.skewed)) {
      bits.push('⚠️ Snapshot file spread <b>' + fmtDelta(fr.maxSkewSec) + '</b> exceeds threshold');
    }
    const labels = { gslive: 'gsLive', gsbuilder: 'gsBuilder', fantasy402: 'Fantasy402', customeraudit: 'Customer Audit' };
    const rows = ((sk && sk.domains) || []).map(function (row) {
      const cap = row.capturedAt ? new Date(row.capturedAt).toLocaleString() : 'missing';
      const skew = row.skewVsNewestSec === null || row.skewVsNewestSec === undefined ? '' : ' (' + fmtDelta(row.skewVsNewestSec) + ')';
      return '<span class="fresh-pill"><b>' + esc(labels[row.domain] || row.domain) + '</b> ' + esc(cap) + esc(skew) + '</span>';
    }).join('');
    el.innerHTML = '<div class="fresh-banner ' + (bad ? 'warn' : 'ok') + '"><div>' + bits.join(' · ') + '</div>' +
      (rows ? '<div class="fresh-grid">' + rows + '</div>' : '') + '</div>';
  }

  let state = {
    domain: 'all',
    summary: null,
    domainCatalog: null,
    chains: [],
    cobetFilter: 'all',
    profSource: 'gsbuilder',
    profChannel: 'all',
    issSource: 'gslive',
    watchlist: [],
    activePlayer: null,
  };

  window.setDomain = (dom) => {
    const clean = (dom || 'all').toLowerCase();
    const catalog = state.domainCatalog;
    let norm = 'all';
    if (clean && clean !== 'all' && clean !== 'both' && clean !== 'combined') {
      const found = catalog && catalog.domains
        ? catalog.domains.find((d) => d.id === clean || (d.aliases || []).includes(clean))
        : null;
      if (found) norm = found.id;
      else if (clean === 'gslive' || clean === 'gsbuilder' || clean === 'fantasy402') norm = clean;
    }
    state.domain = norm;
    document.querySelectorAll('#domain-switch .chip').forEach((x) => x.classList.toggle('active', x.getAttribute('data-dom') === norm));
    if (norm === 'gslive' || norm === 'gsbuilder' || norm === 'fantasy402') {
      state.profSource = norm;
      state.issSource = norm;
      state.profChannel = 'all';
    }
    renderProfChannels();
    document.querySelectorAll('#prof-source .chip').forEach((x) => x.classList.toggle('active', x.getAttribute('data-src') === state.profSource));
    document.querySelectorAll('#iss-src .chip').forEach((x) => x.classList.toggle('active', x.getAttribute('data-src') === state.issSource));
    if (state.summary) renderOverview(state.summary);
    else renderDomainCatalog(null);
    const activeTab = document.querySelector('.tab-pane.active')?.id;
    if (activeTab === 'tab-profiles') loadProfiles();
    if (activeTab === 'tab-ev') loadIssues();
  };

  window.switchTab = (tab) => {
    haptic();
    document.querySelectorAll('.tab-pane').forEach((p) => p.classList.toggle('active', p.id === 'tab-' + tab));
    document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.getAttribute('data-tab') === tab));
    if (tab === 'chains') { loadChains(); loadCoBet(); loadPlays(); }
    if (tab === 'profiles') loadProfiles();
    if (tab === 'search') loadIps();
    if (tab === 'ev') { loadWinners(); loadSlices(); loadEv(); loadIssues(); }
    if (tab === 'mcp') loadMcp();
  };
  document.querySelectorAll('.nav-btn').forEach((b) => b.addEventListener('click', () => switchTab(b.getAttribute('data-tab'))));

  let authGateShown = false;
  function showAuthGate(message) {
    const gate = document.getElementById('auth-gate');
    if (!gate) return;
    const msg = document.getElementById('auth-msg');
    if (msg && message) msg.textContent = message;
    gate.hidden = false;
    authGateShown = true;
    const input = document.getElementById('auth-key');
    if (input) setTimeout(function () { input.focus(); }, 60);
  }
  function hideAuthGate() {
    const gate = document.getElementById('auth-gate');
    if (gate) gate.hidden = true;
    authGateShown = false;
  }
  async function api(url, opts) {
    const headers = Object.assign({}, (opts && opts.headers) || {});
    if (miniApiKey) headers['x-api-key'] = miniApiKey;
    const r = await fetch(url, Object.assign({}, opts || {}, { headers }));
    if (r.status === 401) {
      showAuthGate('The Mini App API key is missing or invalid. Unlock to load audit data.');
      const e = new Error('API key required');
      e.status = 401;
      throw e;
    }
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  }

  function renderPnlSvg(legs) {
    if (!legs || legs.length < 2) return '';
    let run = 0, runEv = 0;
    const pts = legs.map((l) => { run += Number(l.result ?? l.groupResult ?? 0); runEv += Number(l.ev ?? 0); return { y: run, ev: runEv }; });
    const allY = [0, ...pts.map((p) => p.y), ...pts.map((p) => p.ev)];
    const minY = Math.min(...allY), maxY = Math.max(...allY), span = Math.max(maxY - minY, 1);
    const w = 520, h = 130, pad = 12;
    const sx = (i) => pad + (i / Math.max(pts.length - 1, 1)) * (w - pad * 2);
    const sy = (v) => pad + ((maxY - v) / span) * (h - pad * 2);
    const line = pts.map((p, i) => (i ? 'L' : 'M') + sx(i).toFixed(1) + ',' + sy(p.y).toFixed(1)).join(' ');
    const evLine = pts.map((p, i) => (i ? 'L' : 'M') + sx(i).toFixed(1) + ',' + sy(p.ev).toFixed(1)).join(' ');
    const stroke = run >= 0 ? '#34d399' : '#f87171';
    return '<svg viewBox="0 0 ' + w + ' ' + h + '" class="svg-box">' +
      '<line x1="' + pad + '" y1="' + sy(0).toFixed(1) + '" x2="' + (w - pad) + '" y2="' + sy(0).toFixed(1) + '" stroke="#2c3547" stroke-dasharray="4 4"/>' +
      '<path d="' + evLine + '" fill="none" stroke="#fbbf24" stroke-width="1.6" stroke-dasharray="4 3"/>' +
      '<path d="' + line + '" fill="none" stroke="' + stroke + '" stroke-width="2.2"/>' +
      '</svg>';
  }

  window.openPlayer = async (id) => {
    if (!id) return;
    haptic();
    state.activePlayer = id.toUpperCase();
    document.getElementById('drawer-bg').classList.add('open');
    document.getElementById('drawer-title').innerHTML = 'Loading <code>' + esc(id) + '</code>…';
    document.getElementById('drawer-body').innerHTML = '<div class="muted" style="padding:16px">Fetching cross-domain forensics…</div>';
    try {
      const d = await api('/api/player/' + encodeURIComponent(id));
      const watched = state.watchlist.includes(d.playerId.toUpperCase());
      document.getElementById('drawer-watch').textContent = watched ? '★ Watching' : '⭐ Watch';
      document.getElementById('drawer-title').innerHTML = esc(d.playerId) + ' <span class="muted" style="font-size:12px">(' + esc(d.agent) + ')</span>';
      const gs = d.gslive, ppm = d.ppm, f402 = d.fantasy402;
      const parts = [];
      parts.push('<div class="kpis" style="margin-top:10px">' +
        '<div class="kpi pos-top"><div class="kpi-lbl">Combined P&amp;L</div><div class="kpi-val ' + pCls(d.combinedProfit) + '">' + moneyS(d.combinedProfit) + '</div><div class="kpi-sub">gsLive + PPM</div></div>' +
        '<div class="kpi accent"><div class="kpi-lbl">gsLive</div><div class="kpi-val ' + pCls(gs ? gs.profit : 0) + '">' + (gs ? moneyS(gs.profit) : '—') + '</div><div class="kpi-sub">' + (gs ? gs.tickets + 't · Z ' + Number(gs.winZ).toFixed(2) : 'not active') + '</div></div>' +
        '<div class="kpi watch-top"><div class="kpi-lbl">PPM</div><div class="kpi-val ' + pCls(ppm ? ppm.profit : 0) + '">' + (ppm ? moneyS(ppm.profit) : '—') + '</div><div class="kpi-sub">' + (ppm ? ppm.legs + 'L · +EV ' + ppm.positiveEvLegs : 'not active') + '</div></div>' +
        '<div class="kpi"><div class="kpi-lbl">🔵 F402 Open Risk</div><div class="kpi-val">' + (f402 ? money(f402.openRisk) : '—') + '</div><div class="kpi-sub">' + (f402 ? f402.wagers + 't · ' + f402.flagsCount + ' flags' : 'not active') + '</div></div>' +
        '</div>');

      const docBtns = [];
      if (d.ppmDossierUrl) docBtns.push('<a class="btn btn-warn" href="' + esc(d.ppmDossierUrl) + '" target="_blank">📄 Full PPM Dossier HTML ↗</a>');
      if (d.gsDossierUrl) docBtns.push('<a class="btn btn-accent" href="' + esc(d.gsDossierUrl) + '" target="_blank">📄 Full gsLive Dossier HTML ↗</a>');
      if (f402 && d.managerToolsUrls && d.managerToolsUrls.fantasy402) docBtns.push('<a class="btn" href="' + esc(d.managerToolsUrls.fantasy402) + '" target="_blank" rel="noopener">🔗 Open on fantasy402.com ↗</a>');
      if (docBtns.length) parts.push('<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px">' + docBtns.join('') + '</div>');

      if (d.whyFlagged && d.whyFlagged.reasons && d.whyFlagged.reasons.length) {
        const wfTitle = d.whyFlagged.isFlagged ? '🚨 Why Flagged' : 'ℹ️ Screening Verdict';
        parts.push('<div class="card" style="border-left:3px solid ' + (d.whyFlagged.isFlagged ? 'var(--neg)' : 'var(--accent)') + '">' +
          '<div class="row-between"><b>' + wfTitle + '</b><span class="pill ' + (d.whyFlagged.isFlagged ? 'pill-warn' : '') + '">' + esc(d.whyFlagged.headline) + '</span></div>' +
          '<div class="meta" style="margin-top:6px">' +
          d.whyFlagged.reasons.map((r) => '<div style="margin:4px 0"><b>' + esc(r.label) + ':</b> ' + esc(r.detail) + '</div>').join('') +
          '</div></div>');
      }
      if (d.customerAudit) {
        const ca = d.customerAudit;
        const caReasons = String(ca.reasons || '').split(' | ').filter(Boolean).map((x) => '<div style="margin:3px 0">• ' + esc(x) + '</div>').join('');
        parts.push('<div class="card" style="border-left:3px solid ' + (ca.tier === 'high' ? 'var(--neg)' : ca.tier === 'medium' ? 'var(--warn)' : 'var(--accent)') + '">' +
          '<div class="row-between"><b>🧾 Customer Audit Triage</b><span class="pill">' + esc((ca.tier || 'none').toUpperCase()) + ' · ' + esc(ca.auditScore) + '/100</span></div>' +
          '<div class="meta" style="margin-top:6px">Rules: <code>' + esc(ca.rules || 'none') + '</code></div>' +
          (caReasons ? '<div class="meta" style="margin-top:4px">' + caReasons + '</div>' : '') +
          ((Number(ca.f402AlertWagers || 0) + Number(ca.f402BlockedWagers || 0)) > 0 ? '<div class="meta" style="margin-top:4px">F402 ALERT writer: <b>' + esc(ca.f402AlertWagers) + '</b> tix · BLOCKED writer: <b>' + esc(ca.f402BlockedWagers) + '</b> tix</div>' : '') +
          '</div>');
      }
      if (d.traderAction) {
        const ac = d.traderAction;
        parts.push('<div class="card" style="border-left:3px solid var(--warn)"><b>⚡ Recommended Action (#' + esc(ac.priorityRank) + ' · ' + esc((ac.urgency || '').toUpperCase()) + ')</b><div class="meta">' +
          '<code>' + esc(ac.vulnerability) + '</code> · Target: <b>' + esc(ac.recommendedCollar) + '</b> · <b>' + esc(ac.recommendedDelaySec) + '</b><br>' +
          esc(ac.recommendedActionSpec) + '</div></div>');
      }
      if ((d.crossDomainProfile && d.crossDomainProfile.found) || d.canonicalProfile) {
        const xp = d.crossDomainProfile && d.crossDomainProfile.found ? d.crossDomainProfile : null;
        const cp = d.canonicalProfile || {};
        const prof = (xp && xp.profile) || null;
        const stem = (xp && xp.canonicalKey) || cp.canonicalKey || d.playerId;
        const ids = xp && xp.identityIds && xp.identityIds.length
          ? xp.identityIds
          : String(cp.playerIds || d.playerId).split(';').filter(Boolean);
        const idChips = ids.map((sid) =>
          '<span class="chain-node" style="font-size:11px;padding:1px 7px;margin-right:4px" onclick="openPlayer(\\'' + esc(sid) + '\\')">' + esc(sid) + '</span>'
        ).join('');
        const lat = xp && xp.latency ? xp.latency.gsLive : null;
        const p50 = lat ? lat.medianAcceptSec : (cp.gsLatencyMedianSec !== '' ? cp.gsLatencyMedianSec : null);
        const p90 = lat ? lat.p90AcceptSec : (cp.gsLatencyP90Sec !== '' ? cp.gsLatencyP90Sec : null);
        const ov20 = lat ? lat.overrun20sCount : Number(cp.gsLatencyOverrun20s || 0);
        const byp = lat ? lat.delayBypassCount : Number(cp.gsLatencyBypass || 0);
        const slip = xp && xp.price && xp.price.gsLive ? xp.price.gsLive.slippageAvgBps : (cp.gsSlippageAvgBps !== '' ? cp.gsSlippageAvgBps : null);
        const evBps = xp && xp.price && xp.price.gsBuilder ? xp.price.gsBuilder.evEdgeBps : (cp.ppmEvEdgeBps !== '' ? cp.ppmEvEdgeBps : null);
        const custClv = xp && xp.measuredClv ? xp.measuredClv.customerPatternsClvBps : (cp.customerPatternsClvBps !== '' ? cp.customerPatternsClvBps : null);
        const harvClv = xp && xp.measuredClv ? xp.measuredClv.harvestClvBps : (cp.harvestClvBps !== '' ? cp.harvestClvBps : null);
        const fmtBps = (v) => (v === null || v === undefined || v === '' ? '—' : ((Number(v) > 0 ? '+' : '') + Number(v).toFixed(1) + ' bps'));
        const topSpSlices = xp && xp.breakdowns && xp.breakdowns.sport_period ? xp.breakdowns.sport_period.slice(0, 4) : [];
        const topMpSlices = xp && xp.breakdowns && xp.breakdowns.market_period ? xp.breakdowns.market_period.slice(0, 3) : [];
        const slicePills = [...topSpSlices, ...topMpSlices].map((s) =>
          '<span class="pill">' + esc(s.label) + ': ' + s.legs + 'L · ' + (s.settledLegs > 0 ? moneyS(s.playerNetUsd) : ('OPEN ' + money(s.openRiskUsd))) + '</span>'
        ).join(' ');
        parts.push('<div class="card" style="border-left:3px solid var(--pos)">' +
          '<div class="row-between"><b>📐 Canonical Sibling &amp; Period/Market Profile</b><span class="pill pill-pos">Stem ' + esc(stem) + ' · ' + ids.length + ' handle' + (ids.length === 1 ? '' : 's') + '</span></div>' +
          '<div style="margin-top:6px">' + idChips + '</div>' +
          '<div class="meta" style="margin-top:6px">' +
          'Unified Legs: <b>' + esc(prof ? prof.legs : (cp.legs || 0)) + '</b> (🟢' + esc(prof ? prof.gsLegs : (cp.gsLegs || 0)) + ' · 🟣' + esc(prof ? prof.ppmLegs : (cp.ppmLegs || 0)) + ' · 🔵' + esc(prof ? prof.f402Legs : (cp.f402Legs || 0)) + ' open) · ' +
          'Settled Net: <b class="' + pCls(prof ? prof.playerNetUsd : cp.playerNetUsd) + '">' + moneyS(prof ? prof.playerNetUsd : cp.playerNetUsd) + '</b> · Open Risk: <b>' + money(prof ? prof.openRiskUsd : cp.openRiskUsd) + '</b><br>' +
          'Value (strictly separated): gsLive Slippage <b>' + fmtBps(slip) + '</b> · PPM Model EV <b>' + fmtBps(evBps) + '</b> · R2 Cust CLV <b>' + fmtBps(custClv !== null && custClv !== undefined ? custClv : harvClv) + '</b><br>' +
          'gsLive Accept Latency: p50 <b>' + (p50 !== null && p50 !== undefined ? Number(p50).toFixed(1) + 's' : '—') + '</b> · p90 <b>' + (p90 !== null && p90 !== undefined ? Number(p90).toFixed(1) + 's' : '—') + '</b> · &gt;20s stalls <b>' + ov20 + '</b> · &lt;delay bypass <b>' + byp + '</b><br>' +
          'Primary Focus: <b>' + esc((prof ? prof.topSport : cp.topSport) || '—') + '</b> · Period <code>' + esc((prof ? prof.topPeriod : cp.topPeriod) || '—') + '</code> · Market <code>' + esc((prof ? prof.topMarket : cp.topMarket) || '—') + '</code>' +
          '</div>' +
          (slicePills ? '<div style="margin-top:6px">' + slicePills + '</div>' : '') +
          '</div>');
      }

      if (d.ppmLegs && d.ppmLegs.length >= 2) {
        parts.push('<div class="card"><div class="row-between"><b>PPM Cumulative P&amp;L vs. Bookmaker EV</b><span class="muted" style="font-size:11px">Green/Red = Realized · Amber = Book EV</span></div>' + renderPnlSvg(d.ppmLegs) + '</div>');
      }
      if (ppm) {
        parts.push('<div class="card"><b>PPM Profile ' + sevBadge(ppm.severity) + '</b><div class="meta">' +
          'Ex-top: <b class="' + pCls(ppm.profitExTopLeg) + '">' + moneyS(ppm.profitExTopLeg) + '</b> · Win Z <b>' + Number(ppm.winZ).toFixed(2) + '</b> · Profit Z <b>' + Number(ppm.profitZ).toFixed(2) + '</b> · EV-Alpha Z <b>' + Number(ppm.evAlphaZ).toFixed(2) + '</b><br>' +
          'Book EV: <b>' + moneyS(ppm.evSum) + '</b> · +EV Legs: <b>' + esc(ppm.positiveEvLegs) + '</b> (' + pct(ppm.positiveEvShare) + ') · Streak: <b>' + esc(ppm.longestWinStreak) + 'W</b><br>' +
          'Top: Ev <code>' + esc(ppm.topEventId) + '</code> · ' + esc(ppm.topSport) + '/' + esc(ppm.topLeague) + ' · <code>' + esc(ppm.topMarketId) + '</code> <span class="pill">' + esc(ppm.topMarketKind) + '</span> ' + esc(ppm.topMarket) +
          '</div><div style="margin-top:6px">' + (ppm.qualificationChannels || '').split(';').filter(Boolean).map((c) => '<span class="pill pill-warn">' + esc(c) + '</span>').join('') + '</div></div>');
      }
      if (gs) {
        const microHtml = d.microstructure
          ? 'Sharp: <b>' + esc(d.microstructure.sharpExecutionScore) + '/100</b> · Collar: <b>' + money(d.microstructure.avgOfferedLimit) + '</b> (<code>' + esc(d.microstructure.collarStatus) + '</code>) · MaxLim: <b>' + pct(d.microstructure.maxLimitShare) + '</b> (' + esc(d.microstructure.maxLimitTickets) + '/' + esc(d.microstructure.tickets) + ')<br>'
          : '';
        const betlogHtml = d.betlog
          ? 'Profile: <code>' + esc(d.betlog.primaryProfile || '—') + '</code> · Hold: <b>' + esc(d.betlog.minDelaySec) + '–' + esc(d.betlog.maxDelaySec) + 's</b> (med accept ' + Number(d.betlog.medianAcceptLatencySec || 0).toFixed(1) + 's)<br>'
          : '';
        const statHtml = d.statistics
          ? 'Exact tail p=<code>' + (Number(d.statistics.exactWinP) < 0.001 ? Number(d.statistics.exactWinP).toExponential(2) : Number(d.statistics.exactWinP).toFixed(4)) + '</code>' + (Number(d.statistics.bootstrapIterations || 0) > 0 ? ' · 95% ROI CI [' + pct(d.statistics.roiCiLow) + ', ' + pct(d.statistics.roiCiHigh) + ']' : '') + '<br>'
          : '';
        const flagsHtml = (gs.flags || '').split(';').filter((f) => f && f !== 'statistical_screen').map((f) => '<span class="pill pill-warn">' + esc(f) + '</span>').join('');
        parts.push('<div class="card"><b>gsLive Profile ' + sevBadge(gs.severity) + '</b><div class="meta">' +
          'Tickets: <b>' + esc(gs.tickets) + '</b> (' + esc(gs.wins) + 'W-' + esc(gs.losses) + 'L, exp ' + Number(gs.expectedWins || 0).toFixed(1) + 'W) · ROI <b>' + pct(gs.roi) + '</b> · Win Z <b>' + Number(gs.winZ).toFixed(2) + '</b> (q ' + Number(gs.winQ || 1).toFixed(3) + ') · Profit Z <b>' + Number(gs.profitZ).toFixed(2) + '</b> (q ' + Number(gs.profitQ || 1).toFixed(3) + ') · CUSUM <b>' + Number(gs.cusumWinRatio).toFixed(2) + '</b><br>' +
          statHtml +
          (d.forensic ? 'Ex-top win: <b>' + moneyS(d.forensic.profitExcludingTopWin) + '</b> (top ' + pct(d.forensic.topWinShare) + ') · Live ' + pct(d.forensic.liveShare) + ' · Max streak ' + esc(d.forensic.longestWinStreak) + 'W · IPs ' + esc(d.forensic.ipCount) + '<br>' : '') +
          microHtml + betlogHtml +
          'Top: ' + esc(gs.topSport) + '/' + esc(gs.topLeague) + ' · <code>' + esc(gs.topMarketId) + '</code> ' + esc(gs.topMarket) +
          '</div>' + (flagsHtml ? '<div style="margin-top:6px">' + flagsHtml + '</div>' : '') + '</div>');
      }
      if (f402) {
        const fFlags = (f402.flagRules || '').split(';').filter(Boolean).map((r) => '<span class="pill pill-warn">' + esc(r) + '</span>').join(' ');
        parts.push('<div class="card"><b>🔵 Fantasy402 Live Ticker</b><div class="meta">' +
          'Open Risk: <b>' + money(f402.openRisk) + '</b> · To Win: <b>' + money(f402.toWin) + '</b> · ' + esc(f402.wagers) + ' open tickets (' + esc(f402.legsCount) + ' legs)<br>' +
          'Writers: 🟢 gsLive ' + esc(f402.gsliveWriterWagers) + ' · 🟣 gsBuilder ' + esc(f402.gsbuilderWriterWagers) + ' · 🌐 internet ' + esc(f402.internetWriterWagers) + ' · Cross-writer: <b>' + esc(f402.crossWriterWagers) + '</b>' +
          '</div>' + (fFlags ? '<div style="margin-top:6px">' + fFlags + '</div>' : '') + '</div>');
        const fW = d.fantasy402Wagers || [];
        if (fW.length) {
          parts.push('<div class="tbl-wrap"><table><thead><tr><th>Open Risk</th><th>To Win</th><th>Writer</th><th>Pick / Ticket</th></tr></thead><tbody>' +
            fW.slice(0, 8).map((w) =>
              '<tr><td class="num"><b>' + money(w.risk) + '</b></td><td class="num">' + money(w.toWin) + '</td><td><span class="pill">' + esc(w.writer) + '</span></td><td>' + esc(String(w.summary || '').slice(0, 60)) + '</td></tr>'
            ).join('') + '</tbody></table></div>');
        }
      }
      if (d.gsEdges && d.gsEdges.length > 0) {
        parts.push('<div class="sec-h"><span>🕸 gsLive Ring Edges (' + d.gsEdges.length + ')' + (d.ringCluster ? ' · ' + esc(d.ringCluster.clusterId) : '') + '</span></div>');
        if (d.ringCluster) {
          parts.push('<div class="card"><b>' + esc(d.ringCluster.clusterId) + ': ' + esc(d.ringCluster.label) + '</b><div class="meta">Members: <code>' + esc((d.ringCluster.members || '').replaceAll(';', ', ')) + '</code> · Combined P&amp;L <b class="' + pCls(d.ringCluster.combinedProfit) + '">' + moneyS(d.ringCluster.combinedProfit) + '</b>' + (d.ringCluster.dedicatedIps ? ' · DED IP <code>' + esc(d.ringCluster.dedicatedIps) + '</code>' : '') + '</div></div>');
        }
        for (const e of d.gsEdges) {
          const isA = (e.playerA || '').toUpperCase() === d.playerId.toUpperCase();
          const other = isA ? e.playerB : e.playerA;
          const otherSev = isA ? e.severityB : e.severityA;
          const otherAgent = isA ? e.agentB : e.agentA;
          const otherProfit = isA ? e.profitB : e.profitA;
          parts.push('<div class="card clickable" onclick="openPlayer(\\'' + esc(other) + '\\')">' +
            '<div class="row-between"><div><b>' + esc(other) + '</b> ' + sevBadge(otherSev) + ' <span class="muted">' + esc(otherAgent) + '</span></div><span class="pill">conf ' + esc(e.confidenceScore) + '%</span></div>' +
            '<div class="meta">Signal: <code>' + esc(e.primarySignal) + '</code> · Peer P&amp;L <b class="' + pCls(otherProfit) + '">' + moneyS(otherProfit) + '</b>' + (e.sharedGroups ? ' · Group <code>' + esc(e.sharedGroups) + '</code>' : '') + (e.dedicatedIps ? ' · DED IP <code>' + esc(e.dedicatedIps) + '</code>' : '') + '</div></div>');
        }
      }
      if (d.gsEvidence && d.gsEvidence.length > 0) {
        const topGs = [...d.gsEvidence].sort((a, b) => Math.abs(Number(b.groupResult || 0)) - Math.abs(Number(a.groupResult || 0))).slice(0, 12);
        parts.push('<div class="sec-h"><span>🎟 Top gsLive Live Tickets (' + d.gsEvidence.length + ' stored)</span></div>' +
          '<div class="tbl-wrap"><table><thead><tr><th>P&amp;L</th><th>Stake @ Odds</th><th>Sport / Market</th><th>Hold</th></tr></thead><tbody>' +
          topGs.map((t) =>
            '<tr><td class="num ' + pCls(t.groupResult) + '"><b>' + moneyS(t.groupResult) + '</b></td>' +
            '<td class="num">' + money(t.bet) + ' @ ' + Number(t.finalOdds || 0).toFixed(2) + (Number(t.isMaxLimit) === 1 ? ' <span class="pill pill-warn">MAX</span>' : '') + '</td>' +
            '<td>' + esc(t.ticketSport || t.topSport) + (t.ticketLeague ? '/' + esc(t.ticketLeague) : '') + ' [' + esc(t.ticketMarketId || '') + '] ' + esc(t.ticketMarket || t.topMarket) + '</td>' +
            '<td class="num">' + (t.acceptLatencySec ? Number(t.acceptLatencySec).toFixed(1) + 's/' + esc(t.configuredDelay || '5') + 's' : '—') + '</td></tr>'
          ).join('') + '</tbody></table></div>');
      }
      if (d.coBetLinks.length > 0) {
        parts.push('<div class="sec-h"><span>🤝 Oriented Co-Bet &amp; IP Links (Δt = peer − ' + esc(d.playerId) + ')</span></div>');
        for (const r of d.coBetLinks) {
          const roleLbl = r.timingRole === 'peer_before_leader' ? '<span class="badge b-med">peer BEFORE</span>' : r.timingRole === 'peer_after_follower' ? '<span class="badge b-low">peer AFTER</span>' : r.timingRole === 'simultaneous' ? '<span class="badge b-high">simultaneous</span>' : sevBadge(r.timingRole);
          const ipPill = r.dedicatedSharedIps ? '<span class="pill pill-warn">DED ' + esc(r.dedicatedSharedIps) + '</span>' : r.relaySharedIps ? '<span class="pill">RELAY IP</span>' : '';
          parts.push('<div class="card clickable" onclick="openPlayer(\\'' + esc(r.peerPlayerId) + '\\')">' +
            '<div class="row-between"><div><b>' + esc(r.peerPlayerId) + '</b> ' + roleLbl + ' ' + ipPill + '</div><span class="pill">conf ' + esc(r.confidenceScore) + '%</span></div>' +
            '<div class="meta">' + esc(r.matchingPlays) + ' plays (' + esc(r.syncWithin60s) + ' ≤60s · ' + esc(r.samePriceCount) + ' same-px) · ' + esc(r.peerBeforeCount) + ' before / ' + esc(r.peerAfterCount) + ' after · med <b>' + fmtDelta(r.medianDeltaSec) + '</b> · Shared P&amp;L <b class="' + pCls(r.sharedCombinedProfit) + '">' + moneyS(r.sharedCombinedProfit) + '</b></div></div>');
        }
      }
      if (d.coBetPlays.length > 0) {
        parts.push('<div class="sec-h"><span>📋 Matching Plays (' + d.coBetPlays.length + ')</span></div>' +
          '<div class="tbl-wrap"><table><thead><tr><th>Δt</th><th>1st</th><th>2nd</th><th>Event / Market</th><th>Odds</th><th>Impact</th></tr></thead><tbody>' +
          d.coBetPlays.slice(0, 20).map((p) =>
            '<tr><td class="num"><b>' + fmtDelta(p.deltaSec) + '</b></td><td>' + esc(p.leaderId) + '</td><td>' + esc(p.followerId) + '</td><td><code>' + esc(p.eventId) + '</code> [' + esc(p.marketId) + '] ' + esc((p.eventDetails||'').slice(0,36)) + '</td><td class="num">' + esc(p.leaderOdds) + '→' + esc(p.followerOdds) + '</td><td><span class="pill">' + esc(p.priceImpact) + '</span></td></tr>'
          ).join('') + '</tbody></table></div>');
      }
      document.getElementById('drawer-body').innerHTML = parts.join('');
      rewriteReportLinks(document.getElementById('drawer-body'));
    } catch (e) {
      document.getElementById('drawer-body').innerHTML = '<div class="neg" style="padding:14px">Failed to load profile: ' + esc(e.message) + '</div>';
    }
  };

  document.getElementById('drawer-close').onclick = () => document.getElementById('drawer-bg').classList.remove('open');
  document.getElementById('drawer-bg').onclick = (e) => { if (e.target.id === 'drawer-bg') document.getElementById('drawer-bg').classList.remove('open'); };
  document.getElementById('drawer-watch').onclick = async () => {
    if (!state.activePlayer) return;
    haptic();
    const watched = state.watchlist.includes(state.activePlayer);
    const res = watched
      ? await api('/api/watchlist/' + encodeURIComponent(state.activePlayer), { method: 'DELETE' })
      : await api('/api/watchlist', { method: 'POST', headers: {'content-type':'application/json'}, body: JSON.stringify({ id: state.activePlayer }) });
    state.watchlist = res.watchlist || [];
    document.getElementById('drawer-watch').textContent = state.watchlist.includes(state.activePlayer) ? '★ Watching' : '⭐ Watch';
    toast(watched ? 'Removed ' + state.activePlayer + ' from watchlist' : 'Added ' + state.activePlayer + ' to watchlist');
    if (state.profSource === 'watchlist') loadProfiles();
  };

  document.getElementById('btn-rerun').onclick = async () => {
    haptic();
    const btn = document.getElementById('btn-rerun');
    btn.disabled = true; btn.textContent = '⏳ Running…';
    toast('Re-running gsLive + PPM audit pipeline…');
    try {
      await api('/api/runaudit', { method: 'POST' });
      toast('✅ Audit complete & reloaded');
      await refreshAll();
    } catch (e) {
      toast('❌ Audit failed: ' + e.message);
    } finally {
      btn.disabled = false; btn.textContent = '🔄 Re-Run';
    }
  };

  document.getElementById('btn-refresh').onclick = async () => {
    haptic();
    const btn = document.getElementById('btn-refresh');
    btn.disabled = true; btn.textContent = '⏳ Loading…';
    try { await refreshAll(); toast('✅ Snapshot refreshed'); }
    catch (e) { toast('❌ Refresh failed: ' + e.message); }
    finally { btn.disabled = false; btn.textContent = '↻ Refresh'; }
  };

  window.openDomainView = (dom, tab) => {
    setDomain(dom);
    if (tab) switchTab(tab);
  };

  function renderDomainCatalog(summary) {
    const el = document.getElementById('ov-domains');
    if (!el) return;
    const catalog = state.domainCatalog;
    if (!catalog || !catalog.domains) {
      el.innerHTML = '<div class="card muted">Loading domain catalog.</div>';
      return;
    }
    function safeHex(v) { return typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v) ? v : ''; }
    const chipHost = document.getElementById('domain-switch');
    if (chipHost) {
      chipHost.innerHTML =
        '<button class="chip' + (state.domain === 'all' ? ' active' : '') + '" data-dom="all">🌐 All Domains</button>' +
        catalog.domains.map((d) =>
          '<button class="chip' + (state.domain === d.id ? ' active' : '') + '" data-dom="' + esc(d.id) + '" title="' + esc((d.branding && d.branding.tagline) || '') + '" style="' + (safeHex(d.branding && d.branding.accent) ? 'border-color:' + safeHex(d.branding && d.branding.accent) : '') + '">' +
          esc((d.emoji || '') + ' ' + (d.chipLabel || d.label)) + '</button>'
        ).join('');
    }
    const dom = state.domain;
    const cards = catalog.domains
      .filter((d) => dom === 'all' || d.id === dom)
      .map((d) => {
        const stats = (summary && summary.domains && summary.domains[d.id]) || d.stats || {};
        const emoji = d.emoji || '🔹';
        const dossierHref = d.dossierIndexPath || (d.id === 'gslive' ? '/reports/dossiers/index.html' : '/reports/gsbuilder-dossiers/index.html');
        const metricSpecs = d.metrics && d.metrics.length
          ? d.metrics
          : (d.id === 'gslive'
              ? [
                  { key: 'tickets', label: 'tickets', format: 'count' },
                  { key: 'scoredPlayers', label: 'scored players', format: 'count' },
                  { key: 'playerAlerts', label: 'alerts', format: 'count' },
                  { key: 'deterministicIssues', label: 'issues', format: 'count' },
                  { key: 'settlementCoverageRate', label: 'settlement', format: 'percent' },
                  { key: 'pricingExceptions', label: 'pricing exceptions', format: 'count' },
                ]
              : [
                  { key: 'legs', label: 'legs', format: 'count' },
                  { key: 'tickets', label: 'tickets', format: 'count' },
                  { key: 'players', label: 'players', format: 'count' },
                  { key: 'sharpCandidates', label: 'sharp candidates', format: 'count' },
                  { key: 'positiveEvLegs', label: '+EV legs', format: 'count' },
                  { key: 'issues', label: 'issues', format: 'count' },
                  { key: 'coBetLinks', label: 'co-bet links', format: 'count' },
                  { key: 'dedicatedIpLinks', label: 'dedicated IP', format: 'count' },
                ]);
        const pills = metricSpecs.map((m) =>
          (m.format === 'percent'
            ? pct(Number(stats[m.key] || 0))
            : Number(stats[m.key] || 0).toLocaleString()) + ' ' + m.label
        );
        const views = (d.views || []).map((v) =>
          '<div class="view-row"><div><b>' + esc(v.label) + '</b> <span class="view-cmd">' + esc(v.command) + '</span>' +
          '<div class="view-desc">' + esc(v.description) + '</div></div>' +
          (v.tab
            ? '<button class="btn" onclick="openDomainView(\\'' + esc(d.id) + '\\',\\'' + esc(v.tab) + '\\')">Open →</button>'
            : '') +
          '</div>'
        ).join('');
        const br = d.branding || {};
        const acc = safeHex(br.accent);
        const surf = safeHex(br.surface);
        const bBg = safeHex(br.badgeBg);
        const bTxt = safeHex(br.badgeText);
        const cardStyle = acc ? 'border-top:2px solid ' + acc + (surf ? ';background:linear-gradient(180deg,' + surf + '55,transparent 150px)' : '') : '';
        const tagHtml = (bBg && bTxt && br.shortTag) ? ' <span style="background:' + bBg + ';color:' + bTxt + ';padding:2px 8px;border-radius:999px;font-size:10px;font-weight:700">' + esc(br.shortTag) + '</span>' : '';
        return '<div class="card"' + (cardStyle ? ' style="' + cardStyle + '"' : '') + '>' +
          '<div class="domain-head"><div style="display:flex;align-items:center;gap:10px"><img src="/brand/domains/' + esc(d.id) + '.png?size=96" width="42" height="42" style="border-radius:10px;flex-shrink:0" alt="" loading="lazy" /><div><b>' + esc(emoji + ' ' + d.label) + '</b>' + tagHtml + ' <span class="muted" style="font-size:11px">' + esc(d.id) + '</span>' + (br.tagline ? '<div class="muted" style="font-size:11px;margin-top:2px">' + esc(br.tagline) + '</div>' : '') + '</div></div>' +
          '<a class="btn" href="' + esc(d.managerToolsUrl) + '" target="_blank" rel="noopener">' + esc(d.managerToolsHost) + ' ↗</a></div>' +
          '<div class="domain-desc">' + esc(d.description) + '</div>' +
          '<div class="chips" style="margin:0 0 8px">' + pills.map((p) => '<span class="pill">' + esc(p) + '</span>').join('') + '</div>' +
          views +
          '<div style="margin-top:8px"><a class="btn" href="' + esc(dossierHref) + '" target="_blank">📁 Dossiers ↗</a> ' +
          '<button class="btn btn-accent" onclick="openDomainView(\\'' + esc(d.id) + '\\',\\'overview\\')">📱 Open in App →</button></div>' +
          '</div>';
      }).join('');
    el.innerHTML = cards || '<div class="card muted">No domains available.</div>';
    rewriteReportLinks(el);
    const upd = document.getElementById('ov-updated');
    if (upd) {
      const ts = (catalog && (catalog.updatedAt || catalog.loadedAt)) || (summary && (summary.updatedAt || summary.loadedAt));
      upd.textContent = ts ? 'Snapshot ' + new Date(ts).toLocaleString() : '';
    }
  }

  function renderOverview(d) {
    renderFreshness(d);
    renderDomainCatalog(d);
    const dom = state.domain;
    const fSum = (d.fantasy402 && d.fantasy402.summary) || (d.domains && d.domains.fantasy402) || {};
    const cd = d.crossDomain;
    const gsKpi = '<div class="kpi accent"><div class="kpi-lbl">🟢 gsLive Live Alerts / Dossiers</div><div class="kpi-val">' + d.gsAlerts + ' / ' + d.gsDossiers + '</div><div class="kpi-sub">' + d.gsTickets.toLocaleString() + ' tix · ' + d.gsIssues + ' issues</div></div>';
    const bldKpi = '<div class="kpi watch-top"><div class="kpi-lbl">🟣 gsBuilder Sharp Dossiers</div><div class="kpi-val">' + d.ppmDossiers + '</div><div class="kpi-sub">' + d.ppmLegs.toLocaleString() + ' legs · ' + d.ppmPosEvLegs.toLocaleString() + ' +EV</div></div>';
    const f402Kpi = '<div class="kpi pos-top"><div class="kpi-lbl">🔵 Fantasy402 Open Risk</div><div class="kpi-val">' + money(fSum.openRisk || 0) + '</div><div class="kpi-sub">' + Number(fSum.countedWagers || 0).toLocaleString() + ' wagers · ' + (fSum.flagsCount || 0) + ' flags</div></div>';
    const chainKpi = '<div class="kpi warn-top"><div class="kpi-lbl">Firing Chains / Co-Bet</div><div class="kpi-val">' + d.chainsCount + ' / ' + d.coBetLinks + '</div><div class="kpi-sub">' + d.dedicatedIpLinks + ' dedicated IP · ' + d.coBetPlays + ' plays</div></div>';
    const settleKpi = '<div class="kpi pos-top"><div class="kpi-lbl">Settlement / Watchlist</div><div class="kpi-val">' + pct(d.settlementCoverage) + '</div><div class="kpi-sub">' + d.settlementMismatches + ' mismatches · ⭐ ' + state.watchlist.length + ' watched</div></div>';
    const f402OverlapKpi = '<div class="kpi accent"><div class="kpi-lbl">3-Way Overlap / Cross-Flagged</div><div class="kpi-val">' + (fSum.overlapPlayers || 0) + ' / ' + (fSum.crossDomainFlaggedPlayers || 0) + '</div><div class="kpi-sub">f402∩gsLive ' + (fSum.overlapGsLive || 0) + ' · f402∩gsBuilder ' + (fSum.overlapGsBuilder || 0) + '</div></div>';
    document.getElementById('ov-kpis').innerHTML =
      dom === 'gslive'
        ? gsKpi + settleKpi
        : dom === 'gsbuilder'
          ? bldKpi + chainKpi
          : dom === 'fantasy402'
            ? f402Kpi + f402OverlapKpi
            : gsKpi + bldKpi + f402Kpi + settleKpi;

    const cdEl = document.getElementById('ov-cross-domain');
    if (cdEl) {
      if (cd && (dom === 'all' || dom === 'fantasy402')) {
        const flagChips = (cd.flags && cd.flags.topCrossDomainFlagged || []).slice(0, 8).map((p) =>
          '<span class="chain-node" onclick="openPlayer(\\'' + esc(p.playerId) + '\\')" style="display:inline-block;margin:3px;padding:4px 8px;background:rgba(59,130,246,0.12);border-radius:6px"><b>' + esc(p.playerId) + '</b> <span class="muted">' + esc(p.flagRules) + '</span></span>'
        ).join('');
        cdEl.innerHTML = '<div class="card"><div class="row-between"><b>🔗 Domain Overlap &amp; Writer Bridges</b><span class="pill">As of ' + esc(cd.asOf ? new Date(cd.asOf).toLocaleTimeString() : 'n/a') + '</span></div>' +
          '<div class="meta" style="margin-top:6px">' +
          '• 🔵 F402 ∩ 🟢 gsLive: <b>' + cd.overlap.f402WithGsLive + '</b> · 🔵 F402 ∩ 🟣 gsBuilder: <b>' + cd.overlap.f402WithGsBuilder + '</b> · <b>3-way: ' + cd.overlap.threeWay + '</b><br>' +
          '• 🟢 gsLive ∩ 🟣 gsBuilder (all scored/known): <b>' + Number(cd.overlap.gsLiveWithGsBuilder).toLocaleString() + '</b> · Multi-domain active: <b>' + cd.overlap.multiDomainPlayers + '</b><br>' +
          '• Writer flow into F402: 🟢 gsLive <b>' + cd.writerFlow.gsliveWagers + '</b> tix (' + money(cd.writerFlow.gsliveRisk) + ') · 🟣 gsBuilder <b>' + cd.writerFlow.gsbuilderWagers + '</b> (' + money(cd.writerFlow.gsbuilderRisk) + ')<br>' +
          '• Bridge gates: <b>' + cd.bridge.gatesPass + '</b> pass / <b>' + cd.bridge.gatesFail + '</b> fail · R2 fresh: <b>' + cd.bridge.r2Fresh + '/' + cd.bridge.r2Total + '</b></div>' +
          (flagChips ? '<div class="sec-h" style="margin-top:10px;font-size:12px"><span>🚨 Cross-Domain Flagged Accounts (F402 ∩ gsLive/PPM flags)</span></div><div>' + flagChips + '</div>' : '') +
          '</div>';
      } else if (cd) {
        cdEl.innerHTML = '<div class="card muted">Cross-domain view: switch to <b>🌐 All</b> or <b>🔵 Fantasy402</b> to see cross-domain overlaps &amp; flagged accounts.</div>';
      } else {
        cdEl.innerHTML = '';
      }
    }

    const f402FlagList = ((d.fantasy402 && d.fantasy402.topFlags) || []).slice(0, 8).map((f) =>
      '<div style="padding:8px 0;border-bottom:1px solid var(--border)"><b>' + esc(f.rule) + '</b> ' + sevBadge(f.severity) + '<div class="meta">' + esc(String(f.players || '').replaceAll(';', ', ')) + ' · ' + esc(f.message) + '</div></div>'
    ).join('');
    const f402PeopleList = ((d.fantasy402 && d.fantasy402.topPlayers) || []).slice(0, 8).map((p) =>
      '<div class="row-between" style="padding:7px 0;border-bottom:1px solid var(--border);cursor:pointer" onclick="openPlayer(\\'' + esc(p.playerId) + '\\')">' +
      '<div><b>' + esc(p.playerId) + '</b> ' + sevBadge(p.crossDomainSeverity) + ' <span class="muted">' + esc(p.agent) + '</span></div>' +
      '<div style="text-align:right"><b>' + money(p.openRisk) + '</b> <span class="muted">(' + p.wagers + 't · ' + p.flagsCount + ' flg)</span></div></div>'
    ).join('');

    document.getElementById('ov-chains').innerHTML =
      dom === 'fantasy402'
        ? '<div class="card"><b>🔵 Top Fantasy402 Cross-Domain Accounts</b>' + (f402PeopleList || '<div class="meta">No live fantasy402 snapshot loaded yet.</div>') + '</div>'
        : dom === 'gslive'
      ? '<div class="card muted">Viewing <b>gsLive</b> domain. Switch to <b>🟣 gsBuilder</b> or <b>🌐 All</b> for gsBuilder firing-order chains.</div>'
      : (d.topChains || []).map((c) => {
          const flow = (c.membersOrdered || '').split(';').filter(Boolean).map((id, i) =>
            (i ? ' <span class="muted">→</span> ' : '<span class="pill pill-warn">1st</span> ') +
            '<span class="chain-node" onclick="openPlayer(\\'' + esc(id) + '\\')">' + esc(id) + '</span>'
          ).join('');
          return '<div class="card"><div class="row-between"><div><span class="pill pill-warn">' + esc(c.chainId) + '</span> <b>' + esc(c.label) + '</b></div>' +
            (c.dedicatedIps ? '<span class="pill pill-neg">DED ' + esc(c.dedicatedIps) + '</span>' : '<span class="pill">' + esc(c.totalEdgeMatches) + ' matches</span>') +
            '</div><div class="chain-flow">' + flow + '</div><div class="meta">' + esc(c.totalEdgeMatches) + ' matches · ' + esc(c.tightSync60s) + ' ≤60s · ' + pct(c.samePriceShare) + ' same price · P&amp;L <b class="' + pCls(c.combinedProfit) + '">' + moneyS(c.combinedProfit) + '</b></div></div>';
        }).join('');

    const mkList = (title, arr, isPpm) => '<div class="card"><b>' + title + '</b>' + arr.map((p) =>
      '<div class="row-between" style="padding:7px 0;border-bottom:1px solid var(--border);cursor:pointer" onclick="openPlayer(\\'' + esc(p.playerId) + '\\')">' +
      '<div><b>' + esc(p.playerId) + '</b> ' + sevBadge(p.severity) + ' <span class="muted">' + esc(p.agent) + '</span></div>' +
      '<div style="text-align:right"><span class="' + pCls(p.profit) + '">' + moneyS(p.profit) + '</span> <span class="muted">(' + (isPpm ? p.legs + 'L' : p.tickets + 't') + ')</span></div></div>'
    ).join('') + '</div>';
    const gsList = mkList('🟢 Top gsLive Live Alerts', d.topGsAlerts || [], false);
    const bldList = mkList('🟣 Top gsBuilder Sharps', d.topPpmSharps || [], true);
    document.getElementById('ov-leaders-title').textContent =
      dom === 'gslive'
        ? '🟢 Top gsLive Live Alerts'
        : dom === 'gsbuilder'
          ? '🟣 Top gsBuilder Sharps'
          : dom === 'fantasy402'
            ? '🔵 Top Fantasy402 Rule Flags'
            : '🟢 Top gsLive Live Alerts & 🟣 Top gsBuilder Sharps';
    document.getElementById('ov-leaders').innerHTML =
      dom === 'gslive' ? gsList : dom === 'gsbuilder' ? bldList : dom === 'fantasy402' ? '<div class="card">' + (f402FlagList || '<span class="muted">No fantasy402 flags loaded.</span>') + '</div>' : gsList + bldList;
  }

  async function loadMcp(liveProbe = false) {
    const host = document.getElementById('mcp-list');
    if (!host) return;
    if (liveProbe) host.innerHTML = '<div class="card muted">Probing live MCP servers…</div>';
    try {
      const d = await api(liveProbe ? '/api/mcp?probe=1' : '/api/mcp');
      const servers = d.servers || [];
      host.innerHTML = servers.map((s) => {
        const pr = s.probe;
        const effectiveStatus = pr ? pr.status : s.status;
        const cls = effectiveStatus === 'ready' ? 'b-high' : effectiveStatus === 'needs_token' ? 'b-watch' : 'b-med';
        const authPill = s.authMethod && s.authMethod !== 'none' ? '<span class="pill">' + esc(s.authMethod) + '</span> ' : '';
        const probeLine = pr
          ? '<div class="meta" style="margin-top:4px">' + (pr.ok ? '✅ Live: <b>' + esc(pr.toolCount || 0) + ' tools</b> · ' + esc(pr.latencyMs) + 'ms' : '⚠️ ' + esc((pr.error || pr.status || '').slice(0, 140))) + '</div>'
          : '';
        const detail = s.statusDetail && !pr ? '<div class="meta">' + esc(s.statusDetail) + '</div>' : '';
        const caps = (s.capabilities || []).slice(0, 6).map((c) => '<span class="pill">' + esc(c) + '</span>').join(' ');
        const toolsBtn = s.ready ? '<button class="btn" style="margin-top:6px" onclick="inspectMcpTools(\\'' + esc(s.id) + '\\')">🔧 Tools</button>' : '';
        return '<div class="card"><div class="row-between"><div><b>' + esc(s.label) + '</b> <span class="muted" style="font-size:11px">' + esc(s.id) + '</span></div>' +
          '<span class="badge ' + cls + '">' + esc(effectiveStatus) + '</span></div>' +
          '<div class="meta">' + esc(s.description || '') + '</div>' + detail + probeLine +
          '<div class="meta" style="margin-top:4px">' + authPill + '<code>' + esc(s.endpoint || '') + '</code></div>' +
          (caps ? '<div style="margin-top:6px">' + caps + '</div>' : '') + toolsBtn +
          '</div>';
      }).join('') || '<div class="card muted">No MCP servers configured.</div>';
      const upd = document.getElementById('mcp-updated');
      if (upd) upd.textContent = d.probed ? 'Live probe complete' : (d.updatedAt ? 'Snapshot ' + new Date(d.updatedAt).toLocaleString() : '');
    } catch (e) {
      host.innerHTML = '<div class="card muted">MCP status unavailable: ' + esc(e.message) + '</div>';
    }
  }

  window.inspectMcpTools = async function(serverId) {
    const box = document.getElementById('mcp-tools-box');
    if (!box) return;
    box.innerHTML = '<div class="card muted">Loading tools from ' + esc(serverId) + '…</div>';
    try {
      const d = await api('/api/mcp/tools?server=' + encodeURIComponent(serverId));
      const rows = (d.tools || []).map((t) =>
        '<div style="padding:4px 0;border-bottom:1px solid var(--border)"><code>' + esc(t.name) + '</code>' +
        (t.description ? '<div class="muted" style="font-size:11px">' + esc(t.description.slice(0, 180)) + '</div>' : '') + '</div>'
      ).join('');
      box.innerHTML = '<div class="card"><div class="row-between"><b>🔧 ' + esc(d.server) + ' (' + esc((d.tools || []).length) + ' tools)</b><button class="btn" onclick="document.getElementById(\\'mcp-tools-box\\').innerHTML=\\'\\'">✕</button></div>' + (rows || '<div class="muted">No tools returned.</div>') + '</div>';
    } catch (e) {
      box.innerHTML = '<div class="card muted">Tool list failed: ' + esc(e.message) + '</div>';
    }
  };

  function bindClick(id, fn) {
    const el = document.getElementById(id);
    if (el) el.addEventListener('click', fn);
  }
  bindClick('mcp-probe-btn', () => loadMcp(true));
  bindClick('mcp-audit-btn', async () => {
    const out = document.getElementById('mcp-cf-out');
    if (!out) return;
    out.innerHTML = '<div class="muted">Running live Cloudflare + R2 connection audit…</div>';
    try {
      const hdrs = { 'content-type': 'application/json' };
      if (miniApiKey) hdrs['x-api-key'] = miniApiKey;
      const r = await fetch('/api/mcp/audit', { method: 'POST', headers: hdrs });
      const d = await r.json();
      if (!r.ok) { out.innerHTML = '<div class="muted">' + esc(d.error || ('HTTP ' + r.status)) + '</div>'; return; }
      const s = (d.report && d.report.summary) || {};
      const findings = ((d.report && d.report.findings) || []).slice(0, 10).map((f) =>
        '<div>• <b>[' + esc((f.severity || '').toUpperCase()) + ']</b> <code>' + esc(f.domain) + '</code> — ' + esc(f.title) + '</div>'
      ).join('');
      out.innerHTML = '<div class="meta">Inventory: <code>' + esc(s.inventorySource) + '</code> · Probed <b>' + esc(s.hostsProbed) + '</b> · Critical <b>' + esc(s.criticalCount) + '</b> · High <b>' + esc(s.highCount) + '</b> · Med <b>' + esc(s.mediumCount) + '</b></div>' + (findings || '<div class="muted" style="margin-top:4px">No findings.</div>');
    } catch (e) {
      out.innerHTML = '<div class="muted">Audit failed: ' + esc(e.message) + '</div>';
    }
  });
  document.querySelectorAll('[data-sdop]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const op = btn.getAttribute('data-sdop') || 'freshness';
      const q = (document.getElementById('mcp-sd-q') && document.getElementById('mcp-sd-q').value || '').trim();
      const out = document.getElementById('mcp-sd-out');
      if (!out) return;
      out.innerHTML = '<div class="muted">Querying SportsDesk / BookDeskOps MCP (' + esc(op) + ')…</div>';
      try {
        const d = await api('/api/mcp/sportsdesk?op=' + encodeURIComponent(op) + (q ? '&q=' + encodeURIComponent(q) : ''));
        const txt = typeof d.data === 'string' ? d.data : JSON.stringify(d.data, null, 2);
        out.innerHTML = '<div class="meta">Tool: <code>' + esc(d.tool) + '</code></div><pre style="white-space:pre-wrap;font-size:11px;max-height:260px;overflow:auto;margin-top:6px">' + esc(txt.slice(0, 4000)) + '</pre>';
      } catch (e) {
        out.innerHTML = '<div class="muted">Query failed: ' + esc(e.message) + '</div>';
      }
    });
  });
  bindClick('mcp-cf-docs-btn', async () => {
    const q = (document.getElementById('mcp-cf-docs-q') && document.getElementById('mcp-cf-docs-q').value || '').trim();
    const out = document.getElementById('mcp-cf-out');
    if (!q || !out) { toast('Enter a Cloudflare Docs query'); return; }
    out.innerHTML = '<div class="muted">Searching Cloudflare Docs MCP…</div>';
    try {
      const hdrs = { 'content-type': 'application/json' };
      if (miniApiKey) hdrs['x-api-key'] = miniApiKey;
      const r = await fetch('/api/mcp/docs', { method: 'POST', headers: hdrs, body: JSON.stringify({ query: q }) });
      const d = await r.json();
      if (!r.ok) { out.innerHTML = '<div class="muted">' + esc(d.error || ('HTTP ' + r.status)) + '</div>'; return; }
      out.innerHTML = (d.chunks || []).slice(0, 4).map((c) =>
        '<div style="padding:6px 0;border-bottom:1px solid var(--border)"><b>' + esc(c.title || 'Cloudflare Docs') + '</b>' +
        '<div class="meta">' + esc((c.text || '').replace(/\\s+/g, ' ').slice(0, 220)) + '</div>' +
        (c.url ? '<a class="btn" href="' + esc(c.url) + '" target="_blank" rel="noopener" style="margin-top:4px">Open Docs ↗</a>' : '') + '</div>'
      ).join('') || '<div class="muted">No docs found.</div>';
    } catch (e) {
      out.innerHTML = '<div class="muted">Docs search failed: ' + esc(e.message) + '</div>';
    }
  });
  bindClick('mcp-portal-list-btn', async () => {
    const out = document.getElementById('mcp-cf-out');
    if (!out) return;
    out.innerHTML = '<div class="muted">Querying Cloudflare MCP Portal upstreams…</div>';
    try {
      const d = await api('/api/mcp/portal?op=list');
      const txt = typeof d.raw === 'string' ? d.raw : JSON.stringify(d, null, 2);
      out.innerHTML = '<pre style="white-space:pre-wrap;font-size:11px;max-height:240px;overflow:auto">' + esc(txt.slice(0, 3000)) + '</pre>';
    } catch (e) {
      out.innerHTML = '<div class="muted">Portal query failed: ' + esc(e.message) + '</div>';
    }
  });
  bindClick('mcp-portal-tools-btn', async () => {
    const out = document.getElementById('mcp-cf-out');
    if (!out) return;
    out.innerHTML = '<div class="muted">Discovering Cloudflare MCP Portal tools…</div>';
    try {
      const d = await api('/api/mcp/portal?op=tools');
      const txt = typeof d.data === 'string' ? d.data : JSON.stringify(d.data, null, 2);
      out.innerHTML = '<pre style="white-space:pre-wrap;font-size:11px;max-height:240px;overflow:auto">' + esc(txt.slice(0, 3000)) + '</pre>';
    } catch (e) {
      out.innerHTML = '<div class="muted">Portal tool search failed: ' + esc(e.message) + '</div>';
    }
  });

  document.getElementById('mcp-ask-btn').addEventListener('click', async () => {
    const repo = document.getElementById('mcp-repo').value.trim();
    const question = document.getElementById('mcp-q').value.trim();
    const box = document.getElementById('mcp-answer');
    if (!repo || !question) { toast('Enter owner/repo and a question'); return; }
    box.innerHTML = '<div class="muted">Asking DeepWiki…</div>';
    try {
      const hdrs = { 'content-type': 'application/json' };
      if (miniApiKey) hdrs['x-api-key'] = miniApiKey;
      const r = await fetch('/api/mcp/ask', { method: 'POST', headers: hdrs, body: JSON.stringify({ repo, question }) });
      const d = await r.json();
      if (!r.ok) { box.innerHTML = '<div class="muted">' + esc(d.error || ('HTTP ' + r.status)) + '</div>'; return; }
      box.innerHTML = '<div class="card"><b>' + esc(d.repo) + '</b><div style="white-space:pre-wrap;margin-top:6px">' + esc(d.answer) + '</div></div>';
    } catch (e) {
      box.innerHTML = '<div class="muted">DeepWiki failed: ' + esc(e.message) + '</div>';
    }
  });

  async function loadOverview() {
    const d = await api('/api/summary');
    state.summary = d;
    state.watchlist = d.watchlist || [];
    renderOverview(d);
  }

  async function loadDomainCatalog() {
    try {
      state.domainCatalog = await api('/api/domains');
      renderDomainCatalog(state.summary);
    } catch (e) {
      const el = document.getElementById('ov-domains');
      if (el) el.innerHTML = '<div class="card muted">Domain catalog unavailable: ' + esc(e.message) + '</div>';
    }
  }

  async function loadChains() {
    const d = await api('/api/chains');
    document.getElementById('chains-list').innerHTML = (d.ppmChains || []).map((c) => {
      const flow = (c.membersOrdered || '').split(';').filter(Boolean).map((id, i) =>
        (i ? ' <span class="muted">→</span> ' : '<span class="pill pill-warn">1st</span> ') +
        '<span class="chain-node" onclick="openPlayer(\\'' + esc(id) + '\\')">' + esc(id) + '</span>'
      ).join('');
      return '<div class="card"><div class="row-between"><div><span class="pill pill-warn">' + esc(c.chainId) + '</span> <b>' + esc(c.label) + '</b></div><span class="badge b-watch">' + esc(c.memberCount) + ' accts</span></div>' +
        '<div class="chain-flow">' + flow + '</div>' +
        (c.dedicatedIps ? '<div><span class="pill pill-neg">DED IP ' + esc(c.dedicatedIps) + '</span></div>' : '') +
        '<div class="meta">' + esc(c.totalEdgeMatches) + ' matches · ' + esc(c.tightSync60s) + ' ≤60s · ' + pct(c.samePriceShare) + ' same-px · Combined <b class="' + pCls(c.combinedProfit) + '">' + moneyS(c.combinedProfit) + '</b></div></div>';
    }).join('');
  }

  async function loadCoBet() {
    const q = document.getElementById('cobet-q').value || '';
    const d = await api('/api/cobet?filter=' + encodeURIComponent(state.cobetFilter) + '&q=' + encodeURIComponent(q));
    document.getElementById('cobet-list').innerHTML = (d.rows || []).slice(0, 40).map((r) => {
      const role = r.timingRole === 'peer_before_leader' ? '<span class="badge b-med">peer BEFORE</span>' : r.timingRole === 'peer_after_follower' ? '<span class="badge b-low">peer AFTER</span>' : r.timingRole === 'simultaneous' ? '<span class="badge b-high">simultaneous</span>' : sevBadge(r.timingRole);
      const ip = r.dedicatedSharedIps ? '<span class="pill pill-neg">DED ' + esc(r.dedicatedSharedIps) + '</span>' : r.relaySharedIps ? '<span class="pill">RELAY</span>' : '';
      return '<div class="card"><div class="row-between"><div><span class="chain-node" onclick="openPlayer(\\'' + esc(r.sharpPlayerId) + '\\')">' + esc(r.sharpPlayerId) + '</span> ↔ <span class="chain-node" onclick="openPlayer(\\'' + esc(r.peerPlayerId) + '\\')">' + esc(r.peerPlayerId) + '</span></div><span class="pill">conf ' + esc(r.confidenceScore) + '%</span></div>' +
        '<div style="margin-top:5px">' + role + ' <span class="pill">' + esc(r.mechanism) + '</span> ' + ip + '</div>' +
        '<div class="meta">' + esc(r.matchingPlays) + ' plays (' + esc(r.syncWithin60s) + ' ≤60s · ' + esc(r.samePriceCount) + ' same-px) · ' + esc(r.peerBeforeCount) + 'b/' + esc(r.peerAfterCount) + 'a · med <b>' + fmtDelta(r.medianDeltaSec) + '</b> · Shared P&amp;L <b class="' + pCls(r.sharedCombinedProfit) + '">' + moneyS(r.sharedCombinedProfit) + '</b></div></div>';
    }).join('') || '<div class="card muted">No matching pairs.</div>';
  }

  async function loadPlays() {
    const q = document.getElementById('plays-q').value || '';
    const d = await api('/api/plays?q=' + encodeURIComponent(q));
    document.querySelector('#plays-tbl tbody').innerHTML = (d.rows || []).slice(0, 80).map((p) =>
      '<tr><td class="num"><b>' + fmtDelta(p.deltaSec) + '</b></td>' +
      '<td><a href="#" onclick="openPlayer(\\'' + esc(p.leaderId) + '\\');return false">' + esc(p.leaderId) + '</a></td>' +
      '<td><a href="#" onclick="openPlayer(\\'' + esc(p.followerId) + '\\');return false">' + esc(p.followerId) + '</a></td>' +
      '<td><code>' + esc(p.eventId) + '</code> [' + esc(p.marketId) + '] ' + esc((p.eventDetails||'').slice(0,38)) + '</td>' +
      '<td class="num">' + esc(p.leaderOdds) + '→' + esc(p.followerOdds) + '</td>' +
      '<td><span class="pill">' + esc(p.priceImpact) + '</span></td>' +
      '<td class="num ' + pCls(Number(p.leaderResult)+Number(p.followerResult)) + '">' + moneyS(Number(p.leaderResult)+Number(p.followerResult)) + '</td></tr>'
    ).join('');
  }

  function renderProfChannels() {
    const host = document.getElementById('prof-channels');
    if (!host) return;
    let chips = [];
    if (state.profSource === 'fantasy402') {
      chips = [
        ['all', 'All'], ['flagged', 'Flagged'], ['overlap', 'Cross Overlap'], ['high', 'High/Med'], ['medium', 'Medium'], ['watch', 'Watch'],
      ];
    } else if (state.profSource === 'customers') {
      chips = [
        ['all', 'Flagged/Watch'], ['high', '🔴 High'], ['medium', '🟠 Medium'], ['watch', '🔵 Watch'],
        ['alerts', '🚨 Blind Spots'], ['f402only', '🧾 F402-Only'], ['cross', '🕸 Cross-Domain'], ['sharp', '💎 Sharp CLV'], ['everything', 'All'],
      ];
    } else if (state.profSource === 'canonical') {
      chips = [
        ['all', 'Top Net'], ['multi', '🌐 Multi-Book'], ['clv', '💎 Cust CLV'],
        ['ev', '⚡ PPM +EV'], ['latency', '🐢 Latency p90'], ['slippage', '📉 Slippage'],
      ];
    } else if (state.profSource === 'gsbuilder' || state.profSource === 'ppm') {
      chips = [
        ['all', 'All'], ['stat_edge', 'Stat Edge'], ['low_leg_high_z', 'Low-Leg Burst'], ['high_persistent_profit', 'High Profit'], ['ev_hunter', '+EV Hunter'], ['gslive_flagged_overlap', 'gsLive Live Overlap'], ['syndicate_linked_peer', 'Linked Peer'],
      ];
    } else {
      host.style.display = 'none';
      return;
    }
    host.style.display = 'flex';
    if (!chips.some((c) => c[0] === state.profChannel)) state.profChannel = 'all';
    host.innerHTML = chips.map((c) =>
      '<button class="chip' + (state.profChannel === c[0] ? ' active' : '') + '" data-ch="' + c[0] + '">' + c[1] + '</button>'
    ).join('');
  }

  async function loadProfiles() {
    const q = document.getElementById('prof-q').value || '';
    renderProfChannels();
    const d = await api('/api/profiles?source=' + encodeURIComponent(state.profSource) + '&channel=' + encodeURIComponent(state.profChannel) + '&q=' + encodeURIComponent(q));
    if (state.profSource === 'fantasy402') {
      document.getElementById('prof-list').innerHTML = (d.rows || []).map((p) => {
        const fFlags = (p.flagRules || '').split(';').filter(Boolean).slice(0, 4).map((r) => '<span class="pill pill-warn">' + esc(r) + '</span>').join(' ');
        const inGs = p.inGsLive === 'true' ? '<span class="pill">gsLive ' + esc(p.gsLiveSeverity) + '</span>' : '';
        const inPpm = p.inGsBuilder === 'true' ? '<span class="pill">PPM ' + esc(p.gsBuilderSeverity) + '</span>' : '';
        return '<div class="card clickable" onclick="openPlayer(\\'' + esc(p.playerId) + '\\')">' +
          '<div class="row-between"><div><b>' + esc(p.playerId) + '</b> ' + sevBadge(p.crossDomainSeverity) + '<div class="meta">Agent ' + esc(p.agent) + '</div></div>' +
          '<div style="text-align:right"><b style="font-size:15px">' + money(p.openRisk) + '</b><div class="meta">open risk · ' + esc(p.wagers) + 't</div></div></div>' +
          '<div class="meta" style="margin:4px 0">To win ' + money(p.toWin) + ' · ' + esc(p.flagsCount) + ' flags · writers: 🟢' + esc(p.gsliveWriterWagers) + ' 🟣' + esc(p.gsbuilderWriterWagers) + '</div>' +
          '<div>' + inGs + ' ' + inPpm + ' ' + fFlags + '</div></div>';
      }).join('') || '<div class="card muted">No fantasy402 profiles matched.</div>';
      return;
    }
    if (state.profSource === 'customers') {
      document.getElementById('prof-list').innerHTML = (d.rows || []).map((r) => {
        const tier = r.tier || 'none';
        const reasons = String(r.reasons || '').split(' | ').filter(Boolean).slice(0, 2).map((x) => '<div>• ' + esc(x) + '</div>').join('');
        const alertInfo = (Number(r.f402AlertWagers || 0) + Number(r.f402BlockedWagers || 0)) > 0
          ? '<span class="pill pill-warn">ALERT ' + esc(r.f402AlertWagers) + ' / BLK ' + esc(r.f402BlockedWagers) + '</span> ' : '';
        return '<div class="card clickable" onclick="openPlayer(\\'' + esc(r.customerId) + '\\')">' +
          '<div class="row-between"><div><b>' + esc(r.customerId) + '</b> ' + sevBadge(tier) + '<div class="meta">Agent ' + esc(r.agent || '—') + '</div></div>' +
          '<div style="text-align:right"><b style="font-size:15px">' + esc(r.auditScore) + '/100</b><div class="meta">' + money(r.f402OpenRisk) + ' F402 risk</div></div></div>' +
          '<div class="meta" style="margin:4px 0">' + alertInfo + 'Rules: <code>' + esc(r.rules || 'none') + '</code></div>' +
          '<div class="meta" style="font-size:11px">' + (reasons || '<span class="muted">No rules triggered</span>') + '</div></div>';
      }).join('') || '<div class="card muted">No customer audit rows matched — run /customers refresh in the bot.</div>';
      return;
    }
    if (state.profSource === 'canonical') {
      const fmtBps = (v) => (v === null || v === undefined || v === '' ? null : ((Number(v) > 0 ? '+' : '') + Number(v).toFixed(1) + ' bps'));
      document.getElementById('prof-list').innerHTML = (d.rows || []).map((r) => {
        const ids = String(r.playerIds || r.playerId || '').split(';').filter(Boolean);
        const doms = String(r.domains || '').split(';').filter(Boolean).map((dm) =>
          dm === 'gslive' ? '🟢gsLive' : dm === 'gsbuilder' ? '🟣PPM' : '🔵F402'
        ).join(' · ');
        const pills = [];
        if (ids.length > 1) pills.push('<span class="pill pill-pos">' + ids.length + ' siblings: ' + esc(ids.slice(0, 3).join(', ')) + (ids.length > 3 ? '…' : '') + '</span>');
        const clvTxt = fmtBps(r.customerPatternsClvBps !== '' ? r.customerPatternsClvBps : r.harvestClvBps);
        if (clvTxt) pills.push('<span class="pill pill-warn">CLV ' + esc(clvTxt) + '</span>');
        const evTxt = fmtBps(r.ppmEvEdgeBps);
        if (evTxt) pills.push('<span class="pill">PPM EV ' + esc(evTxt) + '</span>');
        const slTxt = fmtBps(r.gsSlippageAvgBps);
        if (slTxt) pills.push('<span class="pill">Slip ' + esc(slTxt) + '</span>');
        if (r.gsLatencyP90Sec !== '' && r.gsLatencyP90Sec !== undefined) pills.push('<span class="pill">p90 ' + Number(r.gsLatencyP90Sec).toFixed(1) + 's</span>');
        return '<div class="card clickable" onclick="openPlayer(\\'' + esc(r.playerId) + '\\')">' +
          '<div class="row-between"><div><b>' + esc(r.canonicalKey || r.playerId) + '</b> ' + (Number(r.domainCount || 0) > 1 ? '<span class="badge b-watch">' + esc(r.domainCount) + ' domains</span>' : '') +
          '<div class="meta">' + esc(doms || '—') + ' · Agent ' + esc(r.agents || '—') + '</div></div>' +
          '<div style="text-align:right"><b class="' + pCls(r.playerNetUsd) + '" style="font-size:15px">' + moneyS(r.playerNetUsd) + '</b>' +
          '<div class="meta">' + (Number(r.openRiskUsd || 0) > 0 ? ('Open ' + money(r.openRiskUsd)) : (r.roi !== '' ? pct(r.roi) + ' ROI' : (r.legs + ' legs'))) + '</div></div></div>' +
          '<div class="meta" style="margin:4px 0">' + esc(r.legs) + 'L (🟢' + esc(r.gsLegs) + ' · 🟣' + esc(r.ppmLegs) + ' · 🔵' + esc(r.f402Legs) + ') · Top: <b>' + esc(r.topSport || '—') + '</b> · <code>' + esc(r.topPeriod || '—') + '</code> · <code>' + esc(r.topMarket || '—') + '</code></div>' +
          (pills.length ? '<div>' + pills.join(' ') + '</div>' : '') +
          '</div>';
      }).join('') || '<div class="card muted">No canonical player profiles matched — run /runaudit to materialize player_profiles.csv.</div>';
      return;
    }
    document.getElementById('prof-list').innerHTML = (d.rows || []).map((p) =>
      '<div class="card clickable" onclick="openPlayer(\\'' + esc(p.playerId) + '\\')">' +
      '<div class="row-between"><div><b>' + esc(p.playerId) + '</b> ' + sevBadge(p.severity) + '<div class="meta">Agent ' + esc(p.agent) + '</div></div>' +
      '<div style="text-align:right"><b class="' + pCls(p.profit) + '" style="font-size:15px">' + moneyS(p.profit) + '</b><div class="meta">' + pct(p.roi) + ' ROI</div></div></div>' +
      '<div class="meta">' + (p.legs ? p.legs + 'L · Z ' + Number(p.winZ).toFixed(2) + '/' + Number(p.profitZ).toFixed(2) + ' · +EV ' + p.positiveEvLegs : p.tickets + 't · Z ' + Number(p.winZ).toFixed(2) + '/' + Number(p.profitZ).toFixed(2)) + '</div>' +
      (p.qualificationChannels ? '<div style="margin-top:4px">' + p.qualificationChannels.split(';').filter(Boolean).map((c) => '<span class="pill pill-warn">' + esc(c) + '</span>').join('') + '</div>' : '') +
      '</div>'
    ).join('') || '<div class="card muted">No profiles matched.</div>';
  }

  async function loadIps() {
    const d = await api('/api/ip');
    document.getElementById('ip-list').innerHTML = (d.ppmDedicated || []).map((r) =>
      '<div class="card"><div class="row-between"><div><span class="pill pill-neg">DED ' + esc(r.dedicatedSharedIps) + '</span></div><span class="pill">conf ' + esc(r.confidenceScore) + '%</span></div>' +
      '<div style="margin-top:6px"><span class="chain-node" onclick="openPlayer(\\'' + esc(r.sharpPlayerId) + '\\')">' + esc(r.sharpPlayerId) + '</span> ↔ <span class="chain-node" onclick="openPlayer(\\'' + esc(r.peerPlayerId) + '\\')">' + esc(r.peerPlayerId) + '</span></div>' +
      '<div class="meta">' + esc(r.sharpAgent) + '/' + esc(r.peerAgent) + ' · ' + esc(r.matchingPlays) + ' plays · ' + esc(r.timingRole) + ' · med ' + fmtDelta(r.medianDeltaSec) + '</div></div>'
    ).join('') + (d.gsDedicated || []).slice(0, 15).map((e) =>
      '<div class="card"><span class="pill pill-warn">gsLive DED ' + esc(e.dedicatedIps) + '</span> <span class="chain-node" onclick="openPlayer(\\'' + esc(e.playerA) + '\\')">' + esc(e.playerA) + '</span> ↔ <span class="chain-node" onclick="openPlayer(\\'' + esc(e.playerB) + '\\')">' + esc(e.playerB) + '</span> <span class="muted">(' + esc(e.agentA) + '/' + esc(e.agentB) + ')</span></div>'
    ).join('');
  }

  let uniTimer;
  document.getElementById('uni-q').addEventListener('input', (e) => {
    clearTimeout(uniTimer);
    const val = e.target.value.trim();
    uniTimer = setTimeout(async () => {
      if (!val) { document.getElementById('uni-results').innerHTML = ''; return; }
      const d = await api('/api/search?q=' + encodeURIComponent(val));
      const parts = [];
      if (d.players && d.players.length) {
        parts.push('<div class="card"><b>Matching Players (' + d.players.length + ')</b>' + d.players.map((p) =>
          '<div class="row-between" style="padding:6px 0;border-bottom:1px solid var(--border);cursor:pointer" onclick="openPlayer(\\'' + esc(p.playerId) + '\\')">' +
          '<div><b>' + esc(p.playerId) + '</b> <span class="muted">' + esc(p.agent) + '</span> ' + sevBadge(p.severity) + '</div>' +
          '<div class="' + pCls(p.profit) + '">' + moneyS(p.profit) + '</div></div>'
        ).join('') + '</div>');
      }
      if (d.ipMatches && d.ipMatches.length) {
        parts.push('<div class="card"><b>IP Matches (' + d.ipMatches.length + ')</b>' + d.ipMatches.map((r) =>
          '<div style="padding:5px 0"><span class="pill pill-neg">' + esc(r.ip) + '</span> <span class="chain-node" onclick="openPlayer(\\'' + esc(r.a) + '\\')">' + esc(r.a) + '</span> ↔ <span class="chain-node" onclick="openPlayer(\\'' + esc(r.b) + '\\')">' + esc(r.b) + '</span></div>'
        ).join('') + '</div>');
      }
      if (d.events && d.events.length) {
        parts.push('<div class="card"><b>PPM Events (' + d.events.length + ')</b>' + d.events.map((ev) =>
          '<div style="padding:5px 0"><code>' + esc(ev.eventId) + '</code> <b>' + esc(ev.matchup) + '</b> · ' + esc(ev.positiveEvLegs) + ' +EV · P&amp;L ' + moneyS(ev.playerProfit) + '</div>'
        ).join('') + '</div>');
      }
      document.getElementById('uni-results').innerHTML = parts.join('') || '<div class="card muted">No matches for "' + esc(val) + '".</div>';
    }, 180);
  });

  async function loadEv() {
    const d = await api('/api/ev');
    document.getElementById('ev-grid').innerHTML =
      '<div class="card"><b>Top +EV Markets</b>' + (d.markets || []).slice(0, 10).map((m) =>
        '<div style="padding:6px 0;border-bottom:1px solid var(--border)"><code>' + esc(m.marketId) + '</code> <span class="pill">' + esc(m.marketKind) + '</span> <b>' + esc(m.market) + '</b><div class="meta">' + esc(m.sport) + '/' + esc(m.league) + ' · <b>' + esc(m.positiveEvLegs) + ' +EV</b> (' + pct(m.positiveEvShare) + ') · P&amp;L ' + moneyS(m.playerProfit) + '</div></div>'
      ).join('') + '</div>' +
      '<div class="card"><b>Top +EV Events</b>' + (d.events || []).slice(0, 10).map((e) =>
        '<div style="padding:6px 0;border-bottom:1px solid var(--border)"><code>' + esc(e.eventId) + '</code> <b>' + esc(e.matchup) + '</b><div class="meta">' + esc(e.league) + ' · <b>' + esc(e.positiveEvLegs) + ' +EV</b> · ' + esc(e.players) + ' players · P&amp;L ' + moneyS(e.playerProfit) + '</div></div>'
      ).join('') + '</div>';
  }

  async function loadWinners() {
    const dim = state.winDim || 'subSport';
    const dom = state.winDom || '';
    const sort = state.winSort || 'risk';
    const q = (document.getElementById('win-q') || {}).value || '';
    document.querySelectorAll('#win-dim .chip').forEach((c) => c.classList.toggle('active', c.getAttribute('data-wdim') === dim));
    document.querySelectorAll('#win-dom .chip').forEach((c) => c.classList.toggle('active', (c.getAttribute('data-wdom') || '') === dom));
    document.querySelectorAll('#win-sort .chip').forEach((c) => c.classList.toggle('active', c.getAttribute('data-wsort') === sort));
    const link = document.getElementById('win-html-link');
    if (link) link.setAttribute('href', withKey('/reports/winner_breakdowns/index.html'));

    let d;
    try {
      d = await api('/api/winners?dimension=' + encodeURIComponent(dim) + '&domain=' + encodeURIComponent(dom) + '&sort=' + encodeURIComponent(sort) + '&q=' + encodeURIComponent(q) + '&limit=60');
    } catch (e) {
      document.getElementById('win-list').innerHTML = '<div class="card muted">Could not load winners breakdown — run /runaudit once to generate winner_breakdowns.csv.</div>';
      return;
    }
    const sum = d.summary || {};
    const cards = (sum.domainCards || []).map((c) => {
      const isSet = String(c.metricScope || '').indexOf('settled') === 0;
      return '<div class="kpi ' + (c.domain === 'gslive' ? 'pos-top' : c.domain === 'gsbuilder' ? 'watch-top' : 'accent') + '"><div class="kpi-lbl">' + (c.domain === 'gslive' ? '🟢 gsLive' : c.domain === 'gsbuilder' ? '🟣 gsBuilder' : '🔵 F402 Open') + '</div>' +
        '<div class="kpi-val">' + (isSet && c.winRate !== null ? (Number(c.winRate) * 100).toFixed(1) + '%' : 'OPEN') + '</div>' +
        '<div class="kpi-sub">' + (isSet ? c.settledCount + ' ' + c.settledBasis + 's · hold ' + (c.bookHoldPct !== null ? Number(c.bookHoldPct).toFixed(1) + '%' : '—') : c.openTickets + 't · ' + money(c.openRiskUsd)) + '</div></div>';
    }).join('');
    document.getElementById('win-domain-cards').innerHTML = cards;
    const basisShort = (b) => b === 'ticket' ? 'tkt' : b === 'leg' ? 'leg' : b === 'leg_allocated' ? 'leg-alloc' : 'open';
    document.getElementById('win-note').textContent = 'Showing ' + (d.totalMatched || 0) + ' slices · Channel basis: F402=writer (open), gsLive=stage, gsB=primary player channel';
    document.getElementById('win-list').innerHTML = (d.rows || []).map((r) => {
      const isSet = r.metricScope === 'settled';
      const titleBits = [];
      if (r.channel) titleBits.push(r.channel);
      if (r.betType) titleBits.push(r.betType);
      if (r.subSport) titleBits.push(r.subSport);
      if (r.marketId) titleBits.push('Mkt ' + r.marketId);
      const head = titleBits.join(' · ') || r.sliceKey;
      const small = r.sampleFlag === 'small_sample' ? ' <span class="pill pill-warn">n&lt;20</span>' : '';
      const domIcon = r.domain === 'gslive' ? '🟢' : r.domain === 'gsbuilder' ? '🟣' : '🔵';
      const body = isSet
        ? 'Win <b>' + (r.winRate !== '' ? (Number(r.winRate) * 100).toFixed(1) + '%' : '—') + '</b> (' + r.wins + '–' + r.losses + ') · Player net <b class="' + pCls(r.playerNetUsd) + '">' + moneyS(r.playerNetUsd) + '</b><br>Book hold <b>' + (r.bookHoldPct !== '' ? Number(r.bookHoldPct).toFixed(1) + '%' : '—') + '</b> · Risk ' + money(r.riskUsd) + ' · <span class="muted">' + esc(r.unitBasis) + '</span>'
        : '<b>OPEN</b> ' + esc(r.openTickets || r.count) + ' tickets · Stake <b>' + money(r.openRiskUsd) + '</b> · To-win ' + money(r.openToWinUsd) + '<br><span class="muted">Open liability (F402 settled feed not captured)</span>';
      return '<div class="card"><div class="row-between"><div><b>' + domIcon + ' ' + esc(head) + '</b> ' + small + (r.marketId && r.marketLabel ? '<div class="meta">' + esc(String(r.marketLabel).slice(0, 70)) + '</div>' : '') + '</div><span class="pill">' + esc(r.domain) + '</span></div><div class="meta" style="margin-top:5px">' + body + '</div></div>';
    }).join('') || '<div class="card muted">No slices matched — run /runaudit if winner_breakdowns.csv is not generated yet.</div>';
  }

  async function loadSlices() {
    const dim = state.sliceDim || 'sport_period';
    const dom = state.sliceDom || 'all';
    const sortBy = state.sliceSort || 'netUsd';
    const q = (document.getElementById('slice-q') || {}).value || '';
    document.querySelectorAll('#slice-dim .chip').forEach((c) => c.classList.toggle('active', c.getAttribute('data-sdim') === dim));
    document.querySelectorAll('#slice-dom .chip').forEach((c) => c.classList.toggle('active', c.getAttribute('data-sdom') === dom));
    document.querySelectorAll('#slice-sort .chip').forEach((c) => c.classList.toggle('active', c.getAttribute('data-ssort') === sortBy));
    let d;
    try {
      d = await api('/api/slices?dimension=' + encodeURIComponent(dim) + '&scopeDomain=' + encodeURIComponent(dom) + '&sortBy=' + encodeURIComponent(sortBy) + '&q=' + encodeURIComponent(q) + '&minCount=3&limit=35');
    } catch (e) {
      document.getElementById('slice-list').innerHTML = '<div class="card muted">Slice analytics unavailable: ' + esc(e.message) + '</div>';
      return;
    }
    const fmtBps = (v) => (v === null || v === undefined || v === '' ? null : ((Number(v) > 0 ? '+' : '') + Number(v).toFixed(1) + ' bps'));
    document.getElementById('slice-note').textContent =
      'Showing ' + (d.rows ? d.rows.length : 0) + ' of ' + (d.totalMatched ?? d.totalSlices ?? 0) +
      ' slices (' + Number(d.matchedLegs || 0).toLocaleString() + ' legs · source: ' + (d.source || 'live') + ') · Slippage ≠ Closing CLV';
    document.getElementById('slice-list').innerHTML = (d.rows || []).map((r) => {
      const settled = Number(r.settledLegs || 0);
      const openL = Number(r.openLegs || 0);
      const badges = [];
      const sl = fmtBps(r.slippageAvgBps);
      if (sl) badges.push('<span class="pill">gsLive Slip ' + esc(sl) + '</span>');
      const ev = fmtBps(r.evEdgeBps);
      if (ev) badges.push('<span class="pill pill-pos">PPM EV ' + esc(ev) + '</span>');
      const clv = fmtBps(r.customerClvBpsAvg);
      if (clv) badges.push('<span class="pill pill-warn">Cust CLV ' + esc(clv) + '</span>');
      if (r.p90AcceptSec !== null && r.p90AcceptSec !== undefined && r.p90AcceptSec !== '') {
        badges.push('<span class="pill">p50/p90 ' + Number(r.medianAcceptSec || 0).toFixed(1) + 's/' + Number(r.p90AcceptSec).toFixed(1) + 's</span>');
      }
      if (Number(r.overrun20sCount || 0) > 0) badges.push('<span class="pill pill-neg">&gt;20s×' + esc(r.overrun20sCount) + '</span>');
      if (Number(r.delayBypassCount || 0) > 0) badges.push('<span class="pill pill-warn">&lt;delay×' + esc(r.delayBypassCount) + '</span>');
      let topPlayersArr = [];
      if (Array.isArray(r.topPlayers)) topPlayersArr = r.topPlayers;
      else if (typeof r.topPlayers === 'string' && r.topPlayers.startsWith('[')) {
        try { topPlayersArr = JSON.parse(r.topPlayers); } catch {}
      }
      const topPlHtml = topPlayersArr.slice(0, 3).map((tp) =>
        '<span class="chain-node" style="font-size:10.5px;padding:1px 6px" onclick="openPlayer(\\'' + esc(tp.playerId) + '\\')">' + esc(tp.playerId) + ' (' + tp.legs + 'L)</span>'
      ).join(' ');
      return '<div class="card">' +
        '<div class="row-between"><div><b>' + esc(r.label || r.sliceKey) + '</b> <span class="muted" style="font-size:11px">' + esc(r.customers) + ' players · ' + esc(r.legs) + 'L</span></div>' +
        '<div style="text-align:right"><b class="' + pCls(r.playerNetUsd) + '">' + (settled > 0 ? moneyS(r.playerNetUsd) : ('OPEN ' + money(r.openRiskUsd))) + '</b></div></div>' +
        '<div class="meta" style="margin-top:4px">' +
        (settled > 0 ? ('Win <b>' + (r.winRate !== null && r.winRate !== '' ? pct(r.winRate) : '—') + '</b> (' + r.wins + 'W-' + r.losses + 'L) · Settled Risk ' + money(r.settledRiskUsd) + (r.bookHoldPct !== null && r.bookHoldPct !== '' ? ' · Hold ' + Number(r.bookHoldPct).toFixed(1) + '%' : '')) : 'Open-only slice') +
        (openL > 0 ? (' · Open <b>' + openL + 'L</b> (' + money(r.openRiskUsd) + ')') : '') +
        '</div>' +
        (badges.length ? '<div style="margin-top:5px">' + badges.join(' ') + '</div>' : '') +
        (topPlHtml ? '<div style="margin-top:5px">' + topPlHtml + '</div>' : '') +
        '</div>';
    }).join('') || '<div class="card muted">No slices matched current dimension/filters.</div>';
  }

  async function loadIssues() {
    const q = document.getElementById('iss-q').value || '';
    const d = await api('/api/issues?source=' + encodeURIComponent(state.issSource) + '&q=' + encodeURIComponent(q));
    document.getElementById('iss-list').innerHTML = (d.rows || []).slice(0, 40).map((i) =>
      '<div class="card"><div class="row-between"><div>' + sevBadge(i.severity) + ' <code>' + esc(i.code) + '</code></div>' +
      '<span class="chain-node" onclick="openPlayer(\\'' + esc(i.playerId) + '\\')">' + esc(i.playerId) + '</span></div>' +
      '<div class="meta">Ev <code>' + esc(i.eventId || '—') + '</code> · [' + esc(i.marketId || '—') + ' ' + esc(i.marketKind || '') + '] ' + esc(i.message) + '</div></div>'
    ).join('') || '<div class="card muted">No issues matched.</div>';
  }

  document.getElementById('domain-switch').addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    haptic();
    setDomain(chip.getAttribute('data-dom'));
  });
  document.querySelectorAll('#cobet-chips .chip').forEach((c) => c.addEventListener('click', () => {
    document.querySelectorAll('#cobet-chips .chip').forEach((x) => x.classList.remove('active'));
    c.classList.add('active'); state.cobetFilter = c.getAttribute('data-f'); loadCoBet();
  }));
  document.getElementById('cobet-q').addEventListener('input', () => loadCoBet());
  document.getElementById('plays-q').addEventListener('input', () => loadPlays());
  document.querySelectorAll('#prof-source .chip').forEach((c) => c.addEventListener('click', () => {
    document.querySelectorAll('#prof-source .chip').forEach((x) => x.classList.remove('active'));
    c.classList.add('active'); state.profSource = c.getAttribute('data-src'); state.profChannel = 'all'; loadProfiles();
  }));
  document.getElementById('prof-channels').addEventListener('click', (e) => {
    const c = e.target.closest('.chip');
    if (!c) return;
    state.profChannel = c.getAttribute('data-ch'); loadProfiles();
  });
  document.getElementById('prof-q').addEventListener('input', () => loadProfiles());
  document.querySelectorAll('#iss-src .chip').forEach((c) => c.addEventListener('click', () => {
    document.querySelectorAll('#iss-src .chip').forEach((x) => x.classList.remove('active'));
    c.classList.add('active'); state.issSource = c.getAttribute('data-src'); loadIssues();
  }));
  document.getElementById('iss-q').addEventListener('input', () => loadIssues());
  document.querySelectorAll('#win-dim .chip').forEach((c) => c.addEventListener('click', () => { state.winDim = c.getAttribute('data-wdim'); loadWinners(); }));
  document.querySelectorAll('#win-dom .chip').forEach((c) => c.addEventListener('click', () => { state.winDom = c.getAttribute('data-wdom') || ''; loadWinners(); }));
  document.querySelectorAll('#win-sort .chip').forEach((c) => c.addEventListener('click', () => { state.winSort = c.getAttribute('data-wsort'); loadWinners(); }));
  document.getElementById('win-q').addEventListener('input', () => loadWinners());
  document.querySelectorAll('#slice-dim .chip').forEach((c) => c.addEventListener('click', () => { state.sliceDim = c.getAttribute('data-sdim'); loadSlices(); }));
  document.querySelectorAll('#slice-dom .chip').forEach((c) => c.addEventListener('click', () => { state.sliceDom = c.getAttribute('data-sdom') || 'all'; loadSlices(); }));
  document.querySelectorAll('#slice-sort .chip').forEach((c) => c.addEventListener('click', () => { state.sliceSort = c.getAttribute('data-ssort'); loadSlices(); }));
  let sliceTimer;
  document.getElementById('slice-q').addEventListener('input', () => { clearTimeout(sliceTimer); sliceTimer = setTimeout(loadSlices, 160); });

  document.getElementById('auth-connect').onclick = async () => {
    const input = document.getElementById('auth-key');
    const val = input ? input.value.trim() : '';
    if (!val) { showAuthGate('Paste the API key from data/miniapp-api-key.txt.'); return; }
    miniApiKey = val;
    try { sessionStorage.setItem('miniapp_api_key', val); } catch (e) {}
    hideAuthGate();
    await boot();
  };
  const authInput = document.getElementById('auth-key');
  if (authInput) authInput.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') document.getElementById('auth-connect').click();
  });
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && !authGateShown) refreshAll().catch(function () {});
  });
  async function boot() {
    const kpis = document.getElementById('ov-kpis');
    if (kpis) kpis.innerHTML = '<div class="card loading-card"><span class="spinner"></span>Loading audit snapshot…</div>';
    const doms = document.getElementById('ov-domains');
    if (doms) doms.innerHTML = '<div class="card loading-card"><span class="spinner"></span>Loading domain catalog…</div>';
    try {
      await loadOverview();
      await loadDomainCatalog();
      const params = new URLSearchParams(location.search);
      const dom = params.get('domain');
      const tab = params.get('tab');
      const source = params.get('source');
      const player = params.get('player');
      if (dom) setDomain(dom);
      if (source === 'customers' || source === 'canonical') {
        state.profSource = source;
        state.profChannel = 'all';
        document.querySelectorAll('#prof-source .chip').forEach(function (x) { x.classList.toggle('active', x.getAttribute('data-src') === source); });
      }
      if (tab && ['overview','chains','profiles','search','ev','mcp'].indexOf(tab) >= 0) switchTab(tab);
      if (player) openPlayer(player);
      hideAuthGate();
      setLive(true, 'Live');
      connectLive();
    } catch (e) {
      if (e && e.status === 401) {
        showAuthGate();
        setLive(false, 'Locked');
      } else {
        const host = document.getElementById('ov-freshness');
        if (host) host.innerHTML = '<div class="fresh-banner err">⚠️ Could not load audit data: ' + esc((e && e.message) || String(e)) + ' <button class="btn" onclick="location.reload()">Retry</button></div>';
        setLive(false, 'Offline');
      }
    }
  }
  rewriteReportLinks(document);
  boot();
})();
</script>
</body>
</html>`;
}
