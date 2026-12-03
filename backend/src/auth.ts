import { createHash, timingSafeEqual } from 'node:crypto';

/**
 * Constant-time API-key comparison (IMPLEMENTATION_PLAN.md P4 / RISK.md
 * RISK-001 mitigation). A plain `!==` leaks, byte by byte, how much of a
 * guessed key matches. Hashing both sides with SHA-256 first means
 * `timingSafeEqual` never throws on length mismatch and the comparison does
 * not leak the key's length either — only "full match" vs "no match" timing.
 */
export function keyEquals(provided: unknown, expected: string): boolean {
  if (typeof provided !== 'string') return false;
  const a = createHash('sha256').update(provided, 'utf8').digest();
  const b = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(a, b);
}
