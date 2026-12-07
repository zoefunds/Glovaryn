import { isAddress, isAddressEqual } from 'viem';
import sportsbook from '../deployments/refresh/sportsbook.json';

const selected = import.meta.env.VITE_IN_PLAY_SPORTSBOOK;
export const refreshActive = isAddress(selected ?? '') && isAddressEqual(selected, sportsbook.address as `0x${string}`);
