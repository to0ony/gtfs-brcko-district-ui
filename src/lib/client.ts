import { useEffect, useState } from 'preact/hooks';
import { city } from '../../city.config';
import calendarJson from '../generated/calendar.json';
import { zonedNow, type Now } from './time';
import type { Calendar, GtfsIds } from './types';
import idsJson from '../generated/gtfs-ids.json';
import { type Alert, currentAlerts } from './alerts';
import { decodeAlerts } from './gtfs-rt';

export const gtfsIds: GtfsIds = idsJson;

export const calendar: Calendar = calendarJson;

/** Trenutno vrijeme u gradu. `null` do hidracije, da HTML iz builda ne ovisi o satu. */
export function useNow(): Now | null {
  const [now, setNow] = useState<Now | null>(null);
  useEffect(() => {
    const tick = () =>
      setNow((prev) => {
        const next = zonedNow(city.timeZone);
        return prev && prev.date === next.date && prev.minutes === next.minutes ? prev : next;
      });
    tick();
    const id = setInterval(tick, 5000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', tick);
    };
  }, []);
  return now;
}

declare global {
  /** src/scripts/jezik.js */
  var jezik: { cyrillic: boolean; toCyrillic: (s: string) => string; convert: (s: string) => string };
}

/** Tekst koji nije u DOM-u (vrijednost polja, natpisi na karti) u odabranom jeziku. */
export const convert = (s: string) => jezik.convert(s);

/** Kao `convert`, uz ponovni ispis kad se jezik promijeni. */
export function useLanguage(): (s: string) => string {
  const [current, setCurrent] = useState(() => (s: string) => s);
  useEffect(() => {
    const sync = () => setCurrent(() => (s: string) => convert(s));
    sync();
    addEventListener('jezikchange', sync);
    return () => removeEventListener('jezikchange', sync);
  }, []);
  return current;
}

export type FavoriteKind = 'stanica' | 'linija';

const KEYS: Record<FavoriteKind, string> = { stanica: 'favoriti', linija: 'favoriti-linije' };
const EVENT = 'favoriti';

function readFavorites(kind: FavoriteKind): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEYS[kind]) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function toggleFavorite(kind: FavoriteKind, slug: string) {
  const cur = readFavorites(kind);
  const next = cur.includes(slug) ? cur.filter((s) => s !== slug) : [...cur, slug];
  try {
    localStorage.setItem(KEYS[kind], JSON.stringify(next));
  } catch {
    return; // privatni način rada: favoriti se jednostavno ne pamte
  }
  dispatchEvent(new Event(EVENT));
}

export function useFavorites(kind: FavoriteKind): string[] {
  const [favs, setFavs] = useState<string[]>([]);
  useEffect(() => {
    const sync = () => setFavs(readFavorites(kind));
    sync();
    addEventListener(EVENT, sync);
    addEventListener('storage', sync);
    return () => {
      removeEventListener(EVENT, sync);
      removeEventListener('storage', sync);
    };
  }, [kind]);
  return favs;
}

/** Adrese spremljenih stanica i linija, da ih service worker spremi za rad bez veze. */
export const savedPaths = (): string[] => [
  ...readFavorites('stanica').flatMap((s) => { const slug = encodeURIComponent(s.split('#')[0]!); return [`/stanica/${slug}`, `/data/stanica/${slug}.json`]; }),
  ...readFavorites('linija').map((s) => `/linija/${encodeURIComponent(s)}`),
];

/** Lokacija korisnika; greška nosi poruku za prikaz. */
export function locate(): Promise<[number, number]> {
  return new Promise((resolve, reject) => {
    if (!('geolocation' in navigator)) return reject(new Error('Ovaj preglednik ne podržava lokaciju.'));
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve([coords.latitude, coords.longitude]),
      (e) => reject(new Error(e.code === e.PERMISSION_DENIED
        ? 'Lokacija je blokirana. Dopusti je u postavkama preglednika.'
        : 'Lokacija trenutno nije dostupna. Pokušaj ponovno.')),
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 60_000 },
    );
  });
}

const cache = new Map<string, Promise<unknown>>();

export function getJson<T>(url: string): Promise<T> {
  let p = cache.get(url);
  if (!p) {
    p = fetch(url).then((r) => {
      if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
      return r.json();
    });
    p.catch(() => cache.delete(url));
    cache.set(url, p);
  }
  return p as Promise<T>;
}

/* ---------- obavijesti (GTFS-RT) ---------- */

/** Koliko dugo vrijede preuzete obavijesti; raw.githubusercontent.com ionako kešira 5 min. */
const ALERTS_TTL = 5 * 60_000;
let alertsLoad: { at: number; alerts: Promise<Alert[]> } | null = null;

/** Obavijesti koje sada vrijede; bez mreže ili feeda prazno, stranica radi i bez njih. */
export function loadAlerts(): Promise<Alert[]> {
  if (!alertsLoad || Date.now() - alertsLoad.at > ALERTS_TTL) {
    const alerts = fetch(city.alertsUrl)
      .then((r) => {
        if (!r.ok) throw new Error(`${city.alertsUrl}: HTTP ${r.status}`);
        return r.arrayBuffer();
      })
      .then((b) => currentAlerts(decodeAlerts(new Uint8Array(b)), gtfsIds, Date.now() / 1000))
      .catch(() => {
        alertsLoad = null; // sljedeći put pokušaj ponovno
        return [];
      });
    alertsLoad = { at: Date.now(), alerts };
  }
  return alertsLoad.alerts;
}

/** Obavijesti za komponente; osvježavaju se dok je stranica otvorena. */
export function useAlerts(): Alert[] {
  const [alerts, setAlerts] = useState<Alert[]>([]);
  useEffect(() => {
    let live = true;
    const sync = () => void loadAlerts().then((a) => live && setAlerts(a));
    sync();
    const id = setInterval(sync, ALERTS_TTL);
    document.addEventListener('visibilitychange', sync);
    return () => {
      live = false;
      clearInterval(id);
      document.removeEventListener('visibilitychange', sync);
    };
  }, []);
  return alerts;
}
