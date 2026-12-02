// Procijenjeni položaji buseva prema voznom redu (feed nema podatke uživo).
import { meters } from './planner.ts';
import type { Pt } from './clip.ts';
import { activeServices, addDays } from './time.ts';
import type { Calendar, LineRef } from './types.ts';

/** /data/vozila.json */
export interface VehicleData {
  lines: LineRef[];
  headsigns: string[];
  /** Nazivi stanica. */
  stops: string[];
  shapes: Pt[][];
  /** [linija, trasa, vrsta dana, odredište, [minuta, metara od početka trase, ...], [stanica, ...]] */
  trips: [number, number, number, number, number[], number[]][];
}

export interface Vehicle {
  trip: number;
  line: LineRef;
  headsign: string;
  /** Redni broj zadnje stanice vožnje koju je bus prošao (ili na kojoj stoji). */
  leg: number;
  /** Trenutak u minutama na satu vožnje (iza ponoći jučerašnje vožnje > 1440), za usporedbu s vremenima stanica. */
  t: number;
  at: Pt;
  /** Smjer vožnje u stupnjevima, 0 = sjever, u smjeru kazaljke. */
  bearing: number;
}

/** Duljina trase do svakog vrha, u metrima. */
export function cumulative(shape: Pt[]): number[] {
  const out = [0];
  for (let i = 1; i < shape.length; i++) {
    const [ax, ay] = shape[i - 1]!;
    const [bx, by] = shape[i]!;
    out.push(out[i - 1]! + meters(ay, ax, by, bx));
  }
  return out;
}

/** Smjer od a prema b u stupnjevima (0 = sjever). */
export function bearing([ax, ay]: Pt, [bx, by]: Pt): number {
  const dx = (bx - ax) * Math.cos((ay * Math.PI) / 180);
  return ((Math.atan2(dx, by - ay) * 180) / Math.PI + 360) % 360;
}

/** Točka na trasi `d` metara od početka i smjer trase u njoj. */
export function pointAt(shape: Pt[], cum: number[], d: number): { at: Pt; bearing: number } {
  let lo = 0;
  let hi = cum.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid]! <= d) lo = mid;
    else hi = mid;
  }
  // Segmenti nulte duljine nemaju smjer; uzima se prvi sljedeći koji ga ima.
  let next = hi;
  while (next < shape.length - 1 && cum[next] === cum[lo]) next++;
  const u = Math.max(0, Math.min(1, (d - cum[lo]!) / (cum[hi]! - cum[lo]! || 1)));
  const [ax, ay] = shape[lo]!;
  const [bx, by] = shape[hi]!;
  return { at: [ax + (bx - ax) * u, ay + (by - ay) * u], bearing: bearing(shape[lo]!, shape[next]!) };
}

/** Prolasci trase pored točke: mjesta na trasi bliža od `near` metara gdje joj je trasa najbliža. */
function passes(shape: Pt[], cum: number[], p: Pt, near: number): { d: number; at: number }[] {
  const kx = Math.cos((p[1] * Math.PI) / 180);
  const hits = shape.slice(0, -1).map(([ax, ay], i) => {
    const [bx, by] = shape[i + 1]!;
    const dx = (bx - ax) * kx;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const u = len2 ? Math.max(0, Math.min(1, (((p[0] - ax) * kx) * dx + (p[1] - ay) * dy) / len2)) : 0;
    const d = meters(p[1], p[0], ay + (by - ay) * u, ax + (bx - ax) * u);
    return { d, at: cum[i]! + (cum[i + 1]! - cum[i]!) * u };
  });
  // Lokalni minimumi udaljenosti. Trasa koja se vraća istim točkama daje jednake udaljenosti
  // na različitim mjestima, pa se jednaki susjedi ne odbacuju; isto mjesto (zajednički vrh) broji se jednom.
  const out: { d: number; at: number }[] = [];
  hits.forEach((h, i) => {
    if (h.d > near || h.d > (hits[i - 1]?.d ?? Infinity) || h.d > (hits[i + 1]?.d ?? Infinity)) return;
    if (out.length && h.at - out.at(-1)!.at < 1) return;
    out.push(h);
  });
  return out;
}

/**
 * Za stanice jedne vožnje: metri od početka trase, redom i bez vraćanja unatrag.
 * Trasa može dvaput proći istom ulicom (odvojak tamo i natrag), pa se bira
 * kombinacija prolaza s najmanjim ukupnim odstupanjem.
 * Ako je ijedna stanica dalje od 150 m od trase (trasa u feedu ne pokriva cijelu vožnju), vraća null.
 */
export function stopsAlong(shape: Pt[], cum: number[], stops: Pt[]): number[] | null {
  if (shape.length < 2 || !stops.length) return null;
  const cands = stops.map((s) => passes(shape, cum, s, 150));
  if (cands.some((c) => !c.length)) return null;
  // best[k][c]: najmanji zbroj odstupanja do stanice k ako je ona na prolazu c.
  const best: number[][] = [cands[0]!.map((c) => c.d)];
  const from: number[][] = [cands[0]!.map(() => -1)];
  for (let k = 1; k < stops.length; k++) {
    best.push([]);
    from.push([]);
    for (const c of cands[k]!) {
      let b = Infinity;
      let f = -1;
      cands[k - 1]!.forEach((prev, pi) => {
        const v = best[k - 1]![pi]!;
        if (prev.at <= c.at + 1 && v < b) { b = v; f = pi; }
      });
      best[k]!.push(b + c.d);
      from[k]!.push(f);
    }
  }
  const last = best.at(-1)!;
  let ci = last.indexOf(Math.min(...last));
  if (ci < 0 || last[ci] === Infinity) return null;
  const out: number[] = [];
  for (let k = stops.length - 1; k >= 0; k--) {
    out.unshift(Math.round(cands[k]![ci]!.at));
    ci = from[k]![ci]!;
  }
  return out;
}

/** Busevi na trasi u trenutku `minutes` (minute od ponoći, s udjelom sekundi) na datum `date`. */
export function vehiclesAt(data: VehicleData, cal: Calendar, date: string, minutes: number, cums?: number[][]): Vehicle[] {
  const sums = cums ?? data.shapes.map(cumulative);
  const out: Vehicle[] = [];
  // Jučerašnje vožnje koje traju iza ponoći imaju vrijeme > 1440.
  for (const back of [1, 0]) {
    const svcs = new Set(activeServices(cal, addDays(date, -back)));
    const t = minutes + back * 1440;
    data.trips.forEach(([l, s, svc, h, stops], trip) => {
      if (!svcs.has(svc) || t < stops[0]! || t > stops.at(-2)!) return;
      let i = 0;
      while (i + 2 < stops.length - 2 && stops[i + 2]! <= t) i += 2;
      const [m0, d0, m1, d1] = [stops[i]!, stops[i + 1]!, stops[i + 2] ?? stops[i]!, stops[i + 3] ?? stops[i + 1]!];
      const d = m1 > m0 ? d0 + ((d1 - d0) * (t - m0)) / (m1 - m0) : d1;
      out.push({ trip, line: data.lines[l]!, headsign: data.headsigns[h]!, leg: i / 2, t, ...pointAt(data.shapes[s]!, sums[s]!, d) });
    });
  }
  return out;
}

/** "1 bus", "3 busa", "7 buseva" */
export function busCount(n: number): string {
  const ten = n % 10;
  const hundred = n % 100;
  if (ten === 1 && hundred !== 11) return `${n} bus`;
  if (ten >= 2 && ten <= 4 && (hundred < 12 || hundred > 14)) return `${n} busa`;
  return `${n} buseva`;
}
