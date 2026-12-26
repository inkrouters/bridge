/** Joins streamed chunks into one chat completion, for callers that did not ask for a stream. */
const joined = (before, piece) => (piece == null ? before : (before ?? '') + piece);

const mergeCall = (before = { type: 'function', function: { name: '', arguments: '' } }, piece) => ({
  ...before,
  id: piece.id ?? before.id,
  type: piece.type ?? before.type,
  function: {
    name: piece.function?.name || before.function.name,
    arguments: joined(before.function.arguments, piece.function?.arguments),
  },
});

const mergeCalls = (before = [], pieces = []) =>
  pieces.reduce((calls, piece) => {
    const at = piece.index ?? 0;
    const next = [...calls];
    next[at] = mergeCall(calls[at], piece);
    return next;
  }, before);

function mergeMessage(message, delta = {}) {
  const calls = mergeCalls(message.tool_calls, delta.tool_calls ?? []);
  const reasoning = joined(message.reasoning_content, delta.reasoning_content ?? delta.reasoning);
  return {
    role: 'assistant',
    content: joined(message.content, delta.content),
    ...(reasoning == null ? {} : { reasoning_content: reasoning }),
    ...(calls.length ? { tool_calls: calls } : {}),
  };
}

export function collect(chunks) {
  if (!chunks.length) throw new Error('The model sent an empty response.');
  const start = { message: { role: 'assistant', content: null }, finish: null, usage: null };
  const end = chunks.reduce((state, chunk) => {
    const choice = chunk.choices?.[0];
    return {
      message: choice ? mergeMessage(state.message, choice.delta) : state.message,
      finish: choice?.finish_reason ?? state.finish,
      usage: chunk.usage ?? state.usage,
    };
  }, start);
  const { id, created, model } = chunks[0];
  return {
    id, object: 'chat.completion', created, model,
    choices: [{ index: 0, message: end.message, finish_reason: end.finish ?? 'stop' }],
    ...(end.usage ? { usage: end.usage } : {}),
  };
}

/** Reads the JSON events from the text of a server-sent event stream. */
export const parseEvents = (text) =>
  text.split(/\r?\n/)
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trim())
    .filter((data) => data && data !== '[DONE]')
    .map((data) => JSON.parse(data));
