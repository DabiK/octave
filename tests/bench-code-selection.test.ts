import assert from 'node:assert/strict';
import test from 'node:test';
import { benchmarkAccess, benchmarkAnswer } from '../tools/bench-code/model-access.ts';
import { assertLivePreflight } from '../tools/bench-code/preflight.ts';
import { parseCaseKinds } from '../tools/bench-code/campaign.ts';
import type { CodeCampaign } from '../tools/bench-code/campaign.ts';
import { createModelAccess } from '../src/models.ts';
import { parseEvents } from '../tools/bench/parsers.ts';

test('catalogue benchmark exact : GLM absent et refusé, catalogue ordinaire préservé', () => {
  const base = createModelAccess({ OPENCODE_GO_API_KEY: 'test-only' });
  const access = benchmarkAccess(base, 'opencode-go/deepseek-v4.1-flash');
  assert.deepEqual(access.list().map(m => m.id), ['deepseek-v4.1-flash']);
  assert.equal(access.resolve('opencode-go/deepseek-v4.1-flash').baseUrl, 'http://gateway:8080/openai/v1');
  assert.throws(() => access.resolve('opencode-go/glm-5.4'), /not authorized/);
  assert.ok(base.list().some(m => m.id === 'glm-5.4'));
  assert.equal(base.resolve('opencode-go/glm-5.4').id, 'glm-5.4');
});

test('filtre explicite, repeats refusés si préflight technique manquant ; mauvaise qualité acceptée', () => {
  assert.deepEqual(parseCaseKinds('navigation'), ['navigation']);
  assert.throws(() => parseCaseKinds('navigation,navigation'));
  assert.throws(() => parseCaseKinds('black'));
  const expected = { cases: ['navigation'] as ['navigation'], adapters: ['local'] as ['local'], compaction: 'on', environmentSha256: 'hash', navigationTimeoutMs: 180000, correctionTimeoutMs: 900000 };
  const trial = { kind: 'navigation', execution: { adapter: 'local', run: 1, status: 'ok' }, captureError: null, grade: { status: 'incorrect' } };
  const data = { runs: 1, compaction: 'on', environmentSha256: 'hash', model: 'deepseek-v4.1-flash', timeouts: { navigation: 180000, correction: 900000 }, trials: [trial] } as CodeCampaign;
  assertLivePreflight(data, expected);
  for (const trials of [[], [trial, trial], [{ ...trial, kind: 'correction' }], [{ ...trial, execution: { ...trial.execution, status: 'timeout' } }]])
    assert.throws(() => assertLivePreflight({ ...data, trials } as CodeCampaign, expected), /preflight incomplete/);
  assert.throws(() => assertLivePreflight(data, { ...expected, environmentSha256: 'changed' }));
});

test('rendu du source remis ; aucune référence ni correction du contenu', () => {
  const source = 'def wrong():\n    return 17\n';
  assert.equal(benchmarkAnswer({ status: 'done', artifact: { source }, checks: [], remaining: [] }, 'fallback'), '```python\n' + source + '```');
  assert.equal(benchmarkAnswer({ status: 'blocked', artifact: {}, checks: [], remaining: [] }, 'fallback'), 'fallback');
});

test('usage absent après annulation reste inconnu ; usages enfants supprimés conservés', () => {
  const rows = [
    { type: 'agent', agentId: 'main' }, { type: 'agent', agentId: 'child:1' }, { type: 'agent', agentId: 'child:2' },
    { type: 'call_start', id: 'm1' }, { type: 'call_start', id: 'c1' }, { type: 'call_start', id: 'c2' },
    { type: 'call', id: 'c1', usage: { input: 10, output: 5, cacheRead: 2, cacheWrite: 0 } },
    { type: 'agent_settled', agentId: 'child:1', status: 'done' },
    { type: 'call', id: 'm1', usage: { input: 20, output: 7, cacheRead: 3, cacheWrite: 0 } },
    { type: 'call', id: 'c2', stopReason: 'aborted', usage: null }, { type: 'result', answer: 'saved' },
  ];
  const parsed = parseEvents('local', rows.map(r => JSON.stringify(r)).join('\n'));
  assert.equal(parsed.metrics.modelCalls, 3);
  assert.equal(parsed.metrics.agents, 3);
  assert.equal(parsed.metrics.usageComplete, false);
  assert.equal(parsed.metrics.tokens.inputIncludingCache, null);
  assert.equal(parsed.metrics.partialTokens?.inputIncludingCache, 35);
  assert.equal(parsed.metrics.partialTokens?.outputIncludingReasoning, 12);
  assert.equal(parsed.metrics.cost.usd, null);
});
