import { supportedSites } from './sites';

export const optionalOrigins = Object.values(supportedSites).flat();

export function isSupportedOptionalOrigin(origin: string): boolean {
  return optionalOrigins.includes(origin as (typeof optionalOrigins)[number]);
}
