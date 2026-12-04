import type { RtAlert, Translation } from './gtfs-rt.ts';
import type { GtfsIds } from './types.ts';

export type Severity = 'info' | 'warning' | 'severe';

/** Na što se obavijest odnosi; prazno polje = bilo koja (GTFS-RT: sva navedena polja vrijede zajedno). */
export interface AlertTarget { line: string | null; stop: string | null }

export interface Alert {
  id: string;
  header: string;
  description: string | null;
  url: string | null;
  severity: Severity;
  /** Sekunde od 1970.; razdoblje koje sada traje. */
  start: number | null;
  end: number | null;
  targets: AlertTarget[];
  /** Slugovi linija koje obavijest navodi, za značke uz naslov. */
  lines: string[];
}

const SEVERITY: Record<number, Severity> = { 2: 'info', 3: 'warning', 4: 'severe' };
const RANK: Record<Severity, number> = { severe: 3, warning: 2, info: 1 };

/** Tekst na jeziku stranice (hr, pa bs/sr), inače prvi. */
function pick(list: Translation[]): string | null {
  const by = (lang: string) => list.find((t) => t.language?.toLowerCase().startsWith(lang));
  return (by('hr') ?? by('bs') ?? by('sr') ?? list[0])?.text.trim() || null;
}

const covers = (p: RtAlert['periods'][number], now: number) =>
  (p.start === null || p.start <= now) && (p.end === null || now < p.end);

/**
 * Obavijesti koje vrijede u trenutku `now` (sekunde), s GTFS oznakama
 * prevedenim u slugove stranice. Selektor s linijom ili stanicom koje stranica
 * ne zna se preskače; obavijest bez ijednog poznatog selektora se ne prikazuje.
 */
export function currentAlerts(feed: RtAlert[], ids: GtfsIds, now: number, upcoming = false): Alert[] {
  return feed
    .flatMap((a): Alert[] => {
      // Uz `upcoming` i zakazane: razdoblje koje traje, inače prvo koje tek počinje.
      const period = a.periods.length
        ? a.periods.find((p) => covers(p, now)) ?? (upcoming ? a.periods.find((p) => p.start !== null && p.start > now) : undefined)
        : { start: null, end: null };
      const header = pick(a.header);
      if (!period || !header) return [];
      const targets = a.selectors.flatMap((s): AlertTarget[] => {
        const line = s.routeId === null ? null : ids.routes[s.routeId];
        const stop = s.stopId === null ? null : ids.stops[s.stopId];
        if (line === undefined || stop === undefined) return [];
        // Selektor bez linije i stanice (prijevoznik, vrsta prijevoza) vrijedi za cijelu mrežu.
        return [{ line, stop }];
      });
      if (!targets.length) return [];
      return [{
        id: a.id,
        header,
        description: pick(a.description),
        url: pick(a.url),
        severity: SEVERITY[a.severity] ?? 'warning',
        start: period.start,
        end: period.end,
        targets,
        lines: [...new Set(targets.flatMap((t) => (t.line ? [t.line] : [])))],
      }];
    })
    .sort((a, b) => RANK[b.severity] - RANK[a.severity]);
}

/**
 * Obavijesti koje putnik na stanici treba vidjeti: za stanicu, za cijelu mrežu
 * i za linije koje tu staju (`lines`), i kad se odnose na drugu stanicu linije:
 * putnik na liniji 6 treba znati da ona ne staje na Š. Hanu.
 */
export const alertsAtStop = (alerts: Alert[], stop: string, lines: string[]) =>
  alerts.filter((a) => a.targets.some((t) =>
    t.line === null ? t.stop === null || t.stop === stop : lines.includes(t.line)));

/** Obavijesti linije, i one za liniju samo na nekim stanicama. Mreža se ovdje ne broji. */
export const alertsForLine = (alerts: Alert[], line: string) =>
  alerts.filter((a) => a.targets.some((t) => t.line === line));

/**
 * Obavijesti za vožnju linijom `line` preko stanica `stops` (od ulaska do
 * izlaska): za liniju, za liniju na jednoj od tih stanica, za tu stanicu i za
 * cijelu mrežu. Obavijest za stanicu koju vožnja ne prolazi se ne broji.
 */
export const alertsForRide = (alerts: Alert[], line: string, stops: string[]) =>
  alerts.filter((a) => a.targets.some((t) =>
    (t.line === null || t.line === line) && (t.stop === null || stops.includes(t.stop))));

/**
 * Najozbiljnija obavijest koja izričito navodi stanicu na trasi linije: za tu
 * liniju na stanici ili za sve linije na njoj (oznaka u popisu stanica linije).
 */
export const alertForStopOnLine = (alerts: Alert[], line: string, stop: string): Alert | undefined =>
  alerts.find((a) => a.targets.some((t) => t.stop === stop && (t.line === null || t.line === line)));

/**
 * Najozbiljnija obavijest za polazak linije sa stanice: prvo ona baš za tu
 * stanicu, inače bilo koja za liniju (kao Google karte).
 */
export const alertForDeparture = (alerts: Alert[], line: string, stop: string): Alert | undefined =>
  alerts.find((a) => a.targets.some((t) => t.line === line && t.stop === stop)) ?? alertsForLine(alerts, line)[0];

const parts = (timeZone: string, at: Date) => Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
  timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
}).formatToParts(at).map((x) => [x.type, x.value]));

/** „od 4. 12. 2026. u 19:53 do daljnjega”, „4. 12. 2026. u 08:00 – 6. 12. 2026. u 16:00”. */
export function periodLabel(start: number | null, end: number | null, timeZone: string): string | null {
  const at = (s: number) => {
    const p = parts(timeZone, new Date(s * 1000));
    return `${Number(p.day)}. ${Number(p.month)}. ${p.year}. u ${p.hour}:${p.minute}`;
  };
  if (start === null && end === null) return null;
  if (end === null) return `od ${at(start!)} do daljnjega`;
  if (start === null) return `do ${at(end)}`;
  return `${at(start)} – ${at(end)}`;
}
