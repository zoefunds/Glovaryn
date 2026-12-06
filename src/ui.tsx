import { CircleAlert, Radio, Search, Wallet } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { Address, Hash } from 'viem';
import { displayAmount, poolShare } from './network';
import type { Market } from './sports-data';
import type { readBalance } from './data';

export type Send = (label: string, target: Address, data: Hash) => Promise<boolean>;
export type Session = {
  account?: Address;
  ready: boolean;
  balance?: Awaited<ReturnType<typeof readBalance>>;
  send: Send;
  busy: boolean;
  walletAction: () => void;
  refresh: number;
  now: number;
  confirmed?: number;
};

export function Amount({ value }: { value: bigint }) {
  return <>{displayAmount(value)} <small>zUSDC</small></>;
}

export function State({ status }: { status: string }) {
  return <span className={`state ${status === 'Open' || status === 'In play' ? 'active' : ''}`}><span />{status}</span>;
}

export function PoolBar({ market }: { market: Market }) {
  const share = poolShare(market);
  return <div className="pool-bar" role="img" aria-label={share === null ? 'No stakes yet' : `YES pool share ${share}%`}><span style={{ width: share === null ? '0%' : `${share}%` }} /></div>;
}

export function Empty({ title, children, kind = 'default' }: { title: string; children?: ReactNode; kind?: 'default' | 'search' | 'warning' }) {
  const Icon = kind === 'search' ? Search : kind === 'warning' ? CircleAlert : Radio;
  return <div className="empty"><span className="empty-icon"><Icon size={20} /></span><h3>{title}</h3>{children}</div>;
}

export function Loading({ count = 3 }: { count?: number }) {
  return <div className="loading-grid" aria-busy="true" aria-label="Loading">
    {Array.from({ length: count }, (_, index) => <div key={index} className="skeleton" />)}
  </div>;
}

export function ErrorBox({ children }: { children: ReactNode }) {
  return <div className="error-box" role="alert"><CircleAlert size={17} /> <span>{children}</span></div>;
}

export function WalletGate({ session }: { session: Session }) {
  return <button className="primary full" onClick={session.walletAction}><Wallet size={16} /> {session.account ? 'Switch to LitVM' : 'Connect wallet'}</button>;
}

export function BrandMark({ className = "" }: { className?: string }) {
  return <img className={`brand-mark ${className}`} src="/brand/glovaryn-mark.webp" alt="" aria-hidden="true" />;
}

const localCrests = import.meta.glob<string>('./assets/crests/*.webp', { eager: true, import: 'default', query: '?url&no-inline' });
const espnCrests = 'https://a.espncdn.com/i/teamlogos/soccer';

export function ClubCrest({ name, id, away = false }: { name: string; id: number; away?: boolean }) {
  const [failed, setFailed] = useState({ id, count: 0 });
  const attempt = failed.id === id ? failed.count : 0;
  const local = localCrests[`./assets/crests/${id}.webp`];
  const sources = [...(local ? [local] : []), `${espnCrests}/500/${id}.png`, `${espnCrests}/500-dark/${id}.png`];
  const source = sources[attempt];
  const initials = name.trim().split(/\s+/).map(word => word[0]).join('').slice(0, 3).toUpperCase();
  return <span className={`team-mark ${away ? 'away' : ''}`}>
    {source
      ? <img key={source} className="club-crest" src={source} alt={`${name} crest`} width={32} height={32} decoding="async" loading="lazy" onError={() => setFailed({ id, count: attempt + 1 })} />
      : <abbr title={name} className="crest-fallback">{initials}</abbr>}
  </span>;
}
