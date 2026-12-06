import { useState } from 'react';
import { ArrowDownRight, ArrowRight, ArrowUpRight, Layers3, ShieldCheck } from 'lucide-react';
import { encodeFunctionData, formatUnits } from 'viem';
import { useQuery } from './hooks';
import { readLegacyFunds, readPosition } from './data';
import { legacyToken, stakeAmount, total } from './network';
import { offerPhase, sportsHub, type Fixture, type Market } from './sports-data';
import { Amount, BrandMark, ErrorBox, PoolBar, State, WalletGate, type Session } from './ui';

export function BetTicket({ market, fixture, session, title }: {
  market: Market; fixture: Fixture; session: Session; title: string;
}) {
  const [yes, setYes] = useState(true);
  const [input, setInput] = useState('');
  const [review, setReview] = useState(false);
  const query = useQuery(`position-${market.id}-${session.account}`, () => readPosition(market.id, session.account), session.refresh, 15000);
  const position = query.data;
  const status = offerPhase(market, fixture, session.now);
  const funds = useQuery(`pool-funds-${session.account}-${status}`, () => session.account && status === 'Open'
    ? readLegacyFunds(session.account, sportsHub.address) : Promise.resolve(undefined), session.refresh);
  const amount = stakeAmount(input);
  const available = funds.data?.balance;
  const sufficient = available !== undefined && amount <= available;
  const approvalNeeded = funds.data !== undefined && amount > funds.data.allowance;
  const gasEmpty = session.balance?.gas === 0n;
  const label = yes ? 'YES' : 'NO';
  const sidePool = (yes ? market.yes : market.no) + amount;
  const estimate = amount ? (total(market) + amount) * amount / sidePool : 0n;
  const entryReady = session.confirmed !== undefined && session.confirmed < Number(market.closes) && sufficient && amount >= 1000000n && !gasEmpty;
  const edit = (value: string) => { setInput(value); setReview(false); };
  const act = async () => {
    const worked = await session.send(approvalNeeded ? 'Approve zUSDC' : `Place ${label} bet`,
      approvalNeeded ? legacyToken.address : sportsHub.address,
      approvalNeeded
        ? encodeFunctionData({ abi: legacyToken.abi, functionName: 'approve', args: [sportsHub.address, amount] })
        : encodeFunctionData({ abi: sportsHub.abi, functionName: 'stake', args: [market.id, yes, amount] }));
    if (worked) {
      setReview(false);
      if (!approvalNeeded) setInput('');
    }
  };
  const apply = () => session.send('Apply fixture result', sportsHub.address,
    encodeFunctionData({ abi: sportsHub.abi, functionName: 'applyResult', args: [market.id] }));
  const redeem = () => session.send('Redeem payout', sportsHub.address,
    encodeFunctionData({ abi: sportsHub.abi, functionName: 'redeem', args: [market.id] }));

  return <aside className="panel ticket" id="bet-ticket">
    <div className="ticket-top"><div className="section-label"><BrandMark /> Bet slip</div><State status={status} /></div>
    <h2>{title}</h2>
    <PoolBar market={market} />
    <div className="ticket-pools"><span>YES <Amount value={market.yes} /></span><span>NO <Amount value={market.no} /></span></div>
    {query.error ? <ErrorBox>Couldn’t load your stakes.</ErrorBox> : null}
    {position && position.yes + position.no > 0n && <div className="your-position"><strong>Your stakes</strong><span>YES <Amount value={position.yes} /></span><span>NO <Amount value={position.no} /></span></div>}
    {status === 'Open' && <>
      <div className="trade-sides"><button className={yes ? 'yes chosen' : 'yes'} aria-pressed={yes} onClick={() => { setYes(true); setReview(false); }}><ArrowUpRight size={18} /> YES</button><button className={!yes ? 'no chosen' : 'no'} aria-pressed={!yes} onClick={() => { setYes(false); setReview(false); }}><ArrowDownRight size={18} /> NO</button></div>
      <label className="amount-label" htmlFor="stake">Stake amount <span>{available === undefined ? 'zUSDC' : <>Balance <Amount value={available} /></>}</span></label>
      <input id="stake" className="amount-input" inputMode="decimal" placeholder="0.00" value={input} onChange={event => edit(event.target.value)} />
      <div className="quick-amounts">{[25, 50, 100].map(value => <button key={value} onClick={() => edit(String(value))}>{value}</button>)}<button disabled={available === undefined} onClick={() => edit(formatUnits(available ?? 0n, 6))}>Max</button></div>
      <dl className="data-list"><div><dt>Estimated payout if correct</dt><dd><Amount value={estimate} /></dd></div><div><dt>Estimated profit if correct</dt><dd><Amount value={estimate - amount} /></dd></div><div><dt>Pool fee</dt><dd>0%</dd></div></dl>
      <p className="muted">Payout estimates move with the pool until staking closes.</p>
      {input && amount < 1000000n ? <p className="muted">Enter at least 1 zUSDC with up to six decimal places.</p> : null}
      {available !== undefined && amount > available && <p className="muted">Insufficient zUSDC. <a href="#/faucet">Get test funds</a></p>}
      {gasEmpty && <p className="muted">This wallet needs zkLTC for gas.</p>}
      {!session.ready ? <WalletGate session={session} /> : review ? <div className="review">
        <p>{approvalNeeded ? <>Authorize exactly <Amount value={amount} /> for staking. You’ll then review the bet.</> : <>Confirm <Amount value={amount} /> on {label} for this selection.</>}</p>
        <button className="primary full" disabled={!entryReady || session.busy} onClick={act}>{approvalNeeded ? 'Approve in wallet' : 'Place bet in wallet'} <ArrowRight size={17} /></button>
        <button className="link-button" onClick={() => setReview(false)}>Edit amount</button>
      </div> : <button className="primary full" disabled={!entryReady || session.busy} onClick={() => setReview(true)}>{approvalNeeded ? 'Review approval' : `Review ${label} bet`} <ArrowRight size={17} /></button>}
    </>}
    {status !== 'Open' && <>
      {position && position.claimable > 0n ? <p>Available to redeem <strong><Amount value={position.claimable} /></strong></p>
        : position?.claimed ? <p>Redeemed <strong><Amount value={position.redeemed} /></strong></p>
        : status === 'Result ready' ? <p>The fixture is certified. Apply its result to this pool to enable payouts.</p>
        : status === 'Refund available' ? <p>The settlement deadline passed. Apply the refund to this pool.</p>
        : <p>{market.outcome ? 'No payout is available for this wallet.' : 'This pool is closed. Follow the match score in Settlement.'}</p>}
      {!session.ready ? <WalletGate session={session} />
        : position && position.claimable > 0n ? <button className="primary full" disabled={session.busy} onClick={redeem}>Redeem <ArrowRight size={17} /></button>
        : ['Result ready', 'Refund available'].includes(status) ? <button className="primary full" disabled={session.busy} onClick={apply}>Apply {status === 'Refund available' ? 'refund' : 'result'} <ArrowRight size={17} /></button> : null}
    </>}
    <div className="ticket-footer"><ShieldCheck size={15} /> zUSDC on LitVM · GenLayer settlement</div>
  </aside>;
}
