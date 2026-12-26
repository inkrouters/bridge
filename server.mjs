#!/usr/bin/env node
/**
 * An OpenAI-compatible endpoint on this computer. It checks the enclave, encrypts each request,
 * sends it to InkRouter, and decrypts the answer. Prompts are not logged.
 */
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { collect, parseEvents } from './collect.mjs';
import { createEnclave } from './enclave.mjs';
import { assertLocalCaller, prepareChat, readBody, readKey, RequestError } from './guard.mjs';
import { toChat, toEvents } from './responses.mjs';

const INKROUTER = process.env.INKROUTER_URL ?? 'https://inkrouter.app/v1';
const PORT = Number(process.env.PORT ?? 8787);
const MAX_BODY_BYTES = 11 * 1024 * 1024; // Encryption doubles the size, and InkRouter accepts 24 MB.

const log = (...parts) => console.log(new Date().toTimeString().slice(0, 8), ...parts);
const sendJson = (response, status, body) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));

async function readText(request) {
  const parts = [];
  let size = 0;
  for await (const part of request) {
    size += part.length;
    if (size > MAX_BODY_BYTES) throw new RequestError(413, 'too_large', 'The request is too large.');
    parts.push(part);
  }
  return Buffer.concat(parts).toString('utf8');
}

/** Reads the chunks of a chat stream as they arrive. */
async function* readChunks(answer) {
  const decoder = new TextDecoder();
  let rest = '';
  for await (const part of answer.body) {
    const lines = (rest + decoder.decode(part, { stream: true })).split('\n');
    rest = lines.pop();
    yield* parseEvents(lines.join('\n'));
  }
  yield* parseEvents(rest);
}

async function writeEvents(response, events) {
  response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
  for await (const event of events) {
    if (response.destroyed) return;
    if (!response.write(event)) await new Promise((resolve) => { response.once('drain', resolve); response.once('close', resolve); });
  }
  response.end();
}

async function* asChatStream(chunks) {
  for await (const chunk of chunks) yield `data: ${JSON.stringify(chunk)}\n\n`;
  yield 'data: [DONE]\n\n';
}

async function* asResponsesStream(chunks) {
  for await (const event of toEvents(chunks)) yield `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

const FORMATS = {
  '/v1/chat/completions': {
    toChat: (body) => body,
    send: async (response, chunks, { stream }) =>
      (stream === true ? writeEvents(response, asChatStream(chunks)) : sendJson(response, 200, collect(await Array.fromAsync(chunks)))),
  },
  '/v1/responses': { toChat, send: (response, chunks) => writeEvents(response, asResponsesStream(chunks)) },
};

async function relay(enclave, format, request, response) {
  const key = readKey(request.headers);
  const asked = readBody(await readText(request));
  const body = prepareChat(format.toChat(asked));
  const stop = new AbortController();
  response.once('close', () => { if (!response.writableFinished) stop.abort(); });
  log('encrypting', body.model);
  const answer = await enclave.chat(key, body, stop.signal);
  if (!answer.ok) return void sendJson(response, answer.status, await answer.json());

  let last = { id: null, usage: null };
  const watched = async function* () {
    for await (const chunk of readChunks(answer)) {
      last = { id: last.id ?? chunk.id, usage: chunk.usage ?? last.usage };
      yield chunk;
    }
  };
  await format.send(response, watched(), asked);
  if (!last.id) throw new Error('The answer had no id, so its signature cannot be checked.');
  await enclave.verifyAnswer(key, last.id);
  log('signature verified', last.usage ? `${last.usage.prompt_tokens} in, ${last.usage.completion_tokens} out` : '');
}

async function route(enclave, request, response) {
  assertLocalCaller(request.headers);
  const { pathname } = new URL(request.url, 'http://localhost');
  const format = request.method === 'POST' && Object.hasOwn(FORMATS, pathname) ? FORMATS[pathname] : null;
  if (format) return relay(enclave, format, request, response);
  if (request.method === 'GET' && pathname === '/v1/models') {
    const models = await fetch(`${INKROUTER}/models`, { signal: AbortSignal.timeout(30_000) });
    return sendJson(response, models.status, await models.json());
  }
  throw new RequestError(404, 'not_found', 'No such endpoint.');
}

function fail(error, response) {
  if (error.name === 'AbortError') return;
  // Agents probe for other local servers when they start, so an unknown path is not worth a line.
  if (error.code !== 'not_found') console.error(new Date().toTimeString().slice(0, 8), 'failed:', error.message);
  if (response.headersSent) return void response.destroy();
  const status = error.status ?? 502;
  sendJson(response, status, { error: { message: error.message, type: 'inkrouter_bridge_error', code: error.code ?? 'bridge_error' } });
}

export const createBridge = (enclave = createEnclave(INKROUTER)) =>
  createServer((request, response) => route(enclave, request, response).catch((error) => fail(error, response)));

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  createBridge()
    .on('error', (error) => { console.error(error.code === 'EADDRINUSE' ? `Port ${PORT} is in use. Set PORT to another one.` : error.message); process.exit(1); })
    .listen(PORT, '127.0.0.1', () => console.log(`InkRouter bridge on http://127.0.0.1:${PORT}/v1`));
}
