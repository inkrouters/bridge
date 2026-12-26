import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toChat, toEvents } from '../responses.mjs';

const text = (type, value) => [{ type, text: value }];
const base = { model: 'm', stream: true };

test('turns a Codex turn into chat messages', () => {
  const { messages, tools } = toChat({
    ...base,
    instructions: 'be brief',
    input: [
      { type: 'message', role: 'developer', content: text('input_text', 'rules') },
      { type: 'message', role: 'user', content: text('input_text', 'hi') },
      { type: 'reasoning', summary: [] },
      { type: 'message', role: 'assistant', content: text('output_text', 'looking') },
      { type: 'function_call', call_id: 'a', name: 'run', arguments: '{}' },
      { type: 'function_call', call_id: 'b', name: 'run', arguments: '{}' },
      { type: 'function_call_output', call_id: 'a', output: 'one' },
      { type: 'function_call_output', call_id: 'b', output: text('input_text', 'two') },
    ],
    tools: [{ type: 'function', name: 'run', parameters: {} }, { type: 'web_search' }, { type: 'namespace', name: 'n', tools: [] }],
  });
  assert.deepEqual(messages.map((entry) => entry.role), ['system', 'user', 'assistant', 'tool', 'tool']);
  assert.equal(messages[0].content, 'be brief\n\nrules');
  assert.deepEqual(messages[2].tool_calls.map((call) => call.id), ['a', 'b']);
  assert.equal(messages[4].content, 'two');
  assert.deepEqual(tools.map((tool) => tool.function.name), ['run']);
});

test('refuses what it cannot translate', () => {
  assert.throws(() => toChat({ ...base, input: [{ type: 'compaction' }] }), /compaction/);
  assert.throws(() => toChat({ ...base, input: 'x', previous_response_id: 'r' }), /previous_response_id/);
  assert.throws(() => toChat({ model: 'm', input: 'x' }), /stream/);
});

const chunk = (delta, finish = null, usage) => ({ id: 'c', model: 'm', choices: [{ delta, finish_reason: finish }], usage });
const events = (chunks) => Array.fromAsync(toEvents(chunks));

test('streams text and then the tool call', async () => {
  const all = await events([
    chunk({ content: 'Hel' }), chunk({ content: 'lo' }),
    chunk({ tool_calls: [{ index: 0, id: 't', function: { name: 'run', arguments: '{"a"' } }] }),
    chunk({ tool_calls: [{ index: 0, function: { arguments: ':1}' } }] }),
    chunk({}, 'tool_calls', { prompt_tokens: 3, completion_tokens: 2 }),
  ]);
  assert.deepEqual(all.filter((event) => event.delta).map((event) => event.delta), ['Hel', 'lo']);
  const { output, usage } = all.at(-1).response;
  assert.equal(output[0].content[0].text, 'Hello');
  assert.equal(output[1].arguments, '{"a":1}');
  assert.equal(output[1].call_id, 't');
  assert.equal(usage.total_tokens, 5);
});

test('says when the answer was cut off', async () => {
  assert.equal((await events([chunk({ content: 'x' }, 'length')])).at(-1).type, 'response.incomplete');
});
