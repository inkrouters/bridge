import { InferenceClient } from '@nearai/inference-sdk';
import { retryTooNew } from './retry.mjs';

const NEAR_API = 'https://cloud-api.near.ai/v1';
const CHECK_FOR_MS = 5 * 60_000;

export function createEnclave(baseUrl) {
  const clients = new Map();
  const checked = new Map();

  const clientFor = (apiKey) => {
    if (!clients.has(apiKey)) clients.set(apiKey, new InferenceClient({ baseUrl, apiKey, e2ee: true, signingAlgo: 'ecdsa' }));
    return clients.get(apiKey);
  };

  /** The SDK verifies the hardware. This also asks NEAR AI directly, so InkRouter cannot swap in another enclave. */
  async function assertKnownEnclave(client, model) {
    if ((checked.get(model) ?? 0) > Date.now()) return;
    const { models } = await retryTooNew(() => client.verify(model));
    const url = `${NEAR_API}/attestation/report?signing_algo=ecdsa&model=${encodeURIComponent(model)}`;
    const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error('NEAR AI did not confirm the enclave keys. Nothing was sent.');
    const known = new Set(((await response.json()).model_attestations ?? []).map((entry) => entry.signing_address.toLowerCase()));
    const signers = models.map((entry) => entry.signer.signingAddress.toLowerCase());
    if (!signers.length || !signers.every((signer) => known.has(signer))) {
      throw new Error('The enclave key does not match the one NEAR AI publishes. Nothing was sent.');
    }
    checked.set(model, Date.now() + CHECK_FOR_MS);
  }

  return {
    async chat(apiKey, body, signal) {
      const client = clientFor(apiKey);
      await assertKnownEnclave(client, body.model);
      return retryTooNew(() => client.fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
        body: JSON.stringify(body),
        signal,
      }));
    },
    verifyAnswer: (apiKey, id) => clientFor(apiKey).verifyResponse(id),
  };
}
