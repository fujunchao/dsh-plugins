/**
 * dsh-siyuan-notes — 契约 v11（2026-11-22）：消费侧两处「有记忆取不出」的修复。
 *
 * 背景（真实库只读实测）：495 条、active 370 条，而常驻注入只摆得下 16 条（4.3%）。
 * 于是「取回链路」成了记忆能不能被用起来的关键，而它当时有两处硬伤：
 *   1. 被动召回的 FTS 候选池按「当前项目 + 时间」取 25 条，再在池内按词元打分——
 *      OR 词元在真实库上命中 80–190 条，更相关但更早的条目根本进不了池（必然漏召回）。
 *   2. 常驻目录行用 `list(limit:200)` 的窗口计数，把「最新 200 条里的条数」当全库库存：
 *      真实库上「事实 93 / 决策 32 / 状态 26」对全库「223 / 61 / 81」——状态少报 3 倍。
 *
 * 这个文件锁定的就是这两条：老条目必须能被召回；目录数字必须等于全库 COUNT。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildCountStatement } from '../lib/memory.js';
import { memorySqlKernel } from './helpers/memory-sql-kernel.mjs';

const project = 'p';
const scope = { workspace: '/w/p', project, projects: ['*', project], projectRoots: { [project]: '/w/p' } };
const base = { project, scope, source: 'fixture:v11' };
const write = async (store, spec) => {
  const result = await store.write({ ...base, ...spec });
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.value;
};

test('v11 召回：最相关的那条再老也要进候选池（时间序截断回归）', async () => {
  const f = memorySqlKernel();
  try {
    // 目标条目先写 → id 最小 → 按「时间倒序」排在最后，25 条的池子里永远轮不到它。
    const target = await write(f.store, { type: 'fact', body: 'DSH 装本地宿主插件（desktop profile）的两个坑与正解：先装依赖再挂 junction' });
    for (let index = 0; index < 30; index += 1) {
      await write(f.store, { type: 'fact', body: `插件维护记录第 ${index} 条：例行检查通过` });
    }
    const recalled = await f.store.recall({ text: 'Windows 上装本地宿主插件踩过什么坑', scope, limit: 12 });
    assert.equal(recalled.ok, true, JSON.stringify(recalled));
    const ids = recalled.value.entries.map(entry => entry.id);
    assert.ok(ids.includes(target.id), '老条目必须能被召回：' + JSON.stringify(ids));
    assert.equal(ids[0], target.id, '它应该排在第一位：' + JSON.stringify(recalled.value.entries.map(entry => [entry.id, entry.score])));
  } finally { f.close(); }
});

test('v11 召回：命中相同时本项目条目优先于全局条目（排序偏好下沉成加分）', async () => {
  const f = memorySqlKernel();
  try {
    // 全局那条先写、本项目那条后写：池内顺序是「先写先出现」，只靠稳定排序会选错，
    // 必须靠项目加分把它翻过来。
    const global = await write(f.store, { type: 'fact', project: '*', body: '宿主插件适配的规范：先装依赖再挂链' });
    const local = await write(f.store, { type: 'fact', project, body: '宿主插件适配的规范：先装依赖再挂链' });
    const recalled = await f.store.recall({ text: '宿主插件适配', scope, limit: 5 });
    assert.equal(recalled.ok, true, JSON.stringify(recalled));
    const ids = recalled.value.entries.map(entry => entry.id);
    assert.ok(ids.includes(local.id) && ids.includes(global.id), '两条都要进结果：' + JSON.stringify(ids));
    assert.equal(ids[0], local.id, '同分时本项目优先：' + JSON.stringify(recalled.value.entries.map(entry => [entry.id, entry.project, entry.score])));
  } finally { f.close(); }
});

test('v11 注入：目录行是全库计数，不是最新 200 条窗口', async () => {
  const f = memorySqlKernel();
  const localScope = { workspace: '/w/p', project, projects: ['*', project], projectRoots: { [project]: '/w/p' } };
  try {
    const entries = [];
    for (let index = 0; index < 205; index += 1) {
      entries.push({ id: `20261109120000-${String(index).padStart(7, '0')}`, body: `事实第 ${index} 条：细节`, type: 'fact', project, workspace: '/w/p', status: 'active', confidence: 'stated' });
    }
    entries.push({ id: '20261109120000-0000205', body: '还没核实的推断', type: 'decision', project, workspace: '/w/p', status: 'candidate', confidence: 'inferred' });
    f.seed(entries);
    const section = await f.store.sectionText({ scope: localScope, force: true });
    assert.match(section, /目录：事实 205 · 决策 0 · 状态 0 · 候选 1。/u, '目录行必须报全库条数：' + section.split('\n')[2]);
    assert.ok(!section.includes('最近200条'), '全库计数时不该再挂窗口标注');
  } finally { f.close(); }
});

test('v11 计数：按本次会话的范围过滤，别把别的项目算进来', async () => {
  const f = memorySqlKernel();
  const localScope = { workspace: '/w/p', project, projects: ['*', project], projectRoots: { [project]: '/w/p' } };
  try {
    f.seed([
      { id: '20261109120000-0000001', body: '本项目事实一', type: 'fact', project, workspace: '/w/p', status: 'active', confidence: 'stated' },
      { id: '20261109120000-0000002', body: '本项目事实二', type: 'fact', project, workspace: '/w/p', status: 'active', confidence: 'stated' },
      { id: '20261109120000-0000003', body: '通用事实', type: 'fact', project: '*', workspace: '/w/p', status: 'active', confidence: 'stated' },
      { id: '20261109120000-0000004', body: '别的项目事实一', type: 'fact', project: 'q', workspace: '/w/q', status: 'active', confidence: 'stated' },
      { id: '20261109120000-0000005', body: '别的项目事实二', type: 'fact', project: 'q', workspace: '/w/q', status: 'active', confidence: 'stated' },
    ]);
    const section = await f.store.sectionText({ scope: localScope, force: true });
    assert.match(section, /目录：事实 3 · 决策 0 · 状态 0 · 候选 0。/u, '只数本项目 + 全局：' + section.split('\n')[2]);
  } finally { f.close(); }
});

test('v11 计数不可用（索引没建好）时退回窗口计数并照旧标注', async () => {
  const f = memorySqlKernel({ indexed: false });
  try {
    await write(f.store, { type: 'fact', body: '索引还没建好时写的事实' });
    const section = await f.store.sectionText({ scope, force: true });
    assert.match(section, /目录（最近200条）：事实 1 · 决策 0 · 状态 0 · 候选 0。/u, section.split('\n')[2]);
    assert.match(section, /踩过的坑与事实：[\s\S]*索引还没建好时写的事实/u, '退回窗口计数时条目照常列出');
  } finally { f.close(); }
});

test('v11 计数语句：与列表同源的范围过滤 + 转义', () => {
  const stmt = buildCountStatement({
    box: "b'x",
    scope: { workspace: '/w/p', project, projects: ['*', project], projectRoots: { [project]: '/w/p' } },
  });
  assert.ok(stmt.includes("b.box = 'b''x'"), stmt);
  assert.ok(stmt.includes('COUNT(*)'), stmt);
  assert.ok(stmt.includes('GROUP BY t.value, s.value'), stmt);
  assert.ok(stmt.includes("p.value = 'p'"), '范围过滤必须和 list 的 memoryFilters 同源：' + stmt);
  assert.ok(stmt.trimEnd().endsWith(';'), '语句要能直接交给 /api/query/sql');
});
