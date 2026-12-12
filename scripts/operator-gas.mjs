import { formatEther, isAddressEqual, parseAbi, parseEther, parseEventLogs } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import record from '../deployments/refresh/operator-gas.json' with { type: 'json' };
import { chain, publicClient, walletFor } from './litvm.mjs';
import { studio } from './studio.mjs';

const sponsor = { address: record.address, abi: parseAbi([
  'function status() view returns (uint256 eligible, uint256 fundable, uint256 amount)',
  'function topUp()',
  'event OperatorToppedUp(address indexed wallet, uint256 amount, uint256 nextTopUpAt)',
]) };

async function keepLitVMFunded() {
  const [chainId, [eligible, fundable, amount]] = await Promise.all([
    publicClient.getChainId(), publicClient.readContract({ ...sponsor, functionName: 'status' }),
  ]);
  if (chainId !== chain.id || record.chainId !== chain.id) throw new Error('Wrong network for operator gas sponsorship.');
  const report = { eligible: Number(eligible), funded: 0, sent: '0' };
  if (fundable < eligible) console.warn('Operator gas sponsor needs zkLTC', sponsor.address, String(eligible - fundable));
  if (amount === 0n) return report;

  const sweep = walletFor('RESERVE_SWEEP_KEY');
  const keeper = await publicClient.getBalance({ address: sweep.account.address }) >= parseEther('0.001')
    ? sweep : walletFor('REGISTRAR_KEY');
  if (!record.operators.some(operator => isAddressEqual(operator.wallet, keeper.account.address))) {
    throw new Error('The LitVM gas keeper is outside the sponsor allowlist.');
  }
  const { request } = await publicClient.simulateContract({ ...sponsor, functionName: 'topUp', account: keeper.account });
  const hash = await keeper.writeContract(request);
  console.log('Operator gas top-up', hash);
  const receipt = await publicClient.waitForTransactionReceipt({ hash, checkReplacement: false, timeout: 20_000 });
  if (receipt.status !== 'success') throw new Error(`Operator gas top-up reverted: ${hash}`);
  const events = parseEventLogs({ abi: sponsor.abi, eventName: 'OperatorToppedUp',
    logs: receipt.logs.filter(log => isAddressEqual(log.address, sponsor.address)) });
  return { ...report, funded: events.length, sent: formatEther(events.reduce((total, event) => total + event.args.amount, 0n)), hash };
}

async function checkStudioOperator() {
  if (!process.env.STUDIO_OPERATOR_KEY) return { status: 'unconfigured' };
  const address = privateKeyToAccount(process.env.STUDIO_OPERATOR_KEY).address;
  const balance = await (await studio()).getBalance({ address });
  const needsFunds = balance < parseEther('10');
  if (needsFunds) console.warn('Studio Next operator needs test GEN', address, formatEther(balance));
  return { address, balance: formatEther(balance), needsFunds };
}

export async function maintainOperatorGas() {
  const [litvm, genlayer] = await Promise.allSettled([keepLitVMFunded(), checkStudioOperator()]);
  if (litvm.status === 'rejected') throw litvm.reason;
  if (genlayer.status === 'rejected') console.error('Studio Next balance check failed', genlayer.reason.shortMessage ?? genlayer.reason.message);
  return { sponsor: sponsor.address, balance: formatEther(await publicClient.getBalance({ address: sponsor.address })),
    litvm: litvm.value, studio: genlayer.status === 'fulfilled' ? genlayer.value : { status: 'unavailable' } };
}
