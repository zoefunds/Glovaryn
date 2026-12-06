import { useState } from 'react';
import { encodeFunctionData } from 'viem';
import { readCashoutQuote, sportsbook, TICKET_UNITS, type Leg } from './book-data';
import { useSlip } from './betslip';
import { readBookedSelections } from './booking';
import { useQuery } from './hooks';
import { Amount, ErrorBox, WalletGate, type Session } from './ui';

export function CashoutPanel({ id, legs, stake, potentialReturn, retired, partials, session }: {
  id: bigint;
  legs: readonly Leg[];
  stake: bigint;
  potentialReturn: bigint;
  retired: number;
  partials: number;
  session: Session;
}) {
  const { startEdit } = useSlip();
  const [fraction, setFraction] = useState(TICKET_UNITS);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const quote = useQuery(`cashout-${id}-${fraction}`, () => readCashoutQuote(id, fraction), session.refresh + retry, 20000);
  const [amount, units] = quote.data ?? [0n, 0];
  const canPartial = partials < (legs.length === 1 ? 10 : 5);

  async function beginEdit() {
    if (!session.account || editing || amount === 0n) return;
    setError('');
    setEditing(true);
    try {
      const original = legs.map(leg => ({ fixtureId: String(leg.fixtureId), selection: leg.selection }));
      const picks = (await readBookedSelections(original)).filter(pick => session.now < pick.kickoff - 300);
      startEdit({ id, account: session.account, stake, potentialReturn }, picks);
      window.location.hash = '/';
    } catch {
      setError('The original selections could not be loaded. Try again.');
    } finally {
      setEditing(false);
    }
  }

  async function cashout() {
    if (amount === 0n || session.confirmed === undefined) return;
    await session.send('Cash out ticket', sportsbook.address, encodeFunctionData({
      abi: sportsbook.abi, functionName: 'cashout', args: [id, fraction, units, amount, BigInt(session.now + 120)],
    }));
  }

  return <section className="cashout-panel" aria-label={`Cashout ticket ${id}`}>
    <div className="cashout-options">
      <label>Share to cash out <select value={fraction} onChange={event => setFraction(Number(event.target.value))}>
        <option value={TICKET_UNITS}>{retired ? 'All remaining' : 'Full ticket'}</option>
        {canPartial && [2500, 5000, 7500].map(value => <option key={value} value={value}>{value / 100}% of remaining</option>)}
      </select></label>
      <div><span>Cashout offer</span><strong>{amount > 0n ? <Amount value={amount} /> : '—'}</strong></div>
    </div>
    {quote.error ? <ErrorBox>Cashout quote could not be refreshed. <button className="link-button" onClick={() => setRetry(value => value + 1)}>Retry</button></ErrorBox>
      : !quote.data ? <p role="status">Checking current odds…</p>
      : amount === 0n ? <p>Cashout is unavailable for this share at the current odds or market status.</p> : null}
    {error && <ErrorBox>{error}</ErrorBox>}
    {!session.ready ? <WalletGate session={session} /> : <div className="cashout-actions">
      <button className="primary" disabled={amount === 0n || !!quote.error || session.busy || session.confirmed === undefined} onClick={cashout}>Confirm cashout</button>
      {fraction === TICKET_UNITS && <button className="secondary" disabled={amount === 0n || !!quote.error || session.busy || editing} onClick={beginEdit}>{editing ? 'Loading selections…' : 'Edit bet'}</button>}
    </div>}
  </section>;
}
