import { useState } from 'react';
import { Activity, ChevronDown, ExternalLink } from 'lucide-react';
import { decimalOdds, readPriceHistory, type BookKind, type PriceCursor } from './book-data';
import { useQuery } from './hooks';
import { dateLabel, explorer } from './network';
import { ErrorBox } from './ui';

export function OddsHistory({ id, book }: { id: bigint; book: BookKind }) {
  const [started, setStarted] = useState(false);
  return <details className="panel odds-history" onToggle={event => { if (event.currentTarget.open) setStarted(true); }}>
    <summary><Activity size={17} /> Odds history <ChevronDown size={17} /></summary>
    {started && <PublishedOdds id={id} book={book} />}
  </details>;
}

function PublishedOdds({ id, book }: { id: bigint; book: BookKind }) {
  const [pages, setPages] = useState<PriceCursor[]>([]);
  const [retry, setRetry] = useState(0);
  const cursor = pages.at(-1);
  const query = useQuery(`price-history-${book}-${id}-${cursor?.block}-${cursor?.logIndex}`, () => readPriceHistory(id, book, cursor), retry);
  const { data, error } = query;

  return <div className="odds-history-content">
    {error ? <ErrorBox>Couldn’t load the published odds. <button className="link-button" onClick={() => setRetry(value => value + 1)}>Retry</button></ErrorBox>
      : !data ? <p role="status">Loading published odds…</p>
      : !data.rows.length ? <p>No odds were published in this part of the LitVM history.</p>
      : <table aria-label="Published full-time result odds">
        <thead><tr><th scope="col">Published on LitVM</th><th scope="col">Home</th><th scope="col">Draw</th><th scope="col">Away</th></tr></thead>
        <tbody>{data.rows.map(row => <tr key={row.hash}>
          <th scope="row"><a href={`${explorer}/tx/${row.hash}`} target="_blank" rel="noreferrer">{dateLabel(row.timestamp)} <ExternalLink size={12} /></a>
            <small>{row.live ? 'In-play' : 'Pre-match'}</small></th>
          {row.odds.map((price, index) => <td key={index}>{price ? decimalOdds(price) : 'N/A'}</td>)}
        </tr>)}</tbody>
      </table>}
    {(data?.next || pages.length > 0) && <div className="odds-history-controls">
      <button type="button" className="secondary" disabled={!pages.length} onClick={() => setPages(previous => previous.slice(0, -1))}>Newer</button>
      <button type="button" className="secondary" disabled={!data?.next} onClick={() => {
        const next = data?.next;
        if (next) setPages(previous => [...previous, next]);
      }}>Older</button>
    </div>}
  </div>;
}
