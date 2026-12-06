import { afterEach, describe, expect, it } from 'vitest';

import { callTool, stubAdapter, toolText, type Step } from '../../../shared/__tests__/retry-test-utils.js';
import { PUBCHEM_POLICY, resetClient, initClient } from '../client.js';
import { handlers } from '../tools/index.js';

function stubPubChem(steps: Step[]) {
  const { adapter, calls } = stubAdapter(steps);
  initClient({}, { adapter, retryDeps: { sleep: async () => {} } });
  return calls;
}

afterEach(() => {
  resetClient();
});

describe('PUBCHEM_POLICY', () => {
  it('allows up to 3 attempts within a 40s request budget', () => {
    expect(PUBCHEM_POLICY).toMatchObject({ maxAttempts: 3, totalBudgetMs: 40_000, perAttemptTimeoutMs: 30_000 });
  });
});

describe('PubChem tools on the shared retry', () => {
  it.each([502, 503, 'network'] as const)('recovers from a transient %s on the next attempt', async (step) => {
    const calls = stubPubChem([step, 200]);
    const result = await callTool(handlers, 'get_compound_info', { cid: 2244 });
    expect(result.isError).toBeUndefined();
    expect(calls).toHaveLength(2);
  });

  it('returns the structured upstream error after 3 failed attempts on a 5xx', async () => {
    const calls = stubPubChem([503, 503, 503, 200]);
    const result = await callTool(handlers, 'get_compound_info', { cid: 2244 });

    expect(result.isError).toBe(true);
    expect(calls).toHaveLength(3);
    expect(JSON.parse(toolText(result))).toMatchObject({
      error: 'upstream_unavailable',
      reason: 'http_5xx',
      platform: 'pubchem',
      status: 503,
      attempts: 3,
      retryable_later: true,
    });
  });

  it('does not retry an attempt timeout, which would overrun the request budget', async () => {
    const calls = stubPubChem(['timeout', 200]);
    const result = await callTool(handlers, 'get_compound_info', { cid: 2244 });
    expect(result.isError).toBe(true);
    expect(JSON.parse(toolText(result))).toMatchObject({ platform: 'pubchem', reason: 'attempt_timeout', attempts: 1 });
    expect(calls).toHaveLength(1);
  });

  it('retries the read-only structure-search POSTs too', async () => {
    const calls = stubPubChem([502, 200]);
    await callTool(handlers, 'search_similar_compounds', { smiles: 'CC(=O)OC1=CC=CC=C1C(=O)O' });
    expect(calls.map((c) => c.method)).toEqual(['post', 'post']);
  });

  it.each([400, 404])('does not retry a %s', async (status) => {
    const calls = stubPubChem([status, 200]);
    await callTool(handlers, 'get_compound_info', { cid: 2244 });
    expect(calls).toHaveLength(1);
  });

  it('clamps the attempt timeout to the tool-call deadline', async () => {
    const calls = stubPubChem([200]);
    const result = await callTool(handlers, 'get_compound_info', { cid: 2244 }, { deadline_ms: 8_000 });
    expect(result.isError).toBeUndefined();
    expect(calls[0]!.timeout).toBeGreaterThan(0);
    expect(calls[0]!.timeout).toBeLessThanOrEqual(3_000);
  });

  it('batch_compound_lookup records the per-CID upstream message and keeps going', async () => {
    const calls = stubPubChem([503, 503, 503, 200]);
    const result = await callTool(handlers, 'batch_compound_lookup', { cids: [1, 2] });
    const [first, second] = JSON.parse(toolText(result)).batch_results;
    expect(calls).toHaveLength(4);
    expect(first).toMatchObject({ cid: 1, success: false });
    expect(first.error).toMatch(/^Pubchem returned HTTP 503 on 3 attempts/);
    expect(second).toMatchObject({ cid: 2, success: true });
  });
});
