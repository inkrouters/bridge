import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import { after, before, test } from 'node:test';
import { createBridge } from '../server.mjs';

const chunk = (delta, extra = {}) => ({ id: 'c1', created: 1, model: 'm', choices: [{ index: 0, delta, finish_reason: null }], ...extra });
const EVENTS = [
  chunk({ role: 'assistant', content: 'Hel' }),
  chunk({ content: 'lo' }),
  chunk({ tool_calls: [{ index: 0, id: 't1', type: 'function', function: { name: 'read', arguments: '{"a"' } }] }),
  chunk({ tool_calls: [{ index: 0, function: { arguments: ':1}' } }] }),
  { id: 'c1', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 3, completion_tokens: 2 } },
];
const SSE = [...EVENTS.map((event) => `data: ${JSON.stringify(event)}\n\n`), 'data: [DONE]\n\n'].join('');
const seen = [];
const verified = [];
const enclave = {
  chat: async (key, body) => {
    seen.push({ key, body });
    return body.model === 'poor' ? Response.json({ error: { code: 'insufficient_balance' } }, { status: 402 }) : new Response(SSE);
  },
  verifyAnswer: async (key, id) => { verified.push(id); },
};
const server = createBridge(enclave);
let base;
before(() => new Promise((resolve) => server.listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${server.address().port}/v1`; resolve(); })));
after(() => server.close());

const post = (body, headers = { authorization: 'Bearer k1' }) =>
  fetch(`${base}/chat/completions`, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });
const ask = { model: 'm', messages: [{ role: 'user', content: 'hi' }] };

test('streams through, forces usage, and verifies the signature', async () => {
  const text = await (await post({ ...ask, stream: true, tools: [{ type: 'function' }] })).text();
  assert.equal(text, SSE);
  const { key, body } = seen.at(-1);
  assert.equal(key, 'k1');
  assert.deepEqual(body.tools, [{ type: 'function' }]);
  assert.equal(body.stream_options.include_usage, true);
  assert.equal(verified.at(-1), 'c1');
});

test('joins the stream for callers that want one response', async () => {
  const { choices: [choice], usage } = await (await post(ask)).json();
  assert.equal(seen.at(-1).body.stream, true);
  assert.equal(choice.message.content, 'Hello');
  assert.deepEqual(choice.message.tool_calls, [{ id: 't1', type: 'function', function: { name: 'read', arguments: '{"a":1}' } }]);
  assert.equal(choice.finish_reason, 'tool_calls');
  assert.equal(usage.prompt_tokens, 3);
});

test('passes InkRouter errors on', async () => assert.equal((await post({ ...ask, model: 'poor' })).status, 402));
test('needs a key', async () => assert.equal((await post(ask, {})).status, 401));
test('rejects bad input', async () => {
  assert.equal((await post('{')).status, 400);
  assert.equal((await post({ model: 'm' })).status, 400);
});
test('refuses web pages', async () => {
  assert.equal((await post(ask, { authorization: 'Bearer k1', origin: 'https://evil.example' })).status, 403);
  const status = await new Promise((resolve, reject) => {
    httpRequest(`${base}/models`, { headers: { host: 'evil.example' } }, (response) => { response.resume(); resolve(response.statusCode); }).on('error', reject).end();
  });
  assert.equal(status, 403);
});
