import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanLine, cleanSummary } from '../bridge/text.js';
import { sanitizeText } from '../bridge/summarize.js';
import { buildInteraction } from '../bridge/questions.js';
import { maskLog } from '../mcp/validate.js';

const basic = Buffer.from('demo:example').toString('base64');
const opaque = 'sample'.repeat(3);
const readers = [cleanSummary, cleanLine, maskLog, sanitizeText];

test('credentials are masked in native card fields, model input and MCP logs', () => {
  const samples = [
    ['Authorization: Basic ' + basic, basic],
    ['{"Authorization": "Bearer ' + opaque + '"}', opaque],
    ['AWS_SECRET_ACCESS_KEY=' + opaque + '/part+more=', opaque],
    ['cookie: a=' + opaque + '; b=secondFixture', 'secondFixture'],
    ['Set-Cookie: sid=' + opaque + '; Secure', opaque],
    ['session_id=' + opaque, opaque],
    ['"private_key": "' + opaque + '"', opaque],
    ['passphrase="two ' + opaque + ' words"', opaque],
    ['postgres://demo:' + opaque + '@localhost/db', opaque],
    ['https://demo:' + opaque + '@example.org/', opaque],
    ['eyJ' + opaque + '.' + opaque + '.' + opaque, opaque],
    ...['sk-', 'ghp_', 'xoxb-'].map((prefix) => [prefix + opaque, opaque]),
    ...['AKIA', 'ASIA'].map((prefix) => [prefix + 'Z'.repeat(16), 'Z'.repeat(16)]),
  ];
  for (const [value, needle] of samples) {
    for (const read of readers) {
      assert.ok(!read(value).includes(needle), read.name + ' retained ' + value.slice(0, 5));
    }
  }
});

test('private key blocks are removed before line flattening and truncation, even without an end', () => {
  const header = '-----BEGIN ' + 'OPENSSH PRIVATE KEY-----';
  const lines = [header, opaque + '/+', 'secondFixture'];
  for (const read of readers) {
    const partial = read(lines.join('\r\n'));
    assert.doesNotMatch(partial, /PRIVATE KEY|sample|secondFixture/);
    const full = read([...lines, '-----END OPENSSH PRIVATE KEY-----', 'done'].join('\n'));
    assert.doesNotMatch(full, /PRIVATE KEY|sample|secondFixture/);
    assert.match(full, /done/);
  }
  assert.equal(cleanLine('Authorization: Basic ' + basic, 12), '[redacted]');
  assert.equal(maskLog('a'.repeat(2) + '\n' + 'b '.repeat(180)).length, 300);
});

test('native question fields are filtered without exposing option values', () => {
  const interaction = buildInteraction([
    {
      header: 'sessionId=' + opaque,
      question: 'Check Authorization: Basic ' + basic,
      options: [
        { label: 'private_key=' + opaque, description: 'Cookie: sid=' + opaque, value: 'raw' },
      ],
    },
  ]);
  assert.ok(interaction);
  const [q] = interaction.questions;
  assert.equal(q.header, '[redacted]');
  assert.equal(q.question, 'Check [redacted]');
  assert.deepEqual(q.options, [{ label: '[redacted]', description: '[redacted]' }]);
});

test('safe Markdown and ordinary links survive credential filtering', () => {
  const docs = '[docs](https://example.org/docs/topic?q=ok#intro)';
  const note = '**Done** — ' + docs + ' and `npm test`';
  assert.equal(cleanSummary(note), note);
  assert.equal(
    cleanSummary('[db](postgres://demo:' + opaque + '@localhost/db) ' + docs),
    '[db]([redacted]) ' + docs,
  );
  assert.equal(cleanSummary('prefix ' + 'x'.repeat(64_000)), 'prefix [redacted]');
});
