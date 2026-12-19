import { fixtureIdFor, isFixtureSpec, publicFixtureSpec, SAMPLE_SPEC } from '@foundry/core';

export async function bearerAuthorized(
  header: string | null,
  expected: string | undefined,
): Promise<boolean> {
  if (!expected) return false;
  const match = /^Bearer ([!-~]{1,256})$/.exec(header ?? '');
  const presented = match?.[1] ?? '';
  const encoder = new TextEncoder();
  const [left, right] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(presented)),
    crypto.subtle.digest('SHA-256', encoder.encode(expected)),
  ]);
  const a = new Uint8Array(left);
  const b = new Uint8Array(right);
  let diff = presented.length === 0 ? 1 : 0;
  for (let index = 0; index < a.length; index += 1) diff |= (a[index] ?? 0) ^ (b[index] ?? 0);
  return diff === 0;
}

export function publicDemoSpec(body: string): string | null {
  const params = new URLSearchParams(body);
  const fixture = params.get('fixture');
  const spec = params.get('spec');
  if (spec) {
    const id = fixtureIdFor(spec);
    if (!id) return null;
    if (fixture && fixture !== id) return null;
    return publicFixtureSpec(id);
  }
  if (!params.has('fixture') && !params.has('spec')) return SAMPLE_SPEC;
  return publicFixtureSpec(fixture);
}

export function publiclyVisible(raw: string | undefined, authorized: boolean): boolean {
  if (authorized) return true;
  return typeof raw === 'string' && isFixtureSpec(raw);
}
