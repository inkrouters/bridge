const LOCAL_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;

export class RequestError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** Web pages can reach localhost too. Agents never send an Origin, and a rebound domain shows in Host. */
export function assertLocalCaller({ host, origin }) {
  if (origin !== undefined || !LOCAL_HOST.test(host ?? '')) {
    throw new RequestError(403, 'not_local', 'The bridge only answers programs on this computer, not web pages.');
  }
}

/** The key comes from the agent on each request, so the bridge never stores one. */
export function readKey({ authorization }) {
  const key = /^Bearer\s+(\S+)$/i.exec(authorization ?? '')?.[1];
  if (!key) throw new RequestError(401, 'no_key', 'Set your InkRouter API key in the agent. Create one at inkrouter.app/account');
  return key;
}

export function readBody(text) {
  try {
    const body = JSON.parse(text);
    if (typeof body?.model === 'string') return body;
  } catch {
    throw new RequestError(400, 'invalid_json', 'The request body is not valid JSON.');
  }
  throw new RequestError(400, 'invalid_request', 'Send a model.');
}

/** InkRouter only relays streams, and without usage data it charges the full reservation. */
export function prepareChat(body) {
  if (!Array.isArray(body.messages)) throw new RequestError(400, 'invalid_request', 'Send a list of messages.');
  return { ...body, stream: true, stream_options: { ...body.stream_options, include_usage: true } };
}
