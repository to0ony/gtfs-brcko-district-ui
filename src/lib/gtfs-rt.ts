/**
 * Čitač GTFS-RT feeda (protobuf), samo za obavijesti (FeedEntity.alert).
 * Format je mali i stabilan, pa nije potrebna cijela protobuf biblioteka.
 * Brojevi polja su iz gtfs-realtime.proto.
 */

export interface Translation { text: string; language: string | null }

export interface RtSelector {
  agencyId: string | null;
  routeId: string | null;
  routeType: number | null;
  stopId: string | null;
  directionId: number | null;
}

export interface RtAlert {
  id: string;
  /** Sekunde od 1970.; null = bez početka ili kraja. */
  periods: { start: number | null; end: number | null }[];
  selectors: RtSelector[];
  /** GTFS-RT enum: Cause (1–13), Effect (1–11), SeverityLevel (1–4). */
  cause: number;
  effect: number;
  severity: number;
  header: Translation[];
  description: Translation[];
  url: Translation[];
}

const text = new TextDecoder();

/** Polja jedne poruke: broj polja → vrijednosti (varint kao number, ostalo kao bajtovi). */
type Fields = Map<number, (number | Uint8Array)[]>;

function readFields(bytes: Uint8Array): Fields {
  const fields: Fields = new Map();
  let pos = 0;

  const varint = (): number => {
    let result = 0;
    let shift = 0;
    for (;;) {
      if (pos >= bytes.length) throw new Error('GTFS-RT: neočekivani kraj podataka');
      const b = bytes[pos++]!;
      // Do 2^53 bez gubitka (dovoljno za vremena u sekundama); bez bitovnih operatora iznad 32 bita.
      result += (b & 0x7f) * 2 ** shift;
      if (b < 0x80) return result;
      shift += 7;
    }
  };

  while (pos < bytes.length) {
    const key = varint();
    const field = Math.floor(key / 8);
    const wire = key % 8;
    let value: number | Uint8Array;
    if (wire === 0) value = varint();
    else if (wire === 2) {
      const length = varint();
      value = bytes.subarray(pos, pos + length);
      pos += length;
    } else if (wire === 1) { pos += 8; continue; }
    else if (wire === 5) { pos += 4; continue; }
    else throw new Error(`GTFS-RT: nepoznat tip polja ${wire}`);
    const list = fields.get(field);
    if (list) list.push(value);
    else fields.set(field, [value]);
  }
  return fields;
}

const messages = (f: Fields, n: number) => (f.get(n) ?? []).filter((v): v is Uint8Array => v instanceof Uint8Array).map(readFields);
const message = (f: Fields, n: number) => messages(f, n)[0];
const string = (f: Fields | undefined, n: number) => {
  const v = f?.get(n)?.[0];
  return v instanceof Uint8Array ? text.decode(v) : null;
};
const number = (f: Fields | undefined, n: number) => {
  const v = f?.get(n)?.[0];
  return typeof v === 'number' ? v : null;
};

const translations = (f: Fields | undefined): Translation[] =>
  f ? messages(f, 1).map((t) => ({ text: string(t, 1) ?? '', language: string(t, 2) })) : [];

/** Obavijesti iz FeedMessagea; ostali entiteti (vožnje, vozila) se preskaču. */
export function decodeAlerts(bytes: Uint8Array): RtAlert[] {
  const feed = readFields(bytes);
  return messages(feed, 2).flatMap((entity) => {
    const alert = message(entity, 5);
    if (!alert || number(entity, 2) === 1) return [];
    // impact_period (3) je noviji naziv; active_period (1) još pišu svi.
    const periods = messages(alert, 3).length ? messages(alert, 3) : messages(alert, 1);
    return [{
      id: string(entity, 1) ?? '',
      periods: periods.map((p) => ({ start: number(p, 1), end: number(p, 2) })),
      selectors: messages(alert, 5).map((s) => ({
        agencyId: string(s, 1),
        routeId: string(s, 2),
        routeType: number(s, 3),
        stopId: string(s, 5),
        directionId: number(s, 6),
      })),
      cause: number(alert, 6) ?? 1,
      effect: number(alert, 7) ?? 8,
      severity: number(alert, 14) ?? 1,
      header: translations(message(alert, 10)),
      description: translations(message(alert, 11)),
      url: translations(message(alert, 8)),
    }];
  });
}
