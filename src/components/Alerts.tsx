import { city } from '../../city.config';
import { type Alert, alertsAtStop, alertsForLine, periodLabel } from '../lib/alerts';
import { gtfsIds, useAlerts } from '../lib/client';
import { Badge } from './Badge';

interface Props {
  /** Stanica: obavijesti za nju, za linije koje tu staju (`lines`) i za cijelu mrežu. */
  stop?: string;
  lines?: string[];
  /** Linija: njezine obavijesti (bez stanice). */
  line?: string;
}

/**
 * Obavijesti za putnike iznad polazaka (tekst ostaje kako je napisan, bez
 * prebacivanja na ćirilicu i bez prevoditelja preglednika): naslov uvijek, a opis i poveznica na
 * klik. Iz GTFS-RT feeda u pregledniku; bez obavijesti ne prikazuje ništa.
 */
export default function Alerts({ stop, lines = [], line }: Props) {
  const all = useAlerts();
  const shown = stop ? alertsAtStop(all, stop, line ? [line] : lines) : line ? alertsForLine(all, line) : all;
  return <AlertList alerts={shown} />;
}

/** Popis obavijesti; prazan ne prikazuje ništa. */
export function AlertList({ alerts: shown }: { alerts: Alert[] }) {
  if (!shown.length) return null;
  return (
    <ul class="alerts" aria-label="Obavijesti">
      {shown.map((a) => <AlertItem key={a.id} alert={a} />)}
    </ul>
  );
}

function AlertItem({ alert }: { alert: Alert }) {
  const when = periodLabel(alert.start, alert.end, city.timeZone);
  const head = (
    <>
      <AlertIcon />
      <span class="alert-main">
        <span class="alert-title notranslate">{alert.header}</span>
        {alert.lines.length > 0 && (
          <span class="alert-lines">
            {alert.lines.map((slug) => gtfsIds.lines[slug]).filter(Boolean).map((l) => <Badge key={l!.slug} line={l!} />)}
          </span>
        )}
        {when && <span class="alert-when">{when}</span>}
      </span>
    </>
  );
  const more = alert.description || alert.url;
  return (
    <li class={`alert alert-${alert.severity}`}>
      {more ? (
        <details>
          <summary>{head}</summary>
          <div class="alert-more">
            {alert.description && <p class="notranslate">{alert.description}</p>}
            {alert.url && <a href={alert.url} target="_blank" rel="noopener">Više informacija</a>}
          </div>
        </details>
      ) : (
        <div class="alert-head">{head}</div>
      )}
    </li>
  );
}

/** Trokut upozorenja; boja dolazi iz roditelja (currentColor). */
export function AlertIcon({ label }: { label?: string }) {
  return (
    <svg class="alert-icon" viewBox="0 0 24 24" width="18" height="18" role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : 'true'}>
      {label && <title>{label}</title>}
      <path d="M12 3.5 22 20.5H2z" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linejoin="round" />
      <path d="M12 10v4.5" stroke="#fff" stroke-width="2.2" stroke-linecap="round" />
      <circle cx="12" cy="17.4" r="1.25" fill="#fff" />
    </svg>
  );
}
