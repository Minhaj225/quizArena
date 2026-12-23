/**
 * The client's address, as Express finds it with `trust proxy`: each trusted proxy appends the
 * address it saw to X-Forwarded-For, and anything further left may be made up by the client.
 */
export function clientIp(
  handshake: { address: string; headers: Record<string, string | string[] | undefined> },
  trustProxy: number,
): string {
  const forwarded = String(handshake.headers['x-forwarded-for'] ?? '')
    .split(',')
    .map((address) => address.trim())
    .filter(Boolean);
  const chain = [...forwarded, handshake.address];
  return chain[Math.max(0, chain.length - 1 - trustProxy)] ?? handshake.address;
}
