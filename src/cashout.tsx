import { useState } from 'react';
import { encodeFunctionData, formatUnits } from 'viem';
import { autoCashoutContract, bookFor, readAutoCashoutRule, readCashoutQuote, supportsInPlay, TICKET_UNITS, type BookKind, type Leg } from './book-data';
import { useSlip } from './betslip';
import { readBookedSelections } from './booking';
import { useQuery } from './hooks';
import { stakeAmount } from './network';
import { navigate } from './routes';
import { Amount, ErrorBox, WalletGate, type Session } from './ui';

export function CashoutPanel({ id, book, legs, stake, potentialReturn, retired, partials, session, canEdit }: {
  id: bigint;
  book: BookKind;
  legs: readonly Leg[];
  stake: bigint;
  potentialReturn: bigint;
  retired: number;
  partials: number;
  session: Session;
  canEdit: boolean;
}) {
  const { startEdit } = useSlip();
  const [fraction, setFraction] = useState(TICKET_UNITS);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const quote = useQuery(`cashout-${book}-${id}-${fraction}`, () => readCashoutQuote(id, fraction, book), session.refresh + retry, supportsInPlay(book) ? 8000 : 20000);
  const [amount, units] = quote.data ?? [0n, 0];
  const canPartial = partials < (legs.length === 1 ? 10 : 5);
  const automation = autoCashoutContract(book);

  async function beginEdit() {
    if (!canEdit || !session.account || editing || amount === 0n) return;
    setError('');
    setEditing(true);
    try {
      const original = legs.map(leg => ({ fixtureId: String(leg.fixtureId), selection: leg.selection }));
      const picks = (await readBookedSelections(original, book, true)).filter(pick => session.now < pick.until);
      startEdit({ id, book, account: session.account, stake, potentialReturn }, picks);
      navigate('/');
    } catch {
      setError('The original selections could not be loaded. Try again.');
    } finally {
      setEditing(false);
    }
  }

  async function cashout() {
    if (amount === 0n || session.confirmed === undefined) return;
    const contract = bookFor(book);
    await session.send('Cash out ticket', contract.address, encodeFunctionData({
      abi: contract.abi, functionName: 'cashout', args: [id, fraction, units, amount, BigInt(session.now + 120)],
    }));
  }

  return <section className="cashout-panel" aria-label={`Cashout ticket ${id}`}>
    <div className="cashout-options">
      <label>Share to cash out <select value={fraction} onChange={event => setFraction(Number(event.target.value))}>
        <option value={TICKET_UNITS}>{retired ? 'All remaining' : 'Full ticket'}</option>
        {canPartial && [2500, 5000, 7500].map(value => <option key={value} value={value}>{value / 100}% of remaining</option>)}
      </select></label>
      <div><span>Cashout offer</span><strong>{amount > 0n ? <Amount value={amount} /> : quote.error || quote.data ? 'Unavailable' : 'Checking…'}</strong></div>
    </div>
    {quote.error ? <ErrorBox>Cashout quote could not be refreshed. <button className="link-button" onClick={() => setRetry(value => value + 1)}>Retry</button></ErrorBox>
      : !quote.data ? <p role="status">Checking current odds…</p>
      : amount === 0n ? <p>Cashout is unavailable for this share at the current odds or market status.</p> : null}
    {error && <ErrorBox>{error}</ErrorBox>}
    {!session.ready ? <WalletGate session={session} /> : <div className="cashout-actions">
      <button className="primary" disabled={amount === 0n || !!quote.error || session.busy || session.confirmed === undefined} onClick={cashout}>Confirm cashout</button>
      {canEdit && fraction === TICKET_UNITS && <button className="secondary" disabled={amount === 0n || !!quote.error || session.busy || editing} onClick={beginEdit}>{editing ? 'Loading selections…' : 'Edit bet'}</button>}
    </div>}
    {automation && <AutoCashout id={id} contract={automation} session={session} />}
  </section>;
}

type AutoContract = NonNullable<ReturnType<typeof autoCashoutContract>>;

function AutoCashout({ id, contract, session }: { id: bigint; contract: AutoContract; session: Session }) {
  const [retry, setRetry] = useState(0);
  const rule = useQuery(`auto-cashout-${contract.address}-${id}`, () => readAutoCashoutRule(id, contract), session.refresh + retry, 20000);
  return <section className="auto-cashout" aria-label="Auto Cashout">
    <h4>Auto Cashout</h4>
    {rule.error ? <ErrorBox>Couldn’t load the rule. <button className="link-button" onClick={() => setRetry(value => value + 1)}>Retry</button></ErrorBox> : null}
    {rule.data && <AutoCashoutForm key={String(rule.data[1])} id={id} contract={contract} session={session} rule={rule.data} />}
    {!rule.data && !rule.error && <p role="status">Checking the rule…</p>}
  </section>;
}

function AutoCashoutForm({ id, contract, session, rule }: {
  id: bigint; contract: AutoContract; session: Session; rule: Awaited<ReturnType<typeof readAutoCashoutRule>>;
}) {
  const [threshold, , atOrBelow] = rule;
  const [input, setInput] = useState(threshold ? formatUnits(threshold, 6) : '');
  const [below, setBelow] = useState(atOrBelow);
  const amount = stakeAmount(input);
  const unchanged = threshold === amount && atOrBelow === below;

  async function save(amount: bigint) {
    await session.send(amount ? 'Set Auto Cashout' : 'Remove Auto Cashout', contract.address, encodeFunctionData({
      abi: contract.abi, functionName: 'setAutoCashout', args: [id, amount, amount !== 0n && below],
    }));
  }

  return <>
    {threshold > 0n && <p role="status">Active · {atOrBelow ? 'At or below' : 'At or above'} <Amount value={threshold} /></p>}
    <p>Cash out the full remaining ticket when an available quote meets your threshold. If it already qualifies, the rule pays immediately.</p>
    <div className="cashout-options">
      <label>Trigger <select value={below ? 'below' : 'above'} onChange={event => setBelow(event.target.value === 'below')}>
        <option value="above">At or above</option><option value="below">At or below</option>
      </select></label>
      <label>Threshold in zUSDC <input className="amount-input" value={input} inputMode="decimal" placeholder="0.00" onChange={event => setInput(event.target.value)} /></label>
    </div>
    <div className="cashout-actions">
      <button className="secondary" disabled={!session.ready || session.busy || unchanged || amount < 10_000n} onClick={() => save(amount)}>{threshold ? 'Update rule' : 'Set rule'}</button>
      {threshold > 0n && <button className="link-button" disabled={!session.ready || session.busy} onClick={() => save(0n)}>Remove rule</button>}
    </div>
  </>;
}
