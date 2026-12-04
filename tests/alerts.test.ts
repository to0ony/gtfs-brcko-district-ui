import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { alertForDeparture, alertForStopOnLine, alertsAtStop, alertsForLine, alertsForRide, currentAlerts, periodLabel } from '../src/lib/alerts.ts';
import { decodeAlerts, type RtAlert } from '../src/lib/gtfs-rt.ts';
import type { GtfsIds } from '../src/lib/types.ts';

// Stvarni feed iz Terminusa: linija 6 ne staje na Š. Hanu i Krajnovićima (oba stajališta), od 4. 12. 2026.
const feed = decodeAlerts(readFileSync(new URL('./fixtures/alerts.pb', import.meta.url)));
const ids: GtfsIds = {
  routes: { 6: '6', 9: '9' },
  stops: { 's-han': 's-han', krajnovici: 'krajnovici', 'krajnovici-2': 'krajnovici', trg: 'trg' },
  lines: {},
};
const now = Date.parse('2026-12-05T10:00:00Z') / 1000;

test('čita obavijest iz protobufa', () => {
  assert.equal(feed.length, 1);
  const [a] = feed;
  assert.equal(a!.header[0]!.language, 'hr');
  assert.match(a!.header[0]!.text, /^Linija 6 ne staje/);
  assert.deepEqual(a!.selectors.map((s) => [s.routeId, s.stopId]), [['6', 's-han'], ['6', 'krajnovici'], ['6', 'krajnovici-2']]);
  assert.deepEqual([a!.cause, a!.effect, a!.severity], [2, 4, 3]);
  assert.equal(a!.periods[0]!.end, null);
});

test('vrijedi od početka, ne prije', () => {
  assert.equal(currentAlerts(feed, ids, now).length, 1);
  assert.equal(currentAlerts(feed, ids, feed[0]!.periods[0]!.start! - 1).length, 0);
});

const rt = (id: string, severity: number, selectors: Partial<RtAlert['selectors'][number]>[]): RtAlert => ({
  id, periods: [{ start: 0, end: null }], cause: 1, effect: 4, severity,
  header: [{ text: id, language: 'hr' }], description: [], url: [],
  selectors: selectors.map((s) => ({ agencyId: null, routeId: null, routeType: null, stopId: null, directionId: null, ...s })),
});

test('obavijesti po stanici, liniji i polasku', () => {
  const alerts = currentAlerts([
    rt('skip', 3, [{ routeId: '6', stopId: 's-han' }]),
    rt('line9', 4, [{ routeId: '9' }]),
    rt('network', 2, [{ agencyId: 'a' }]),
    rt('closed', 3, [{ stopId: 'trg' }]),
    rt('unknown', 3, [{ routeId: 'nema' }]),
  ], ids, now);
  const names = (list: { id: string }[]) => list.map((a) => a.id);

  assert.deepEqual(names(alerts), ['line9', 'skip', 'closed', 'network']);
  assert.deepEqual(names(alertsAtStop(alerts, 's-han', ['6', '9'])), ['line9', 'skip', 'network']);
  assert.deepEqual(names(alertsAtStop(alerts, 's-han', ['9'])), ['line9', 'network']);
  // Na drugoj stanici linije 6 vidi se da linija ne staje na Š. Hanu.
  assert.deepEqual(names(alertsAtStop(alerts, 'trg', ['6'])), ['skip', 'closed', 'network']);
  assert.deepEqual(names(alertsAtStop(alerts, 'trg', [])), ['closed', 'network']);
  assert.deepEqual(names(alertsForLine(alerts, '6')), ['skip']);
  assert.equal(alertForDeparture(alerts, '6', 's-han')?.id, 'skip');
  assert.equal(alertForDeparture(alerts, '6', 'trg')?.id, 'skip');
  assert.equal(alertForDeparture(alerts, '7', 'trg'), undefined);
  assert.equal(alertForStopOnLine(alerts, '6', 's-han')?.id, 'skip');
  assert.equal(alertForStopOnLine(alerts, '9', 's-han'), undefined);
  assert.equal(alertForStopOnLine(alerts, '9', 'trg')?.id, 'closed');
  // Vožnja linijom 6 preko Š. Hana ga vidi, ona koja ga ne prolazi ne.
  assert.deepEqual(names(alertsForRide(alerts, '6', ['bolnica', 's-han'])), ['skip', 'network']);
  assert.deepEqual(names(alertsForRide(alerts, '6', ['bolnica', 'centar'])), ['network']);
  assert.deepEqual(names(alertsForRide(alerts, '9', ['trg'])), ['line9', 'closed', 'network']);
});

test('razdoblje u zoni grada', () => {
  const start = Date.parse('2026-12-04T18:53:00Z') / 1000;
  assert.equal(periodLabel(start, null, 'Europe/Sarajevo'), 'od 4. 12. 2026. u 19:53 do daljnjega');
});
