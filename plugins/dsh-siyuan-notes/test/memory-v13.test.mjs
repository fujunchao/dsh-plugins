/**
 * dsh-siyuan-notes — 契约 v13（2026-12-30）：检索体验修复。
 *
 * - memory_search 截断提示不再让「传更大的 limit」（上限就是 25）；
 * - memory_search 支持 topic / topicId 精确过滤；
 * - 查询词本身是主题名时，优先命中该主题下的条目；
 * - 多关键词按相关度排序（之前按时间排，最对题的条目被埋到第 20 位）。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { searchRender } from '../lib/index.js';
import { memorySqlKernel } from './helpers/memory-sql-kernel.mjs';

const project = 'p';
const scope = { workspace: '/w/p', project, projects: ['*', project], projectRoots: { [project]: '/w/p' } };
const base = { project, scope, source: 'fixture:v13' };
const stateBody = (text) => text + '\n- 下一步：继续\n- 待决：无';
const write = async (store, spec) => {
  const result = await store.write({ ...base, ...spec });
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.value;
};

test('v13 截断提示：已到 25 上限时不再建议「传更大的 limit」', () => {
  const results = Array.from({ length: 25 }, (_, index) => ({
    id: `20261111120000-${String(index).padStart(7, '0')}`,
    statement: `第 ${index} 条`,
    type: 'fact',
    project: 'p',
    status: 'active',
  }));
  const capped = searchRender({ query: '面板', limit: 25 }, { ok: true, complete: false, results })[0].text;
  assert.ok(capped.includes('结果被截断'), capped);
  assert.ok(capped.includes('已达单次上限 25'), capped);
  assert.ok(capped.includes('topic'), capped);
  assert.ok(!capped.includes('传更大的 limit'), capped);

  const partial = searchRender({ query: '面板' }, { ok: true, complete: false, results: results.slice(0, 8) })[0].text;
  assert.ok(partial.includes('传更大的 limit（最多 25）'), partial);
});

test('v13 检索：topic 过滤只返回该主题的条目（规范化与 topicId 同样生效）', async () => {
  const f = memorySqlKernel();
  try {
    const hit = await write(f.store, { type: 'state', topic: '记忆系统-体验问题', body: stateBody('体验问题：session_grep limit 超上限报错') });
    await write(f.store, { type: 'state', topic: '别的主题', body: stateBody('体验问题：另一个主题下的条目') });
    const filtered = await f.store.search({ scope, topic: '记忆系统-体验问题' });
    assert.equal(filtered.ok, true, JSON.stringify(filtered));
    assert.deepEqual(filtered.value.results.map((item) => item.id), [hit.id]);

    // 空格、下划线等价于连字符
    const loose = await f.store.search({ scope, topic: '记忆系统 体验问题' });
    assert.deepEqual(loose.value.results.map((item) => item.id), [hit.id]);

    // topicId 同样可用
    const topicId = filtered.value.results[0].topicId;
    assert.ok(typeof topicId === 'string' && topicId !== '', 'state 结果应带 topicId');
    const byId = await f.store.search({ scope, topicId });
    assert.deepEqual(byId.value.results.map((item) => item.id), [hit.id]);

    // topic 与 query 同时给：在该主题内再按正文检索
    const both = await f.store.search({ scope, topic: '记忆系统-体验问题', query: 'session_grep' });
    assert.deepEqual(both.value.results.map((item) => item.id), [hit.id]);
    const miss = await f.store.search({ scope, topic: '别的主题', query: 'session_grep' });
    assert.deepEqual(miss.value.results, []);
  } finally {
    f.close();
  }
});

test('v13 检索：查询词是主题名时优先命中该主题，正文命中的排后面', async () => {
  const f = memorySqlKernel();
  try {
    const topicEntry = await write(f.store, { type: 'fact', topic: '记忆系统-体验问题', body: '记录：搜索框会报错' });
    await write(f.store, { type: 'fact', body: '记忆系统 体验问题 这几个词只出现在正文里' });
    const found = await f.store.search({ scope, query: '记忆系统-体验问题' });
    assert.equal(found.ok, true, JSON.stringify(found));
    assert.equal(found.value.results[0].id, topicEntry.id, JSON.stringify(found.value.results.map((item) => [item.id, item.topic])));
  } finally {
    f.close();
  }
});

test('v13 检索：多关键词按相关度排，命中词更多的排第一', async () => {
  const f = memorySqlKernel();
  try {
    // 没有任何一条同时含三个词：AND 落空后走 OR 放宽，按 FTS rank 排而不是按时间排。
    const best = await write(f.store, { type: 'fact', body: '记忆体不好用：limit 传 30 直接报错' });
    await write(f.store, { type: 'fact', body: '记忆体检索噪声很大' });
    await write(f.store, { type: 'fact', body: '用户抱怨过一次' });
    const found = await f.store.search({ scope, query: '记忆体 不好用 抱怨' });
    assert.equal(found.ok, true, JSON.stringify(found));
    assert.ok(found.value.results.length >= 3, JSON.stringify(found.value.results));
    assert.equal(found.value.results[0].id, best.id, JSON.stringify(found.value.results.map((item) => [item.id, item.statement])));
  } finally {
    f.close();
  }
});
