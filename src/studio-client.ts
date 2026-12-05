import { createClient, hexToBytes, rpcSchema, zeroAddress, type Address, type Hex } from 'viem';
import { rpcHttp, studioPolicy } from '../shared/rpc.mjs';

type CallResponse = string | { data: string; status?: { code: number; message: string } };
type StudioRpc = [{
  Method: 'gen_call';
  Parameters: readonly [{
    type: 'read'; to: Address; from: Address; data: Hex;
    transaction_hash_variant: 'latest-final';
  }];
  ReturnType: CallResponse;
}];

let pending: ReturnType<typeof load> | undefined;
async function load() {
  const [{ abi }, { studioDevnet }] = await Promise.all([import('genlayer-js'), import('genlayer-js/chains')]);
  const client = createClient({ transport: rpcHttp(studioDevnet.rpcUrls.default.http[0], studioPolicy), rpcSchema: rpcSchema<StudioRpc>() });
  return { client, abi };
}

async function studioClient() {
  return (pending ??= load().catch(error => {
    pending = undefined;
    throw error;
  }));
}

export async function readStudioScore(address: Address, args: [Address, bigint, number, bigint, bigint, number, number]) {
  const { client, abi } = await studioClient();
  const encoded = abi.transactions.serialize([abi.calldata.encode(abi.calldata.makeCalldataObject('score', args, undefined)), false]);
  const result = await client.request({
    method: 'gen_call',
    params: [{ type: 'read', to: address, from: zeroAddress, data: encoded, transaction_hash_variant: 'latest-final' }],
  });
  if (typeof result !== 'string' && result?.status?.code) throw new Error(result.status.message);
  const payload = typeof result === 'string' ? result : result?.data;
  if (typeof payload !== 'string' || !/^(0x)?[0-9a-f]+$/i.test(payload)) throw new Error('Malformed Studio response.');
  return abi.calldata.decode(hexToBytes((payload.startsWith('0x') ? payload : '0x' + payload) as Hex));
}
