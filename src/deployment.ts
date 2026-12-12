import { isAddress, isAddressEqual } from 'viem';
import sportsbook from '../deployments/refresh/sportsbook.json';

export const frontendInPlayAddress = import.meta.env.PROD ? sportsbook.address : import.meta.env.VITE_IN_PLAY_SPORTSBOOK;
export const refreshActive = isAddress(frontendInPlayAddress ?? '') &&
  isAddressEqual(frontendInPlayAddress, sportsbook.address as `0x${string}`);
