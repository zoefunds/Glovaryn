import { isAddressEqual, isHash, parseAbiItem, parseEventLogs, toEventSelector, toHex, type Address, type Hash } from 'viem';
import { liteForgeMaxLogRange } from '../shared/rpc.mjs';
import { explorer, chain, rpcClient } from './network';

const fullTimeEvent = parseAbiItem('event FixtureCertified(uint256 indexed fixtureId, uint8 result, uint8 homeGoals, uint8 awayGoals, bytes32 indexed resolutionTx)');
const halfTimeEvent = parseAbiItem('event HalfTimeCertified(uint256 indexed fixtureId, bytes32 indexed resolutionTx, bytes32 regulationTx, uint8 homeGoals, uint8 awayGoals)');
const rpcHost = new URL(chain.rpcUrls.default.http[0]).hostname;
const localChain = import.meta.env.DEV && ['localhost', '127.0.0.1', '[::1]'].includes(rpcHost);

type Certificate = {
  address: Address;
  fixtureId: bigint;
  resolutionTx: Hash;
  home: number;
  away: number;
} & ({ result: number } | { regulationTx: Hash });

async function indexedHash({ address, fixtureId, resolutionTx }: Certificate, event: typeof fullTimeEvent | typeof halfTimeEvent) {
  if (localChain) {
    const toBlock = await rpcClient.getBlockNumber({ cacheTime: 0 });
    const fromBlock = toBlock >= liteForgeMaxLogRange ? toBlock - liteForgeMaxLogRange + 1n : 0n;
    const logs = await rpcClient.getLogs({ address, event, args: { fixtureId, resolutionTx }, fromBlock, toBlock });
    return logs[0]?.transactionHash;
  }

  const url = new URL(`/api/v2/addresses/${address}/logs`, explorer);
  url.searchParams.set('topic', resolutionTx);
  const response = await fetch(url, { signal: AbortSignal.timeout(6000) });
  if (!response.ok) throw new Error('LiteForge Explorer is unavailable.');
  const { items } = await response.json() as { items: { transaction_hash: string; topics: (string | null)[] }[] };
  const selector = toEventSelector(event);
  const idTopic = toHex(fixtureId, { size: 32 });
  const indexed = items.find(({ topics }) => topics[0] === selector && topics[1] === idTopic && topics[2] === resolutionTx);
  if (indexed && isHash(indexed.transaction_hash)) return indexed.transaction_hash;
}

export async function readSettlementReceipt(certificate: Certificate) {
  const hash = await indexedHash(certificate, 'result' in certificate ? fullTimeEvent : halfTimeEvent);
  if (!hash) throw new Error('The certification receipt is not indexed yet.');
  const receipt = await rpcClient.getTransactionReceipt({ hash });
  if (receipt.status === 'success' && receipt.transactionHash === hash) {
    const logs = receipt.logs.filter(log => isAddressEqual(log.address, certificate.address));
    const matches = ({ fixtureId, resolutionTx, homeGoals, awayGoals }: {
      fixtureId: bigint; resolutionTx: Hash; homeGoals: number; awayGoals: number;
    }) => fixtureId === certificate.fixtureId && resolutionTx === certificate.resolutionTx &&
      homeGoals === certificate.home && awayGoals === certificate.away;

    const verified = 'result' in certificate
      ? parseEventLogs({ abi: [fullTimeEvent], logs }).some(({ args }) => matches(args) && args.result === certificate.result)
      : parseEventLogs({ abi: [halfTimeEvent], logs }).some(({ args }) => matches(args) && args.regulationTx === certificate.regulationTx);
    if (verified) return hash;
  }
  throw new Error('The receipt did not match the on-chain certification.');
}
