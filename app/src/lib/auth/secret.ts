/**
 * The key that signs sessions, one-time codes and form stamps. There is no default
 * on purpose: the code is public, so anyone could sign a session with a known one.
 */
export function sessionSecret(): string {
  const value = process.env.SESSION_SECRET;
  if (!value) throw new Error('SESSION_SECRET is not set. Create one with: openssl rand -hex 32');
  return value;
}
