/**
 * dsh-siyuan-notes — 契约 v12（2026-12-05）：先批次 A（手感）后批次 B（结构）。
 *
 * 依据 `notes/memory-2026-12-05-contract-v12.md` 的 §7「底线」九条：
 *   A1 state 显式结项 / A2 召回二段式与取词 / A3 候选过期出口
 *   B4 scope 与可见性 / B5 注入预算与按项目轮转 / B6 体检全库化与服务端搜索
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  MEMORY_LIMITS, MEMORY_STATUSES, recallTerms, rotateByProject, workspaceAncestorList, recallLine,
} from '../lib/memory.js';
import { applicableMemory, isWorkspaceAncestor, resolveMemoryScope } from '../lib/memory-policy.js';
import { memorySqlKernel } from './helpers/memory-sql-kernel.mjs';

const project = 'p';
const scope = { workspace: '/w/p', project, projects: ['*', project], projectRoots: { [project]: '/w/p' } };
const base = { project, scope, source: 'fixture:v12' };
const stateBody = (title, next = '继续推进') => `${title}\n- 下一步：${next}\n- 待决：无`;
const write = async (store, spec) => {
  const result = await store.write({ ...base, ...spec });
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.value;
};

// ─────────────────────────────────────────────────────────── A1：state 显式结项

test('v12 A1：MEMORY_STATUSES 含 closed，且不是 superseded 的别名', () => {
  assert.ok(MEMORY_STATUSES.includes('closed'), JSON.stringify(MEMORY_STATUSES));
  assert.ok(MEMORY_STATUSES.includes('superseded'), '旧状态必须保留');
});

test('v12 A1：done=true 写入 state → 新条目 closed，同主题旧 active 一并结项，注入不再出现旧条目', async () => {
  const f = memorySqlKernel();
  try {
    const first = await write(f.store, { type: 'state', topic: 'memory-plugin', body: stateBody('第一版：做到一半') });
    // 同主题再写一条 active：v11 的自动取代会先把第一条置 superseded——这是既有语义，不重复验证。
    const second = await write(f.store, { type: 'state', topic: 'memory-plugin', body: stateBody('第二版：继续做') });
    assert.equal(second.status, 'active');
    const closed = await write(f.store, { type: 'state', topic: 'memory-plugin', body: stateBody('全部完成', '无'), done: true });
    assert.equal(closed.status, 'closed', '结项记录本身是 closed');
    assert.deepEqual(closed.closedPrevious, [second.id], '当前 active 的那条要一并结项（已被取代的第一条保持 superseded）');
    assert.equal((await f.store.list({ status: 'superseded', scope, limit: 50 })).value.entries.some(entry => entry.id === first.id), true);
    // 注入里不该再有旧条目
    const section = await f.store.sectionText({ scope, force: true });
    assert.ok(!section.includes('第一版：做到一半'), '已结项的旧状态不该出现在注入里：' + section);
    assert.ok(!section.includes('第二版：继续做'), '刚被结项的 active 也不该出现在注入里：' + section);
    // byStatus：closed 单独计数，不计入 active
    const counts = (await f.store.statusCounts()).value;
    assert.equal(counts.active, 0, JSON.stringify(counts));
    assert.equal(counts.closed, 2, '结项记录 + 被结项的那条：' + JSON.stringify(counts));
  } finally { f.close(); }
});

test('v12 A1：done 只对 state 有效，别的类型报 invalid_done', async () => {
  const f = memorySqlKernel();
  try {
    const result = await f.store.write({ ...base, type: 'fact', body: '一条事实', done: true });
    assert.equal(result.ok, false, JSON.stringify(result));
    assert.equal(result.error.code, 'invalid_done', JSON.stringify(result.error));
  } finally { f.close(); }
});

test('v12 A1：closeState 只收 state，且只收 active；closed 不算 active、不进召回', async () => {
  const f = memorySqlKernel();
  try {
    const state = await write(f.store, { type: 'state', topic: 'cad-chat-rail', body: stateBody('聊天栏做完了') });
    const fact = await write(f.store, { type: 'fact', body: '一条事实' });
    const closed = await f.store.closeState({ id: state.id, expectedRevision: state.revision ?? undefined });
    assert.equal(closed.ok, true, JSON.stringify(closed));
    assert.equal(closed.value.status, 'closed');
    const again = await f.store.closeState({ id: state.id });
    assert.equal(again.ok, false, '已结项不能再结项：' + JSON.stringify(again));
    const wrongType = await f.store.closeState({ id: fact.id });
    assert.equal(wrongType.ok, false, 'fact 不能结项：' + JSON.stringify(wrongType));
    const recalled = await f.store.recall({ text: '聊天栏做完了', scope, limit: 12 });
    assert.ok(!recalled.value.entries.some(entry => entry.id === state.id), 'closed 不进召回');
    const counts = (await f.store.statusCounts()).value;
    assert.equal(counts.active, 1, '只剩 fact：' + JSON.stringify(counts));
    assert.equal(counts.closed, 1);
  } finally { f.close(); }
});

// ─────────────────────────────────────────────────────────── A2：召回二段式 + 取词

test('v12 A2：recallTerms 产出三元组（权重 2），并能丢弃「全是通用词」的三元组', () => {
  const terms = recallTerms('记忆插件用起来顺手吗');
  assert.ok(terms.some(term => term.text === '记忆插' && term.weight === 2), '要有「记忆插」这种三元组：' + JSON.stringify(terms));
  const generic = recallTerms('windows 工作区 html 这些通用词到底算不算');
  assert.ok(!generic.some(term => term.text === '工作区'), '「工作区」是通用二元组，不该出现：' + JSON.stringify(generic));
  assert.ok(!generic.some(term => term.text.startsWith('工作') || term.text.endsWith('作区')), '含通用二元组的三元组也要丢：' + JSON.stringify(generic));
});

test('v12 A2：弱相关二段式真的会触发（严格为 0 时），且严格非空时不混 weak', async () => {
  const f = memorySqlKernel();
  try {
    // 目标条目命中两个二元组「改得」「难用」→ 总分 2、词元 2 个：strict 不成立（无 weight>=3、总分<3），
    // 但弱段门槛是「≥2 词元且总分≥2」，必须命中并标 weak。这一条是独立复核抓到的死分支回归。
    // 用空格隔开的两个二元组（「改得」「难用」）避开三元组：总分 2、词元 2 个
    // → strict 不成立（无 weight>=3、总分<3），但弱段门槛「≥2 词元且总分≥2」必须命中并标 weak。
    const target = await write(f.store, { type: 'fact', body: '那段插件被改得难用，评审做了一半' });
    const weak = await f.store.recall({ text: '改得 难用', scope, limit: 12 });
    assert.equal(weak.ok, true, JSON.stringify(weak));
    assert.equal(weak.value.entries.length, 1, '弱段必须真的产出条目：' + JSON.stringify(weak.value));
    assert.equal(weak.value.entries[0].id, target.id);
    assert.equal(weak.value.entries[0].weak, true, '第二段必须标 weak：' + JSON.stringify(weak.value.entries[0]));
    assert.equal(weak.value.weak, true, '回包总标记也要有');
    assert.ok(recallLine(weak.value.entries[0]).includes('弱相关'), recallLine(weak.value.entries[0]));
    // 严格有结果时不混 weak：换成有 weight>=3 词元的查询。
    const strong = await f.store.recall({ text: '插件改得难用', scope, limit: 12 });
    assert.ok(strong.value.entries.length > 0, JSON.stringify(strong.value));
    assert.ok(strong.value.entries.every(entry => entry.weak !== true), '严格有结果时不能有弱相关：' + JSON.stringify(strong.value));
    assert.equal(strong.value.weak, false, '回包总标记不能是弱相关');
    // 单个二元组（总分 1）仍然静默——弱段不接单碎片。
    const single = await f.store.recall({ text: '难用', scope, limit: 12 });
    assert.equal(single.value.entries.length, 0, '单个二元组不该被召回：' + JSON.stringify(single.value));
  } finally { f.close(); }
});

test('v12 A2：打分文本包含 topic 与 project——主题名命中要能加分', async () => {
  const f = memorySqlKernel();
  try {
    const target = await write(f.store, { type: 'state', topic: 'memory-plugin', body: stateBody('本轮工作做完了') });
    const other = await write(f.store, { type: 'state', topic: 'cad-chat-rail', body: stateBody('另一个任务') });
    const recalled = await f.store.recall({ text: 'memory plugin 进展', scope, limit: 12 });
    assert.ok(recalled.value.entries.some(entry => entry.id === target.id), 'topic 命中要能召回：' + JSON.stringify(recalled.value));
    assert.ok(!recalled.value.entries.some(entry => entry.id === other.id), '无关条目不该被召回');
  } finally { f.close(); }
});

// ─────────────────────────────────────────────────────────── A3：候选过期出口

test('v12 A3：30 天前的候选可被撤销，30 天内的不动', async () => {
  const f = memorySqlKernel({ now: () => new Date(2026, 11, 5, 12, 0, 0).getTime() });
  try {
    // 2026-12-05 12:00 为 now；30 天前 cutoff = 2026-11-05 12:00（思源戳 20261105120000）。
    f.seed([
      { id: '20261101120000-0000001', body: '很老的候选', type: 'fact', project, workspace: '/w/p', status: 'candidate', confidence: 'inferred' },
      { id: '20261110120000-0000002', body: '还没到 30 天', type: 'fact', project, workspace: '/w/p', status: 'candidate', confidence: 'inferred' },
      { id: '20261201120000-0000003', body: '更新的候选', type: 'fact', project, workspace: '/w/p', status: 'candidate', confidence: 'inferred' },
    ]);
    const result = await f.store.expireCandidates({ days: 30, scope });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.value.expired, 1, '只有 11-01 那条超过 30 天：' + JSON.stringify(result.value));
    assert.deepEqual(result.value.ids, ['20261101120000-0000001']);
    const left = await f.store.list({ status: 'candidate', scope, limit: 50 });
    assert.deepEqual(left.value.entries.map(entry => entry.id).sort(), ['20261110120000-0000002', '20261201120000-0000003'], '30 天内的候选必须留下');
  } finally { f.close(); }
});

// ─────────────────────────────────────────────────────────── B4：scope 与可见性

test('v12 B4：isWorkspaceAncestor 按目录边界判断（cz2 不是 cz 的祖先）', () => {
  assert.equal(isWorkspaceAncestor('d:/augment-projects/cz', 'd:/augment-projects/cz/dsh-plugins'), true);
  assert.equal(isWorkspaceAncestor('d:/augment-projects/cz', 'd:/augment-projects/cz2/dsh-plugins'), false);
  assert.equal(isWorkspaceAncestor('d:/augment-projects/cz', 'd:/augment-projects/cz'), false, '自己不算自己的祖先');
  assert.equal(isWorkspaceAncestor('d:/', 'd:/augment-projects'), false, '盘符根不算祖先');
});

test('v12 B4：`*` 条目在子目录工作区可见，在兄弟前缀目录不可见', () => {
  const entry = { project: '*', workspace: 'd:/augment-projects/cz' };
  assert.equal(applicableMemory(entry, { workspace: 'd:/augment-projects/cz/dsh-plugins', project: 'dsh-plugins', projectRoots: { 'dsh-plugins': 'd:/augment-projects/cz/dsh-plugins' } }), true, '子目录要看到父工作区的通用记忆');
  assert.equal(applicableMemory(entry, { workspace: 'd:/augment-projects/cz2', project: 'x', projectRoots: {} }), false, '同前缀的兄弟目录不能看到');
  assert.equal(applicableMemory(entry, { workspace: 'd:/augment-projects/cz', project: '*', projectRoots: {} }), true, '同一工作区当然可见');
});

test('v12 B4：workspaceAncestorList 只列到「盘符 + 一级目录」，不含盘符根', () => {
  const list = workspaceAncestorList('d:/augment-projects/cz/dsh-plugins');
  assert.deepEqual(list, ['d:/augment-projects/cz/dsh-plugins', 'd:/augment-projects/cz', 'd:/augment-projects'], JSON.stringify(list));
  assert.ok(!list.includes('d:'), '盘符根不能当可见范围');
});

test('v12 B4：resolveMemoryScope 给出 container（父目录不是项目时用它）', async () => {
  // 不能写死本机绝对路径：快照会按脱敏表替换盘符与工作区名，测试要跟着真实目录走。
  // 用「一个带 package.json 的临时项目 + 它的父目录」构造场景。
  const path = await import('node:path');
  const os = await import('node:os');
  const fs = await import('node:fs/promises');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-v12-scope-'));
  try {
    const projectDir = path.join(root, 'child-project');
    await fs.mkdir(projectDir, { recursive: true });
    await fs.writeFile(path.join(projectDir, 'package.json'), '{"name":"child-project"}\n');
    const child = await resolveMemoryScope(projectDir);
    assert.equal(child.project, 'child-project');
    assert.equal(child.container, child.workspace.replace(/\/child-project$/u, ''), '父目录不是项目 → container 是父目录：' + JSON.stringify(child));
    const parent = await resolveMemoryScope(root);
    assert.equal(parent.project, '*', '根目录不是项目 → project 为 *');
    assert.equal(parent.container, parent.workspace, '根目录自己就是容器');
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

// ─────────────────────────────────────────────────────────── B5：注入预算与按项目轮转

test('v12 B5：预算提到 2800，且 rotateByProject 让多项目都拿到名额', () => {
  assert.equal(MEMORY_LIMITS.sectionMaxChars, 2800);
  const entries = [
    { id: 'a1', project: 'a' }, { id: 'a2', project: 'a' }, { id: 'a3', project: 'a' },
    { id: 'b1', project: 'b' }, { id: 'b2', project: 'b' },
  ];
  const rotated = rotateByProject(entries).map(entry => entry.id);
  assert.deepEqual(rotated.slice(0, 2), ['a1', 'b1'], '每个项目第一条先出：' + JSON.stringify(rotated));
  assert.deepEqual(rotated.slice(2, 4), ['a2', 'b2']);
  assert.deepEqual(rotateByProject([{ id: 'x', project: 'a' }]).map(entry => entry.id), ['x'], '单项目保持原序');
});

test('v12 B5：注入里「当前状态」来自 ≥2 个项目（数据够时），总长 ≤ 2800', async () => {
  const f = memorySqlKernel();
  const wide = { workspace: '/w', project: '*', projects: ['*', 'a', 'b'], projectRoots: { a: '/w/a', b: '/w/b' } };
  try {
    const w = async spec => {
      const result = await f.store.write({ ...spec, scope: wide, source: 'fixture:v12' });
      assert.equal(result.ok, true, JSON.stringify(result));
      return result.value;
    };
    for (let index = 0; index < 4; index += 1) await w({ type: 'state', project: 'a', topic: 'task-a', body: stateBody('A 的第 ' + index + ' 步') });
    for (let index = 0; index < 2; index += 1) await w({ type: 'state', project: 'b', topic: 'task-b', body: stateBody('B 的第 ' + index + ' 步') });
    const section = await f.store.sectionText({ scope: wide, force: true });
    assert.ok(section.length <= 2800, '预算 2800 以内，实际 ' + section.length);
    const stateBlock = section.split('当前状态：')[1]?.split('\n偏好：')[0] ?? '';
    assert.ok(stateBlock.includes('- a') && stateBlock.includes('- b'), '两个项目都要有状态：' + stateBlock);
  } finally { f.close(); }
});

// ─────────────────────────────────────────────────────────── B6：体检全库化 + 服务端搜索

test('v12 B6：checkup({full:true}) 扫全库（>200 条时 complete=true 且 total=全库）', async () => {
  const f = memorySqlKernel();
  const localScope = { workspace: '/w/p', project, projects: ['*', project], projectRoots: { [project]: '/w/p' } };
  try {
    const rows = Array.from({ length: 260 }, (_, index) => ({
      id: '20261109120000-' + String(index).padStart(7, '0'), body: '事实第 ' + index + ' 条：细节',
      type: 'fact', project, workspace: '/w/p', status: 'active', confidence: 'stated',
    }));
    f.seed(rows);
    const full = await f.store.checkup({ scope: localScope, full: true });
    assert.equal(full.ok, true, JSON.stringify(full));
    assert.equal(full.value.complete, true, '全库模式必须扫完：' + JSON.stringify({ complete: full.value.complete, total: full.value.total }));
    assert.equal(full.value.total, 260, 'total 是全库条数');
    assert.deepEqual(full.value.incomplete, [], '扫全库后没有「未检查项」');
  } finally { f.close(); }
});

test('v12 B6：list 的 q 参数做服务端过滤（正文/项目/主题），分页仍可用', async () => {
  const f = memorySqlKernel();
  try {
    await write(f.store, { type: 'fact', body: '记忆插件的召回问题已修' });
    await write(f.store, { type: 'fact', body: '完全不同的一条：CAD 标注' });
    await write(f.store, { type: 'fact', topic: 'memory-plugin', body: '另一条主题命中' });
    const hits = await f.store.list({ scope, q: '记忆插件', limit: 50 });
    assert.equal(hits.ok, true, JSON.stringify(hits));
    assert.equal(hits.value.entries.length, 1, '只该命中正文里带「记忆插件」的那条：' + JSON.stringify(hits.value.entries.map(entry => entry.statement)));
    const byTopic = await f.store.list({ scope, q: 'memory-plugin', limit: 50 });
    assert.equal(byTopic.value.entries.length, 1, '主题命中也要能搜到：' + JSON.stringify(byTopic.value.entries));
  } finally { f.close(); }
});

// ─────────────────────────────────────────── P0/P1 回归（独立复核抓到的洞）

test('v12 P0：done 写入失败后重试会补收旧状态，不留孤儿 closed（失败注入）', async () => {
  const f = memorySqlKernel();
  try {
    const first = await write(f.store, { type: 'state', topic: 'memory-plugin', body: stateBody('第一版做到一半') });
    // 第一次结项：在写属性那一刀注入失败，制造「新块已 append、属性未确认」的真实失败路径。
    let injected = false;
    f.control.before = (api, payload) => {
      if (!injected && api.endsWith('/setBlockAttrs') && String(payload?.attrs?.['custom-mem-status'] ?? '') === 'closed') {
        injected = true;
        return { ok: false, error: { code: 'offline', message: '模拟属性写失败' } };
      }
      return undefined;
    };
    const failed = await f.store.write({ ...base, type: 'state', topic: 'memory-plugin', body: stateBody('全部完成', '无'), done: true });
    assert.equal(failed.ok, false, '第一次结项必须失败：' + JSON.stringify(failed));
    f.control.before = null;
    // 旧状态仍在 active（失败不算数），符合「失败即回滚」。
    const beforeRetry = await f.store.list({ status: 'active', scope, limit: 50 });
    assert.ok(beforeRetry.value.entries.some(entry => entry.id === first.id), '失败后旧状态应仍是 active：' + JSON.stringify(beforeRetry.value.entries.map(entry => [entry.id, entry.status])));
    // 重试同一正文：必须补收旧状态，且新条目是 closed。
    const retried = await f.store.write({ ...base, type: 'state', topic: 'memory-plugin', body: stateBody('全部完成', '无'), done: true });
    assert.equal(retried.ok, true, '重试必须成功：' + JSON.stringify(retried));
    assert.equal(retried.value.status, 'closed');
    assert.deepEqual(retried.value.closedPrevious, [first.id], '重试要补收旧状态：' + JSON.stringify(retried.value));
    const after = await f.store.list({ id: first.id, scope, limit: 5 });
    const live = await f.store.list({ status: 'active', scope, limit: 50 });
    assert.equal(live.value.entries.length, 0, '重试后不该残留 active：' + JSON.stringify(live.value.entries.map(entry => [entry.id, entry.status])));
    assert.ok((await f.store.statusCounts()).value.closed >= 2, '结项记录 + 被收的旧状态：' + JSON.stringify((await f.store.statusCounts()).value));
  } finally { f.close(); }
});

test('v12 P0：`*` 写入落点是 container（子目录写通用记忆落在父工作区）', async () => {
  const f = memorySqlKernel();
  try {
    const wide = { workspace: '/w/child', container: '/w', project: 'child', projects: ['*', 'child'], projectRoots: { child: '/w/child' } };
    const result = await f.store.write({ type: 'fact', project: '*', body: '通用记忆要落在容器目录', scope: wide, source: 'fixture:v12' });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.value.placement.workspace, '/w', '落点必须是 container 而不是子目录：' + JSON.stringify(result.value.placement));
    // 显式传 workspace 时不走 container（面板/用户指定优先）。
    const explicit = await f.store.write({ type: 'fact', project: '*', body: '显式指定工作区', workspace: '/w/child', scope: wide, source: 'fixture:v12' });
    assert.equal(explicit.value.placement.workspace, '/w/child', '显式范围优先：' + JSON.stringify(explicit.value.placement));
  } finally { f.close(); }
});

test('v12 P1：候选 >200 条时过期清理仍能扫到窗口外的老候选，remaining 如实', async () => {
  const f = memorySqlKernel({ now: () => new Date(2026, 11, 5, 12, 0, 0).getTime() });
  try {
    const rows = [];
    // 210 条「新」候选（9 天内）+ 50 条「很老」候选（60 天前）——老候选全在 200 条窗口外。
    for (let index = 0; index < 210; index += 1) rows.push({ id: '20261127120000-' + String(index).padStart(7, '0'), body: '新候选 ' + index, type: 'fact', project, workspace: '/w/p', status: 'candidate', confidence: 'inferred' });
    for (let index = 0; index < 50; index += 1) rows.push({ id: '20261006120000-' + String(index).padStart(7, '0'), body: '老候选 ' + index, type: 'fact', project, workspace: '/w/p', status: 'candidate', confidence: 'inferred' });
    f.seed(rows);
    const result = await f.store.expireCandidates({ days: 30, scope });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.value.expired, 50, '50 条老候选全部要能清到：' + JSON.stringify(result.value));
    assert.equal(result.value.remaining, 0, 'remaining 要如实：' + JSON.stringify(result.value));
    const left = await f.store.list({ status: 'candidate', scope, limit: 200 });
    assert.equal(left.value.entries.length, 200, '新候选不受影响');
  } finally { f.close(); }
});

test('v12 P1：体检 full 模式在「有未进索引的写穿条目」时也不漏 SQL 行', async () => {
  const f = memorySqlKernel();
  const localScope = { workspace: '/w/p', project, projects: ['*', project], projectRoots: { [project]: '/w/p' } };
  try {
    const rows = Array.from({ length: 260 }, (_, index) => ({
      id: '20261109120000-' + String(index).padStart(7, '0'), body: '事实第 ' + index + ' 条：细节',
      type: 'fact', project, workspace: '/w/p', status: 'active', confidence: 'stated',
    }));
    f.seed(rows);
    // 让「第一次」SQL 停更：随后写入的条目只存在写穿缓存里，第一页会被它顶掉一条 SQL 行。
    // 之后恢复索引，模拟「刚写完那一小段时间」——这正是体检按钮最容易被点的时机。
    let offline = true;
    f.control.before = (api) => (offline && api.endsWith('/sql') ? { ok: true, value: { code: 0, data: [] } } : undefined);
    const fresh = await f.store.write({ ...base, type: 'fact', body: '刚写完还没进索引的一条' });
    assert.equal(fresh.ok, true, JSON.stringify(fresh));
    offline = false;
    const report = await f.store.checkup({ scope: localScope, full: true });
    assert.equal(report.ok, true, JSON.stringify(report));
    assert.equal(report.value.total, 260, '不能因为写穿条目顶掉 SQL 行而少扫：' + JSON.stringify({ total: report.value.total, complete: report.value.complete }));
    assert.equal(report.value.complete, true, '扫完必须报完整');
  } finally { f.close(); }
});

test('v12 P1：byStatus 跟随 project 筛选（不再永远全库口径）', async () => {
  const f = memorySqlKernel();
  try {
    const wide = { workspace: '/w', project: '*', projects: ['*', 'a', 'b'], projectRoots: { a: '/w/a', b: '/w/b' } };
    const w = async spec => { const r = await f.store.write({ ...spec, scope: wide, source: 'fixture:v12' }); assert.equal(r.ok, true, JSON.stringify(r)); };
    await w({ type: 'fact', project: 'a', body: 'A 的事实' });
    await w({ type: 'fact', project: 'b', body: 'B 的事实' });
    const all = (await f.store.statusCounts()).value;
    assert.equal(all.active, 2, JSON.stringify(all));
    const onlyA = (await f.store.statusCounts({ project: 'a' })).value;
    assert.equal(onlyA.active, 1, 'project=a 只该数 A：' + JSON.stringify(onlyA));
  } finally { f.close(); }
});

test('v12 P2：深目录（>3 层）里父工作区的 `*` 条目仍可见', async () => {
  const deep = { workspace: 'd:/a/b/c/d/e', project: 'e', projects: ['*', 'e'], projectRoots: { e: 'd:/a/b/c/d/e' } };
  assert.equal(applicableMemory({ project: '*', workspace: 'd:/a' }, deep), true, 'JS 判可见');
  const ancestors = workspaceAncestorList('d:/a/b/c/d/e');
  assert.ok(ancestors.includes('d:/a'), 'SQL 祖先列表必须包含 d:/a：' + JSON.stringify(ancestors));
  assert.ok(!ancestors.includes('d:'), '仍不含盘符根');
});




test('v12 P1-7：>6 条同主题脏 active 也能一次结项收完', async () => {
  const f = memorySqlKernel();
  try {
    // 直接 seed 8 条同主题 active（真实库里历史脏数据就是这样：同 topic 多条 active）。
    // 走 write 路径的话每条都会自动取代上一条，永远只有 1 条 active，测不到上限。
    const ids = Array.from({ length: 8 }, (_, index) => '20261109120000-' + String(index + 500).padStart(7, '0'));
    f.seed(ids.map((id, index) => ({ id, body: stateBody('第 ' + index + ' 条旧的'), type: 'state', project, workspace: '/w/p', topic: 'dirty-topic', status: 'active', confidence: 'stated' })));
    const closed = await write(f.store, { type: 'state', topic: 'dirty-topic', body: stateBody('全部完成', '无'), done: true });
    assert.equal(closed.closedPrevious.length, 8, '8 条旧 active 必须全收，而不是被 6 条上限截断：' + JSON.stringify(closed.closedPrevious));
    const live = await f.store.list({ status: 'active', scope, limit: 100 });
    assert.equal(live.value.entries.length, 0, '不该残留 active：' + JSON.stringify(live.value.entries.map(entry => [entry.id, entry.status])));
  } finally { f.close(); }
});

test('v12 P2-8：recallTerms 词元上限 16', () => {
  const long = '记忆插件用起来顺手吗我们当前基于思源笔记插件写的还有更多更多更多的中文内容要不要优化一下';
  assert.equal(recallTerms(long).length, 16, '契约 §2.1：词元上限仍 16');
});

test('v12 P2-9b：POSIX 祖先表保留前导斜杠', () => {
  const list = workspaceAncestorList('/w/cz/dsh-plugins');
  assert.deepEqual(list, ['/w/cz/dsh-plugins', '/w/cz', '/w'], JSON.stringify(list));
});

test('v12 P2-10：done + 显式 supersedes 给明确错误，而不是 candidate_cannot_supersede', async () => {
  const f = memorySqlKernel();
  try {
    const other = await write(f.store, { type: 'fact', body: '一条无关事实' });
    const result = await f.store.write({ ...base, type: 'state', topic: 'memory-plugin', body: stateBody('全部完成', '无'), done: true, supersedes: [other.id] });
    assert.equal(result.ok, false, JSON.stringify(result));
    assert.equal(result.error.code, 'invalid_done', '要报 invalid_done 而不是 candidate_cannot_supersede：' + JSON.stringify(result.error));
  } finally { f.close(); }
});


