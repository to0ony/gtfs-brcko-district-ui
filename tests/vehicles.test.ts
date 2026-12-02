import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { Pt } from '../src/lib/clip.ts';
import type { Calendar, Network } from '../src/lib/types.ts';
import { bearing, busCount, cumulative, pointAt, stopsAlong, vehiclesAt, type VehicleData } from '../src/lib/vehicles.ts';

const road: Pt[] = [[18.8, 44.8], [18.8, 44.81], [18.81, 44.81]];
const cum = cumulative(road);

test('točka na trasi i smjer', () => {
  const half = pointAt(road, cum, cum[1]! / 2);
  assert.ok(Math.abs(half.at[1] - 44.805) < 1e-9);
  assert.ok(Math.abs(half.bearing) < 1e-6); // sjever
  const east = pointAt(road, cum, cum[1]! + 10);
  assert.ok(Math.abs(east.bearing - 90) < 1e-6);
  assert.deepEqual(pointAt(road, cum, cum.at(-1)! + 100).at, road.at(-1));
  assert.ok(Math.abs(bearing([0, 1], [0, 0]) - 180) < 1e-9);
});

test('stanice na trasi idu redom; daleko od trase nema pogotka', () => {
  const along = stopsAlong(road, cum, [[18.8001, 44.8], [18.8001, 44.81], [18.81, 44.8101]])!;
  assert.ok(along[0]! < along[1]! && along[1]! < along[2]!);
  assert.equal(stopsAlong(road, cum, [[19.5, 45], [19.6, 45]]), null);
});

const cal: Calendar = { start: '2026-01-01', end: '2026-12-31', days: [], weekday: [1, 1, 1, 1, 1, 1, 1], labels: ['Svaki dan'] };
const line = { slug: '1', short: '1', color: '#C53F3E', text: '#ffffff' };
const data: VehicleData = {
  lines: [line],
  headsigns: ['Bolnica'],
  stops: ['A', 'B', 'C'],
  shapes: [road],
  trips: [
    [0, 0, 0, 0, [600, 0, 610, Math.round(cum[1]!), 620, Math.round(cum[2]!)], [0, 1, 2]],
    [0, 0, 0, 0, [1430, 0, 1450, Math.round(cum[2]!)], [0, 2]],
  ],
};
cal.days = Array(365).fill(1);

test('bus između dvije stanice je razmjerno vremenu', () => {
  const [bus, ...rest] = vehiclesAt(data, cal, '2026-06-01', 605);
  assert.equal(rest.length, 0);
  assert.equal(bus!.trip, 0);
  assert.equal(bus!.leg, 0);
  assert.equal(vehiclesAt(data, cal, '2026-06-01', 610)[0]!.leg, 1);
  assert.equal(vehiclesAt(data, cal, '2026-06-01', 619)[0]!.leg, 1);
  assert.ok(Math.abs(bus!.at[1] - 44.805) < 1e-4);
  assert.equal(vehiclesAt(data, cal, '2026-06-01', 599).length, 0);
  assert.equal(vehiclesAt(data, cal, '2026-06-01', 620.5).length, 0);
});

test('jučerašnja vožnja iza ponoći', () => {
  const list = vehiclesAt(data, cal, '2026-06-02', 5);
  assert.deepEqual(list.map((v) => v.trip), [1]);
});

test('broj buseva', () => {
  assert.deepEqual([1, 2, 4, 5, 11, 12, 21, 22, 25].map(busCount),
    ['1 bus', '2 busa', '4 busa', '5 buseva', '11 buseva', '12 buseva', '21 bus', '22 busa', '25 buseva']);
});

test('vožnje iz feeda leže na svojoj trasi', () => {
  const net = JSON.parse(readFileSync('src/generated/network.json', 'utf8')) as Network;
  const pole = new Map(net.stops.map((s) => [s.slug, s.poles]));
  const off: string[] = [];
  for (const l of net.lines) {
    for (const d of l.dirs) {
      for (const t of d.trips) {
        if (t.shape === null) continue;
        const pts = t.times.flatMap((m, i) => {
          const p = m === null ? null : pole.get(d.stops[i]!.slug)![t.poles[i]!]!;
          return p ? [[p.lon, p.lat] as Pt] : [];
        });
        const shape = l.shapes[t.shape]!;
        if (!stopsAlong(shape, cumulative(shape), pts)) off.push(`${l.short}/${d.id}/${pts.length}`);
      }
    }
  }
  // Trasa jedne vožnje linije 2 (od Ulickog puta) ne ide do Grbavice škole; taj bus ide ravno od stanice do stanice.
  assert.deepEqual(off, ['2/1/9']);
});
