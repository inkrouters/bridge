/** Translates between the Responses API, which Codex uses, and chat completions, which InkRouter relays encrypted. */
import { collect } from './collect.mjs';
import { RequestError } from './guard.mjs';

const invalid = (message) => new RequestError(400, 'invalid_request', message);

function toPart(part) {
  if (typeof part.text === 'string') return { type: 'text', text: part.text };
  if (part.type === 'input_image' && part.image_url) return { type: 'image_url', image_url: { url: part.image_url } };
  throw invalid(`The bridge cannot send content of type ${part.type}.`);
}

function toContent(content) {
  if (typeof content === 'string') return content;
  const parts = (content ?? []).map(toPart);
  return parts.every((part) => part.type === 'text') ? parts.map((part) => part.text).join('\n') : parts;
}

const isSystem = (item) => item.role === 'developer' || item.role === 'system';

/** Parallel calls belong to one assistant message. */
function addCall(messages, item) {
  const call = { id: item.call_id, type: 'function', function: { name: item.name, arguments: item.arguments } };
  const last = messages.at(-1);
  if (last?.role !== 'assistant') return [...messages, { role: 'assistant', content: null, tool_calls: [call] }];
  return [...messages.slice(0, -1), { ...last, tool_calls: [...(last.tool_calls ?? []), call] }];
}

function addItem(messages, item) {
  if (item.role) return [...messages, { role: item.role, content: toContent(item.content) }];
  if (item.type === 'function_call') return addCall(messages, item);
  if (item.type === 'function_call_output') return [...messages, { role: 'tool', tool_call_id: item.call_id, content: toContent(item.output) }];
  if (item.type === 'reasoning') return messages;
  throw invalid(`The bridge does not support ${item.type} items.`);
}

/** Only plain function tools exist in chat completions. Hosted and grouped tools are left out. */
const toTools = (tools = []) =>
  tools.filter((tool) => tool.type === 'function')
    .map(({ name, description, parameters }) => ({ type: 'function', function: { name, description, parameters } }));

export function toChat(body) {
  if (body.previous_response_id) throw invalid('The bridge stores nothing, so previous_response_id does not work.');
  if (body.stream !== true) throw invalid('Set stream to true.');
  const items = typeof body.input === 'string' ? [{ role: 'user', content: body.input }] : body.input;
  if (!Array.isArray(items)) throw invalid('Send an input.');
  // Some models only accept one system message, at the start.
  const system = [body.instructions, ...items.filter(isSystem).map((item) => toContent(item.content))].filter(Boolean).join('\n\n');
  const messages = items.filter((item) => !isSystem(item)).reduce(addItem, system ? [{ role: 'system', content: system }] : []);
  const tools = toTools(body.tools);
  return {
    model: body.model,
    messages,
    stream: true,
    ...(tools.length ? { tools, tool_choice: typeof body.tool_choice === 'string' ? body.tool_choice : 'auto' } : {}),
    ...(body.max_output_tokens ? { max_tokens: body.max_output_tokens } : {}),
  };
}

const toUsage = (usage) => usage && {
  input_tokens: usage.prompt_tokens,
  input_tokens_details: { cached_tokens: usage.prompt_tokens_details?.cached_tokens ?? 0 },
  output_tokens: usage.completion_tokens,
  output_tokens_details: { reasoning_tokens: usage.reasoning_tokens ?? usage.completion_tokens_details?.reasoning_tokens ?? 0 },
  total_tokens: usage.prompt_tokens + usage.completion_tokens,
};

const message = (id, text, status) =>
  ({ type: 'message', id, role: 'assistant', status, content: text === null ? [] : [{ type: 'output_text', text, annotations: [] }] });

/** Turns chat chunks into Responses events. Text goes out as it arrives, and tool calls once they are complete. */
export async function* toEvents(chunks) {
  const seen = [];
  let textId = null;
  for await (const chunk of chunks) {
    if (!seen.length) yield { type: 'response.created', response: { id: chunk.id, object: 'response', status: 'in_progress', output: [] } };
    seen.push(chunk);
    const delta = chunk.choices?.[0]?.delta?.content;
    if (!delta) continue;
    if (!textId) {
      textId = `msg_${chunk.id}`;
      yield { type: 'response.output_item.added', output_index: 0, item: message(textId, null, 'in_progress') };
    }
    yield { type: 'response.output_text.delta', item_id: textId, output_index: 0, content_index: 0, delta };
  }
  yield* finish(collect(seen), textId);
}

function* finish(answer, textId) {
  const [{ message: said, finish_reason: reason }] = answer.choices;
  const calls = (said.tool_calls ?? []).map((call, index) => ({
    type: 'function_call', id: `fc_${answer.id}_${index}`, call_id: call.id, status: 'completed',
    name: call.function.name, arguments: call.function.arguments,
  }));
  const output = [...(textId ? [message(textId, said.content, 'completed')] : []), ...calls];
  for (const [index, item] of output.entries()) {
    if (item.type === 'function_call') yield { type: 'response.output_item.added', output_index: index, item: { ...item, status: 'in_progress', arguments: '' } };
    yield { type: 'response.output_item.done', output_index: index, item };
  }
  const cut = reason === 'length';
  const status = cut ? 'incomplete' : 'completed';
  yield {
    type: `response.${status}`,
    response: { id: answer.id, object: 'response', status, model: answer.model, output, usage: toUsage(answer.usage), ...(cut ? { incomplete_details: { reason: 'max_output_tokens' } } : {}) },
  };
}
