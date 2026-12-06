import axios, { type AxiosAdapter, type AxiosInstance } from 'axios';
import { attachRetry, type RetryDeps, type RetryPolicy } from '../../shared/http-retry.js';
import { isRetryable5xxOrNetwork } from '../../shared/http-retry-classify.js';
import { PUBCHEM_PUG_REST_BASE_URL } from './endpoints.js';

// Brief 5xx/network blips are common upstream; retry them with backoff, never a timeout.
export const PUBCHEM_POLICY: RetryPolicy = Object.freeze({
  maxAttempts: 3,
  backoffMs: [1_000, 2_000],
  retryOn: isRetryable5xxOrNetwork,
  totalBudgetMs: 40_000,
  perAttemptTimeoutMs: 30_000,
});

export interface PubChemClientOptions {
  policy?: RetryPolicy;
  adapter?: AxiosAdapter;
  retryDeps?: RetryDeps;
}

export function createPubChemClient(options: PubChemClientOptions = {}): AxiosInstance {
  const instance = axios.create({
    baseURL: PUBCHEM_PUG_REST_BASE_URL,
    timeout: 30_000,
    headers: {
      'User-Agent': 'PubChem-MCP-Server/1.0.0',
      Accept: 'application/json',
    },
    ...(options.adapter ? { adapter: options.adapter } : {}),
  });
  return attachRetry(instance, options.policy ?? PUBCHEM_POLICY, 'pubchem', options.retryDeps);
}

let client: AxiosInstance | null = null;

export function initClient(_env: Record<string, string | undefined>, options: PubChemClientOptions = {}): void {
  client = createPubChemClient(options);
}

export function getClient(): AxiosInstance {
  if (!client) {
    throw new Error('PubChem API client not initialised – call initClient() first');
  }
  return client;
}

export function resetClient(): void {
  client = null;
}
