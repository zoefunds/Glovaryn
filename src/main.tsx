import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowRight, CircleAlert, CircleCheck, Droplets, ExternalLink, LoaderCircle, Wallet, X } from 'lucide-react';
import { encodeFunctionData, formatUnits, type Hash } from 'viem';
import { useChainTime, useQuery, useWallet } from './hooks';
import * as net from './network';
import { readBalance, readTokenFunds, readPortfolio, studioExplorer } from './data';
import { Amount, BrandMark, Empty, ErrorBox, Loading, State, WalletGate, type Session, type Send } from './ui';
import { offerPhase, sportsHub, sportsResolver } from './sports-data';
import { FixturePage, SportsBoard } from './sports';
import { BookSlip, SlipButton, SlipProvider, useSlip } from './betslip';
import { BookPortfolio } from './book-portfolio';
import { BookingPage } from './booking';
import { bookHistoryPath, bookKinds, earlierSportsbook, inPlaySportsbook, sportsbook, type BookKind } from './book-data';
import './style.css';

type Tx = { label: string; phase: 'signature' | 'pending' | 'confirmed' | 'error'; hash?: Hash; message?: string };

function Brand() {
  return <a className="brand" href="#/" aria-label="Glovaryn home"><BrandMark /><span>Glovaryn</span></a>;
}

function App() {
  const [route, setRoute] = useState(window.location.hash.replace(/^#/, '') || '/');
  const { setOpen } = useSlip();
  useEffect(() => {
    const change = () => {
      const next = window.location.hash.replace(/^#/, '') || '/';
      if (next === '/portfolio' || next.startsWith('/portfolio/') || next === '/faucet') setOpen(false);
      setRoute(next);
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', change);
    return () => window.removeEventListener('hashchange', change);
  }, [setOpen]);
  const { wallet, provider, connect, error } = useWallet();
  const { estimated: now, confirmed } = useChainTime();
  const [refresh, setRefresh] = useState(0);
  const balance = useQuery(`balance-${wallet.account}`, () => readBalance(wallet.account), refresh, 15000);
  const [tx, setTx] = useState<Tx>();
  const [walletError, setWalletError] = useState('');
  const transactionInFlight = useRef(false);
  const busy = tx?.phase === 'signature' || tx?.phase === 'pending';
  const account = wallet.account;
  const ready = account !== undefined && wallet.chainId === net.chain.id;
  const walletAction = async () => {
    setWalletError('');
    if (!provider || !account) return connect();
    if (!ready) {
      try { await net.switchNetwork(provider); }
      catch (cause) { setWalletError(net.errorMessage(cause)); }
    }
  };
  const send: Send = async (label, target, data) => {
    if (!provider || !account || !ready || transactionInFlight.current) return false;
    transactionInFlight.current = true;
    let hash: Hash | undefined;
    setTx({ label, phase: 'signature' });
    try {
      const client = net.createWallet(provider);
      const [selectedChain, available] = await Promise.all([client.getChainId(), client.getAddresses()]);
      if (selectedChain !== net.chain.id || !available.some(address => address.toLowerCase() === account.toLowerCase())) {
        throw new Error('The wallet or network changed. Reconnect and try again.');
      }
      await net.rpcClient.call({ account, to: target, data });
      hash = await client.sendTransaction({ account, to: target, data });
      setTx({ label, phase: 'pending', hash });
      const receipt = await net.rpcClient.waitForTransactionReceipt({ hash, timeout: 120000 });
      if (receipt.status !== 'success') throw new Error('The transaction reverted on LitVM.');
      setTx({ label, phase: 'confirmed', hash });
      setRefresh(value => value + 1);
      return true;
    } catch (cause) {
      setTx({ label, phase: 'error', hash, message: net.errorMessage(cause) });
      setRefresh(value => value + 1);
      return false;
    } finally {
      transactionInFlight.current = false;
    }
  };
  const session: Session = {
    account, ready, balance: balance.data, send, busy, walletAction, refresh, now, confirmed,
  };
  const match = /^\/sports\/([1-9]\d{0,76})(?:\/([1-9]\d{0,76}))?$/.exec(route);
  const booking = route.startsWith('/booking/') ? route.slice('/booking/'.length) : undefined;
  const portfolioBook = inPlaySportsbook && route === '/portfolio/live' ? 'live' : bookKinds.find(kind => bookHistoryPath(kind) === route);
  const previousBook = earlierSportsbook ?? (inPlaySportsbook ? sportsbook : undefined);
  return <>
    <header className="topbar"><div className="top-inner">
      <Brand />
      <nav aria-label="Primary">
        <a href="#/" aria-current={route === '/' || match ? 'page' : undefined}>Sports</a>
        <a href="#/portfolio" aria-current={portfolioBook ? 'page' : undefined}>My bets</a>
        <a href="#/faucet" aria-current={route === '/faucet' ? 'page' : undefined}>Faucet</a>
      </nav>
      <div className="header-actions"><SlipButton />
        <span className="network"><i /> LiteForge <b>TESTNET</b></span>
        {ready ? <a href="#/portfolio" className="wallet-button"><Wallet size={15} /><span>{account!.slice(0, 6)}…{account!.slice(-4)}</span></a>
          : <button className="wallet-button" onClick={walletAction}><Wallet size={15} /><span>{account ? 'Switch to LitVM' : 'Connect wallet'}</span></button>}
      </div>
    </div></header>
    <div className="shell page-layout"><main className="page-main">
      {(walletError || error) && <ErrorBox>{walletError || error}</ErrorBox>}
      {balance.error && account ? <ErrorBox>{net.errorMessage(balance.error)}</ErrorBox> : null}
      {route === '/' ? <SportsBoard session={session} />
        : portfolioBook ? <Portfolio session={session} initialBook={portfolioBook} />
        : route === '/faucet' ? <Faucet session={session} />
        : booking !== undefined ? <BookingPage code={booking} session={session} />
        : match ? <FixturePage id={BigInt(match[1])} selected={match[2] ? BigInt(match[2]) : undefined} session={session} />
        : <Empty title="Page unavailable"><a className="text-link" href="#/">Browse fixtures <ArrowRight size={15} /></a></Empty>}
    </main>
    <BookSlip session={session} /></div>
    <footer className="footer"><div><Brand /><span>Testnet football sportsbook</span></div><a href={`${net.explorer}/address/${(inPlaySportsbook ?? sportsbook).address}`} target="_blank" rel="noreferrer">Sportsbook contract <ExternalLink size={12} /></a>{previousBook && <a href={`${net.explorer}/address/${previousBook.address}`} target="_blank" rel="noreferrer">Earlier sportsbook <ExternalLink size={12} /></a>}<a href={`${studioExplorer}/address/${sportsResolver}`} target="_blank" rel="noreferrer">GenLayer resolver <ExternalLink size={12} /></a></footer>
    {tx && <aside className={`toast ${tx.phase}`} role={tx.phase === 'error' ? 'alert' : 'status'}>
      {busy ? <LoaderCircle className="spin" size={23} /> : tx.phase === 'error' ? <CircleAlert size={23} /> : <CircleCheck size={23} />}
      <div><strong>{tx.label}</strong><p>{tx.phase === 'signature' ? 'Review the request in your wallet.' : tx.phase === 'pending' ? 'Submitted to LitVM. Waiting for confirmation.' : tx.phase === 'confirmed' ? 'Confirmed on LitVM.' : tx.message}</p>
        {tx.hash && <a href={`${net.explorer}/tx/${tx.hash}`} target="_blank" rel="noreferrer">View transaction <ExternalLink size={12} /></a>}
      </div>
      {!busy && <button className="icon-button" aria-label="Close notification" onClick={() => setTx(undefined)}><X size={18} /></button>}
    </aside>}
  </>;
}

function Faucet({ session }: { session: Session }) {
  const readyAt = Number(session.balance?.available ?? 0n);
  const eligible = session.confirmed !== undefined && session.confirmed >= readyAt && Boolean(session.balance);
  return <div className="utility">
    <div className="page-intro"><span className="section-label"><BrandMark /> Test funds</span><h1>zUSDC faucet</h1><p>Claim test zUSDC to take positions on LiteForge. Each wallet can claim once every 72 hours.</p></div>
    <section className="panel faucet-panel">
      <div className="faucet-amount"><span className="faucet-coin"><Droplets size={34} /></span><div><p>Per claim</p><strong>1,000 <small>zUSDC</small></strong></div></div>
      <dl className="data-list"><div><dt>Wallet balance</dt><dd>{session.balance ? <Amount value={session.balance.balance} /> : 'Unavailable'}</dd></div><div><dt>Eligibility</dt><dd>{!session.account ? 'Connect wallet' : !session.balance ? 'Checking' : eligible ? 'Available now' : readyAt > session.now ? net.duration(readyAt - session.now) : 'Awaiting chain confirmation'}</dd></div></dl>
      {!session.ready ? <WalletGate session={session} /> : <button className="primary full" disabled={!eligible || session.busy || session.balance?.gas === 0n} onClick={() => session.send('Claim zUSDC', net.token.address, encodeFunctionData({ abi: net.token.abi, functionName: 'claim' }))}>Claim 1,000 zUSDC <ArrowRight size={17} /></button>}
      <p className="muted">Transactions use zkLTC for gas. <a href="https://faucet.testnet.liteforge.zeeve.net/" target="_blank" rel="noreferrer">Get zkLTC <ExternalLink size={12} /></a></p>
      <a className="text-link" href={`${net.explorer}/address/${net.token.address}`} target="_blank" rel="noreferrer">Current zUSDC contract <ExternalLink size={12} /></a>
    </section>
    {net.conversionAvailable && session.account && <LegacyExchange key={session.account} session={session} />}
  </div>;
}

function LegacyExchange({ session }: { session: Session }) {
  const query = useQuery(`conversion-${session.account}`, () => session.account ? readTokenFunds(session.account, net.token.address, net.legacyToken.address) : Promise.resolve(undefined), session.refresh);
  const [input, setInput] = useState('');
  const funds = query.data;
  if (!funds?.balance) return null;
  const value = net.stakeAmount(input);
  const approve = value > funds.allowance;

  async function convert() {
    const data = approve
      ? encodeFunctionData({ abi: net.legacyToken.abi, functionName: 'approve', args: [net.token.address, value] })
      : encodeFunctionData({ abi: net.token.abi, functionName: 'convertLegacy', args: [value] });
    const confirmed = await session.send(approve ? 'Approve earlier zUSDC' : 'Convert earlier zUSDC', approve ? net.legacyToken.address : net.token.address, data);
    if (confirmed && !approve) setInput('');
  }

  return <section className="panel form-panel legacy-exchange"><h2>Convert earlier zUSDC</h2>
    <p>Exchange your earlier zUSDC 1:1 for the current betting token. The exchange is one-way.</p>
    <label htmlFor="legacy-amount">Amount to convert<input id="legacy-amount" className="amount-input" inputMode="decimal" placeholder="0.00" value={input} onChange={event => setInput(event.target.value)} /></label>
    <button type="button" className="link-button" onClick={() => setInput(formatUnits(funds.balance, 6))}>Use full balance · <Amount value={funds.balance} /></button>
    {!session.ready ? <WalletGate session={session} /> : <button className="primary full" disabled={value <= 0n || value > funds.balance || session.busy} onClick={convert}>
      {approve ? 'Approve earlier zUSDC' : 'Convert zUSDC'}
    </button>}
  </section>;
}

function Portfolio({ session, initialBook }: { session: Session; initialBook: BookKind }) {
  const query = useQuery(`portfolio-${session.account}`, () => readPortfolio(session.account), session.refresh, 30000);
  const [filter, setFilter] = useState('All');
  const rows = query.data ?? [];
  const claimable = rows.reduce((sum, item) => sum + item.position.claimable, 0n);
  const visible = rows.filter(r => filter === 'All' || (filter === 'In progress' ? !r.market.outcome : filter === 'Claimable' ? r.position.claimable > 0n : !!r.market.outcome));
  const redeem = (id: bigint) => session.send('Redeem payout', sportsHub.address, encodeFunctionData({ abi: sportsHub.abi, functionName: 'redeem', args: [id] }));
  return <section className="workspace"><div className="page-intro"><span className="section-label"><BrandMark /> Your account</span><h1>My bets</h1><p>Track stakes, certified results and payouts.</p></div>
    {!session.account ? <Empty title="Connect to see your bets"><WalletGate session={session} /></Empty> : <>
      <div className="panel wallet-summary"><span>Wallet balance</span><strong>{session.balance ? <Amount value={session.balance.balance} /> : 'Unavailable'}</strong></div>
      <BookPortfolio key={`${session.account}-${initialBook}`} account={session.account} session={session} initialBook={initialBook} />
      {rows.length > 0 && <div className="section-heading"><h2>Previous pool bets</h2><div className="filter-tabs">{['All', 'In progress', 'Claimable', 'Resolved'].map(item => <button key={item} className={filter === item ? 'selected' : ''} aria-pressed={filter === item} onClick={() => setFilter(item)}>{item}</button>)}</div>{claimable > 0n && <span className="claimable-total"><Amount value={claimable} /> claimable</span>}</div>}
      {query.error ? <ErrorBox>{net.errorMessage(query.error)}</ErrorBox> : null}
      {!query.data && !query.error ? <Loading count={1} /> : null}
      {rows.length > 0 && !visible.length && <Empty title="No pool bets in this view"><a className="text-link" href="#/">Browse fixtures <ArrowRight size={15} /></a></Empty>}
      {visible.length > 0 && <div className="position-list">{visible.map(({ market, fixture, position, title, context, link }) => <article className="panel position" key={market.id}>
        <div><a href={link}><strong>{title}</strong></a><div className="date">{context} · {net.dateLabel(fixture.kickoff)}</div></div>
        <span>YES <b><Amount value={position.yes} /></b></span><span>NO <b><Amount value={position.no} /></b></span>
        <State status={offerPhase(market, fixture, session.now)} />
        {position.claimable > 0n ? <button className="primary" disabled={!session.ready || session.busy} onClick={() => redeem(market.id)}>Claim <Amount value={position.claimable} /></button> : <span>{position.claimed ? <>Paid <Amount value={position.redeemed} /></> : ''}</span>}
      </article>)}</div>}
    </>}
  </section>;
}

createRoot(document.getElementById('root')!).render(<SlipProvider><App /></SlipProvider>);
