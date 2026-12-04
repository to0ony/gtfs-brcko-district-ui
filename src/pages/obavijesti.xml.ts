import { city } from '../../city.config';
import idsJson from '../generated/gtfs-ids.json';
import { type Alert, currentAlerts, periodLabel } from '../lib/alerts';
import { decodeAlerts } from '../lib/gtfs-rt';
import type { GtfsIds } from '../lib/types';

/**
 * RSS obavijesti za putnike. Stranica je statična, pa feed nastaje kod builda
 * i pokazuje obavijesti (trenutne i zakazane) iz tog trenutka; stranice same
 * čitaju GTFS-RT u pregledniku i uvijek su svježije.
 */
const ids: GtfsIds = idsJson;

async function load(): Promise<Alert[]> {
  try {
    const res = await fetch(city.alertsUrl, { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return currentAlerts(decodeAlerts(new Uint8Array(await res.arrayBuffer())), ids, Date.now() / 1000, true);
  } catch (e) {
    console.warn(`RSS obavijesti: feed nedostupan (${(e as Error).message}), RSS je prazan.`);
    return [];
  }
}

const xml = (s: string) => s.replace(/[<>&'"]/g, (c) => `&#${c.charCodeAt(0)};`);

/** Stranica na koju obavijest vodi: linija, stanica ili početna. */
function linkOf(a: Alert): string {
  const stop = a.targets.find((t) => t.stop)?.stop;
  const path = a.lines.length === 1 ? `/linija/${a.lines[0]}` : stop ? `/stanica/${stop}` : '/';
  return new URL(path, city.siteUrl).href;
}

export async function GET() {
  const alerts = await load();
  const items = alerts.map((a) => {
    const when = periodLabel(a.start, a.end, city.timeZone);
    const lines = a.lines.map((l) => ids.lines[l]?.short ?? l);
    const body = [
      lines.length ? `${lines.length === 1 ? 'Linija' : 'Linije'} ${lines.join(', ')}` : null,
      when ? when.charAt(0).toUpperCase() + when.slice(1) : null,
      a.description,
      a.url,
    ].filter(Boolean).join('\n\n');
    return `    <item>
      <title>${xml(a.header)}</title>
      <link>${xml(linkOf(a))}</link>
      <guid isPermaLink="false">${xml(a.id)}</guid>
      ${a.start ? `<pubDate>${new Date(a.start * 1000).toUTCString()}</pubDate>` : ''}
      <category>${xml(a.severity)}</category>
      <description>${xml(body)}</description>
    </item>`;
  });
  const body = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${xml(`${city.siteName}: obavijesti za putnike`)}</title>
    <link>${xml(city.siteUrl)}</link>
    <atom:link href="${xml(new URL('/obavijesti.xml', city.siteUrl).href)}" rel="self" type="application/rss+xml" />
    <description>${xml(`Radovi, obilasci i izmjene u gradskom prijevozu: ${city.name}.`)}</description>
    <language>hr</language>
    <lastBuildDate>${new Date().toUTCString()}</lastBuildDate>
${items.join('\n')}
  </channel>
</rss>
`;
  return new Response(body, { headers: { 'Content-Type': 'application/rss+xml; charset=utf-8' } });
}
