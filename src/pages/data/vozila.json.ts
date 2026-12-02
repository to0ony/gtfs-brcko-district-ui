import type { Pt } from '../../lib/clip';
import { getStop, lineRef, network } from '../../lib/network';
import { cumulative, stopsAlong, type VehicleData } from '../../lib/vehicles';

/** Vožnje s vremenom i položajem na trasi za svaku stanicu, za procjenu gdje je bus. */
export function GET() {
  const headsigns: string[] = [];
  const headsign = (name: string) => {
    const at = headsigns.indexOf(name);
    return at >= 0 ? at : headsigns.push(name) - 1;
  };
  const stops: string[] = [];
  const stopIndex = new Map<string, number>();
  const stop = (slug: string) => {
    let at = stopIndex.get(slug);
    if (at === undefined) {
      at = stops.push(getStop(slug).name) - 1;
      stopIndex.set(slug, at);
    }
    return at;
  };
  const shapes: Pt[][] = [];
  const shapeIndex = new Map<string, number>();
  const cums: number[][] = [];
  const shape = (key: string, pts: Pt[]) => {
    let at = shapeIndex.get(key);
    if (at === undefined) {
      at = shapes.push(pts) - 1;
      cums.push(cumulative(pts));
      shapeIndex.set(key, at);
    }
    return at;
  };

  const trips: VehicleData['trips'] = network.lines.flatMap((line, l) =>
    line.dirs.flatMap((dir) =>
      dir.trips.flatMap((t): VehicleData['trips'] => {
        const visits = t.times.flatMap((m, i) => {
          if (m === null) return [];
          const p = getStop(dir.stops[i]!.slug).poles[t.poles[i]!]!;
          return [{ m, at: [p.lon, p.lat] as Pt, stop: stop(dir.stops[i]!.slug) }];
        });
        if (visits.length < 2) return [];
        const pts = visits.map((v) => v.at);
        let s = -1;
        let along: number[] | null = null;
        if (t.shape !== null) {
          s = shape(`${line.slug}|${t.shape}`, line.shapes[t.shape]!);
          along = stopsAlong(shapes[s]!, cums[s]!, pts);
        }
        // Bez trase (ili kad stanice ne leže na njoj) bus ide ravno od stanice do stanice.
        if (!along) {
          s = shape(pts.map((p) => p.join()).join(';'), pts);
          along = cums[s]!.map(Math.round);
        }
        return [[l, s, t.svc, headsign(t.headsign), visits.flatMap((v, i) => [v.m, along[i]!]), visits.map((v) => v.stop)]];
      }),
    ),
  );
  return Response.json({ lines: network.lines.map(lineRef), headsigns, stops, shapes, trips } satisfies VehicleData);
}
