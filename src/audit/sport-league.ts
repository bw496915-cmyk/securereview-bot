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

export function canonicalSportForLeague(league: string): string | null {
  const l = league.trim().toUpperCase();
  if (!l) return null;
  const mapped = LEAGUE_TO_SPORT[l];
  if (mapped) return mapped;
  if (l.startsWith('EPL') || l.includes('SOCCER') || l.includes('FOOTBALL')) {
    return l.includes('FOOTBALL') ? 'FOOTBALL' : 'SOCCER';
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
