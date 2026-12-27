export const LEAGUE_TO_SPORT: Readonly<Record<string, string>> = {
  NFL: 'FOOTBALL',
  NCAAF: 'FOOTBALL',
  'COLLEGE FOOTBALL': 'FOOTBALL',
  CFL: 'FOOTBALL',
  UFL: 'FOOTBALL',
  XFL: 'FOOTBALL',
  NBA: 'BASKETBALL',
  NCAAB: 'BASKETBALL',
  WNBA: 'BASKETBALL',
  'COLLEGE BASKETBALL': 'BASKETBALL',
  EUROLEAGUE: 'BASKETBALL',
  'INTERNATIONAL EUROLEAGUE': 'BASKETBALL',
  MLB: 'BASEBALL',
  NPB: 'BASEBALL',
  KBO: 'BASEBALL',
  NHL: 'HOCKEY',
  AHL: 'HOCKEY',
  KHL: 'HOCKEY',
  EPL: 'SOCCER',
  MLS: 'SOCCER',
  LALIGA: 'SOCCER',
  'LA LIGA': 'SOCCER',
  BUNDESLIGA: 'SOCCER',
  SERIEA: 'SOCCER',
  'SERIE A': 'SOCCER',
  LIGUE1: 'SOCCER',
  'LIGUE 1': 'SOCCER',
  UFC: 'MMA',
  MMA: 'MMA',
  ATP: 'TENNIS',
  WTA: 'TENNIS',
  PGA: 'GOLF',
  LPGA: 'GOLF',
};

export function canonicalSportOf(raw: string): string {
  const u = raw.trim().toUpperCase();
  if (!u) return 'UNKNOWN';
  if (
    u === 'TOP SOCCER' ||
    u === 'FIFA WORLD CUP 2026' ||
    u === "FIFA WOMEN'S WORLD CUP" ||
    /^FIFA\b/.test(u) ||
    u.includes('WORLD CUP')
  ) {
    return 'SOCCER';
  }
  if (u === 'ICE HOCKEY' || u === 'HOCKEY WORLD JUNIORS' || u === 'IIHF WORLD CHAMPIONSHIP') {
    return 'HOCKEY';
  }
  if (u === 'GREY CUP' || u === 'CFL FOOTBALL' || /^SUPER BOWL\b/.test(u)) {
    return 'FOOTBALL';
  }
  const futuresMatch = /^(FOOTBALL|BASKETBALL|BASEBALL|SOCCER|TENNIS|HOCKEY|GOLF)\s+FUTURES$/.exec(
    u,
  );
  if (futuresMatch?.[1]) {
    return futuresMatch[1];
  }
  return u;
}

export function parseCompositeSports(raw: string): {
  isComposite: boolean;
  canonicalSport: string;
  sports: string[];
} {
  const trimmed = raw.trim();
  if (!trimmed) return { isComposite: false, canonicalSport: 'UNKNOWN', sports: [] };
  const hasDelim = /[/,;&|]/.test(trimmed);
  const parts = trimmed
    .split(/[/,;&|]+/)
    .map((segment) => segment.replace(/\s+\+\d+$/, '').trim())
    .filter(Boolean)
    .map(canonicalSportOf)
    .filter((s) => s !== 'UNKNOWN');
  const unique = [...new Set(parts)].sort((a, b) => a.localeCompare(b));
  if (hasDelim || unique.length > 1) {
    return {
      isComposite: true,
      canonicalSport: 'MULTI_SPORT',
      sports: unique,
    };
  }
  return {
    isComposite: false,
    canonicalSport: unique[0] ?? canonicalSportOf(trimmed),
    sports: unique,
  };
}

export function canonicalSportForLeague(league: string): string | null {
  const l = league.trim().toUpperCase();
  if (!l) return null;
  const mapped = LEAGUE_TO_SPORT[l];
  if (mapped) return mapped;
  if (l.startsWith('EPL') || l.includes('SOCCER') || l.includes('FOOTBALL')) {
    return l.includes('FOOTBALL') ? 'FOOTBALL' : 'SOCCER';
  }
  if (/^(?:WORLD TENNIS|ITF|ATP|WTA)\b/.test(l)) {
    return 'TENNIS';
  }
  return null;
}

/** True when league is unknown (no contradiction) or matches the sport's family. */
export function isLeagueSportCompatible(league: string, sport: string): boolean {
  const s = sport.trim().toUpperCase();
  if (!s || s === 'UNKNOWN') return true;
  const expected = canonicalSportForLeague(league);
  if (!expected) return true;
  // US football uses FOOTBALL; NFL league should never attach to BASKETBALL etc.
  return expected === s;
}

/** Returns league when compatible with topSport, otherwise '' (never emits cross-sport pairs). */
export function compatibleTopLeague(topSport: string, topLeague: string): string {
  const l = topLeague.trim();
  if (!l || l === 'UNKNOWN' || l === '—') return '';
  return isLeagueSportCompatible(l, topSport) ? l : '';
}
