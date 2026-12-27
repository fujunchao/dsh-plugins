/**
 * DSH 0.4.0-rc.1 适配回归：
 *   - dsh-subagent 移除 outputSchema / result.structured 后，dispatch 不再传递/读取它们；
 *   - 结构化阶段统一走 extractJson(text) + 轻量校验（parseOutline / parseReview / parseFrame）；
 *   - research_member 的 review 分支用本地 structured 字段保留渲染，解析失败时不崩；
 *   - Workspace 不再有 .path，resolveWorkspaceRoot 走 environments.mainDirectory + header.cwd。
 *
 * 运行前置：先构建（tsc + tsdown）→ `node --test test/*.test.js`。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dispatchMember, extractJson, parseFrame, parseOutline, parseReview } from '../lib/dispatch.js'
import { apply, resolveWorkspaceRoot } from '../lib/index.js'

// ───────────────────────── extractJson ─────────────────────────

test('extractJson: 纯 JSON / 围栏 / 前后说明文字 / 杂散花括号 / 字符串内的花括号', () => {
  assert.deepEqual(extractJson('{"a":1}'), { a: 1 })
  assert.deepEqual(extractJson('前言\n```json\n{"a":2}\n```\n后记'), { a: 2 })
  assert.deepEqual(extractJson('先说一句 {不是 JSON}，然后才是 {"title":"T","sections":["a"]} 完'), { title: 'T', sections: ['a'] })
  assert.deepEqual(extractJson('{"text":"a } b { c","n":1}'), { text: 'a } b { c', n: 1 })
  // 前一个围栏不是 JSON，后一个才是
  assert.deepEqual(extractJson('```text\nnot json\n```\n```json\n{"ok":true}\n```'), { ok: true })
  // 尾逗号容错
  assert.deepEqual(extractJson('{"a":1, "list":[1,2,],}'), { a: 1, list: [1, 2] })
})

test('extractJson: 没有任何可解析 JSON 对象时抛错（不返回半成品）', () => {
  assert.throws(() => extractJson('模型只说了一段话，没有 JSON'), /no parseable JSON object/)
  assert.throws(() => extractJson('{"broken": '), /no parseable JSON object/)
  assert.throws(() => extractJson(undefined), /no parseable JSON object/)
})

// ───────────────────────── 轻量校验：大纲 / 审稿 / 框架 ─────────────────────────

test('parseOutline: 解析并校验 title/sections/parallel；支持对象数组与围栏', () => {
  const parsed = parseOutline('```json\n{"title":" 报告 ","sections":[{"title":"第一章"},"第二章","  "],"parallel":true,"rationale":"独立"}\n```')
  assert.equal(parsed.title, '报告')
  assert.deepEqual(parsed.sections, ['第一章', '第二章'])
  assert.equal(parsed.parallel, true)
  assert.equal(parsed.rationale, '独立')
})

test('parseOutline: 缺 title 或 sections 为空 → 抛错（由编排器走 3 章占位降级）', () => {
  assert.throws(() => parseOutline('{"sections":["a"]}'), /no title/)
  assert.throws(() => parseOutline('{"title":"T","sections":[]}'), /no sections/)
  assert.throws(() => parseOutline('not json'), /no parseable JSON/)
})

test('parseReview: verdict 归一化（小写 pass → PASS），缺数组补 []，字符串列表容错', () => {
  const upper = parseReview('结论如下：\n```json\n{"verdict":" pass ","must_fix":["补来源", 3, ""],"suggestions":"建议一条"}\n```')
  assert.equal(upper.verdict, 'PASS')
  assert.deepEqual(upper.must_fix, ['补来源', '3'])
  assert.deepEqual(upper.suggestions, ['建议一条'])
  assert.deepEqual(upper.carry_over, [])

  const revise = parseReview('{"verdict":"REVISE","must_fix":["a"],"suggestions":[],"carry_over":["b"]}')
  assert.equal(revise.verdict, 'REVISE')
  assert.deepEqual(revise.carry_over, ['b'])
})

test('parseReview: 非 JSON / 非对象 / 无审稿字段 → 抛错；无 verdict 但有条目 → verdict 留空不崩', () => {
  assert.throws(() => parseReview('not json'), /no parseable JSON/)
  assert.throws(() => parseReview('[1,2]'), /review output is not a JSON object/)
  assert.throws(() => parseReview('{"foo":1}'), /no review fields/)
  const noVerdict = parseReview('{"must_fix":["x"]}')
  assert.equal(noVerdict.verdict, '')
  assert.deepEqual(noVerdict.must_fix, ['x'])
  assert.deepEqual(noVerdict.suggestions, [])
})

test('parseFrame: 要求三段正文为字符串；sources 缺省为 []；缺字段 → 抛错', () => {
  const frame = parseFrame('```json\n{"table_of_contents":"1. A","introduction":"引言","conclusion":"结论","sources":["s1"]}\n```')
  assert.equal(frame.table_of_contents, '1. A')
  assert.deepEqual(frame.sources, ['s1'])
  const noSources = parseFrame('{"table_of_contents":"目录","introduction":"引言","conclusion":"结论"}')
  assert.deepEqual(noSources.sources, [])
  assert.throws(() => parseFrame('{"table_of_contents":"目录","introduction":"引言"}'), /missing required sections/)
  assert.throws(() => parseFrame('not json'), /no parseable JSON/)
})

// ───────────────────────── dispatch: 无 outputSchema / 无 structured ─────────────────────────

function fakeSubagent(text, extra = {}) {
  const calls = []
  return {
    calls,
    async startActivation(spec) {
      calls.push(spec)
      return {
        result: Promise.resolve({ output: [{ type: 'text', text }, { type: 'reasoning', text: '思考过程' }], stopReason: 'completed', ...extra }),
        dispose: async () => {},
      }
    },
  }
}

test('dispatchMember: 不再向 startActivation 传 outputSchema，结果对象不带 structured', async () => {
  const subagents = fakeSubagent('{"verdict":"PASS"}', { structured: { legacy: true } })
  const ctx = { subagents }
  const result = await dispatchMember(ctx, {
    parent: {},
    signal: new AbortController().signal,
    role: 'draft-reviewer',
    label: '测试成员',
    task: '审查',
    forceJson: true,
    // 旧调用方即使多传，也只会被忽略（类型上已删除）
    outputSchema: { type: 'object' },
  })
  assert.equal(subagents.calls.length, 1)
  assert.equal('outputSchema' in subagents.calls[0], false, 'startActivation spec 不应出现 outputSchema')
  assert.equal('structured' in result, false, 'DispatchResult 不应携带 structured')
  assert.equal(result.ok, true)
  assert.equal(result.text, '{"verdict":"PASS"}', '只取 text 块，忽略 reasoning 块')
  assert.equal(result.stopReason, 'completed')
})

test('dispatchMember: 模型输出非 JSON 也不在做解析 —— dispatch 只回传文本', async () => {
  const subagents = fakeSubagent('纯文本回答')
  const result = await dispatchMember({ subagents }, {
    parent: {}, signal: new AbortController().signal, role: 'topic-researcher', label: 'x', task: 't',
  })
  assert.equal(result.ok, true)
  assert.equal(result.text, '纯文本回答')
  assert.equal('structured' in result, false)
})

// ───────────────────────── resolveWorkspaceRoot（rc.1） ─────────────────────────

function makeRegistry() {
  const calls = []
  return {
    calls,
    registry: {
      list: () => [
        { id: 'w1', title: '项目一', sessionIds: ['s1'], defaultEnvironmentId: 'env1' },
        { id: 'w2', title: '项目二', sessionIds: ['s2', 's3'], defaultEnvironmentId: 'env2' },
      ],
      environments: {
        mainDirectory(id) {
          calls.push(id)
          if (id === 'env1') return 'D:\\ws\\one'
          if (id === 'env2') return 'D:\\ws\\two'
          throw new Error(`unknown environment ${id}`)
        },
      },
    },
  }
}

test('resolveWorkspaceRoot: 先按 sessionId 命中 sessionIds，再取最后一个 workspace', () => {
  const { registry } = makeRegistry()
  const ctx = { workspaceRegistry: registry }
  assert.equal(resolveWorkspaceRoot(ctx, { session: { id: 's1', header: { cwd: 'C:\\fallback' } } }), 'D:\\ws\\one')
  assert.equal(resolveWorkspaceRoot(ctx, { session: { id: 's3', header: { cwd: 'C:\\fallback' } } }), 'D:\\ws\\two')
  // 未命中任何 sessionIds → 最后一项
  assert.equal(resolveWorkspaceRoot(ctx, { session: { id: 'unknown', header: { cwd: 'C:\\fallback' } } }), 'D:\\ws\\two')
  assert.equal(resolveWorkspaceRoot(ctx, undefined), 'D:\\ws\\two')
})

test('resolveWorkspaceRoot: registry 不可用 / mainDirectory 抛错 / 旧 Workspace.path 形态 → 回退 header.cwd', () => {
  const agent = { session: { id: 's1', header: { cwd: 'D:\\from-header' } } }
  // environments 缺失
  assert.equal(resolveWorkspaceRoot({ workspaceRegistry: { list: () => [{ sessionIds: ['s1'], defaultEnvironmentId: 'env1' }] } }, agent), 'D:\\from-header')
  // mainDirectory 抛错
  assert.equal(resolveWorkspaceRoot({ workspaceRegistry: { list: () => [{ sessionIds: ['s1'], defaultEnvironmentId: 'missing' }], environments: { mainDirectory() { throw new Error('ENVIRONMENT_UNKNOWN') } } } }, agent), 'D:\\from-header')
  // 旧 rc.5 形态：只有 .path、没有 defaultEnvironmentId（rc.1 已不存在，不应再被采用）
  assert.equal(resolveWorkspaceRoot({ workspaceRegistry: { list: () => [{ path: 'D:\\legacy-path', sessionIds: ['s1'] }] } }, agent), 'D:\\from-header')
  // registry 完全缺失
  assert.equal(resolveWorkspaceRoot({}, agent), 'D:\\from-header')
})

test('resolveWorkspaceRoot: 没有 header.cwd 时最终回退 process.cwd()', () => {
  assert.equal(resolveWorkspaceRoot({}, { session: { id: 's1', header: {} } }), process.cwd())
  assert.equal(resolveWorkspaceRoot({}, undefined), process.cwd())
})

// ───────────────────────── research_member: 本地 structured + 失败不崩 ─────────────────────────

function fakeToolContext(subagents) {
  const tools = new Map()
  const ctx = {
    subagents,
    effect(fn) { fn() },
    tools: { register(tool) { tools.set(tool.name, tool); return () => {} } },
    inject() { /* 无 webServer 的 headless 轮廓 */ },
    logger: { info() {}, warn() {} },
  }
  apply(ctx, { maxChapters: 5, reportsDir: 'reports' })
  return { ctx, tools }
}

test('research_member review: 解析成功时返回本地 structured 与 verdict，且 dispatch 无 outputSchema', async () => {
  const subagents = fakeSubagent('```json\n{"verdict":"REVISE","must_fix":["补来源"],"suggestions":["精简"],"carry_over":["下章补数据"]}\n```')
  const { tools } = fakeToolContext(subagents)
  const tool = tools.get('research_member')
  assert.ok(tool, '应注册 research_member 工具')
  const exec = { agent: { session: { id: 's1', header: { cwd: 'D:\\ws' } } }, signal: new AbortController().signal }
  const result = await tool.execute({ action: 'review', draft: '待审草稿' }, exec)
  assert.equal(result.ok, true)
  assert.equal(result.verdict, 'REVISE')
  assert.deepEqual(result.structured, { verdict: 'REVISE', must_fix: ['补来源'], suggestions: ['精简'], carry_over: ['下章补数据'] })
  assert.equal(subagents.calls.length, 1)
  assert.equal('outputSchema' in subagents.calls[0], false, 'review 调度不应再传 outputSchema')

  // 渲染仍能列出结构化条目
  const rendered = tool.output.render({}, result)
  assert.match(rendered[0].text, /补来源/)
  assert.match(rendered[0].text, /下章补数据/)
})

test('research_member review: 输出不是 JSON → ok=true、verdict=""、无 structured、不崩', async () => {
  const subagents = fakeSubagent('这不是 JSON，只是一段评审意见')
  const { tools } = fakeToolContext(subagents)
  const tool = tools.get('research_member')
  const exec = { agent: { session: { id: 's1', header: { cwd: 'D:\\ws' } } }, signal: new AbortController().signal }
  const result = await tool.execute({ action: 'review', draft: '待审草稿' }, exec)
  assert.equal(result.ok, true)
  assert.equal(result.verdict, '')
  assert.equal(result.structured, undefined)
  assert.equal(result.text, '这不是 JSON，只是一段评审意见')
  const rendered = tool.output.render({}, result)
  assert.match(rendered[0].text, /完成/)
})

test('research_member frame: 合法 JSON → 本地 structured；非法文本 → 仍回传原文不崩', async () => {
  const frameText = '{"table_of_contents":"1. A","introduction":"引言","conclusion":"结论","sources":["s1"]}'
  const ok = fakeToolContext(fakeSubagent(frameText))
  const exec = { agent: { session: { id: 's1', header: { cwd: 'D:\\ws' } } }, signal: new AbortController().signal }
  const okResult = await ok.tools.get('research_member').execute({ action: 'frame', title: 'T', chaptersText: '正文' }, exec)
  assert.equal(okResult.ok, true)
  assert.equal(okResult.verdict, '')
  assert.equal(okResult.structured.table_of_contents, '1. A')
  assert.deepEqual(okResult.structured.sources, ['s1'])

  const bad = fakeToolContext(fakeSubagent('模型返回了 markdown 而不是 JSON'))
  const badResult = await bad.tools.get('research_member').execute({ action: 'frame', title: 'T', chaptersText: '正文' }, exec)
  assert.equal(badResult.ok, true)
  assert.equal(badResult.structured, undefined)
  assert.equal(badResult.text, '模型返回了 markdown 而不是 JSON')
})

// ───────────────────────── deep_research quick 端到端：降级语义 + rc.1 工作区根落盘 ─────────────────────────

/** 合格章节成稿（形态同 assess.test.js 的 buildGoodChapter，按章节号参数化）。 */
function buildGoodChapter(n = 1) {
  const prose = `**编年方法与锚点。** 原作不设绝对纪年，本章以"木叶历"（以建村为元年）为轴：月日层面取官方人物档案直接记载的生日与明载日期（表中标"确定"）；年份数值层面只能依托设定集年龄链与官方相对表述推算（表中标"推算"）。可用锚点有三套口径：《阵之书》体系下正篇开篇约为木叶62年 ([知乎·关于阵之书的时间问题](https://zhuanlan.zhihu.com/p/34754667))；《临之书》口径为开篇约木叶60年 ([Narutopedia — Geography](https://naruto.fandom.com/wiki/Geography))；社群整理的编年表则以第四次忍界大战结束为木叶64年 ([Narutoverse Historian — Timeline](https://narutoversehistorian.wordpress.com/naruto-timeline-and-birthdays/))。三套口径的换算差异在本章表中逐条注明。`
  const rows = Array.from({ length: 8 }, (_, i) =>
    `| 事件${i + 1}描述 | 木叶${40 + i}年（推算） | 漫画第${100 + i}话 | 角色${i + 1} | 事件简述：${'剧情推进'.repeat(4)} | 推算 | 依据设定集年龄链换算 |`,
  ).join('\n')
  const table = `| 事件名称 | 发生日期 | 所属篇章 | 主要角色 | 事件简述 | 日期性质 | 推断依据 |\n|---|---|---|---|---|---|---|\n${rows}`
  return `## 第${n}章 木叶建村前史编年\n\n${prose}\n\n${prose}\n\n### 数据摘要\n\n${table}\n\n### 关键发现\n- 关键发现一：木叶纪年为社群推算体系 ([Episode Table](https://example.com/episode-table))\n- 关键发现二：官方仅给出相对表述\n\n【本章小结】\n本章以三套口径交叉锚定木叶纪年，覆盖建村至九尾之乱的里程碑。\n\n## 本章新增来源\n1. [知乎·关于阵之书的时间问题](https://zhuanlan.zhihu.com/p/34754667) — 阵之书口径\n2. [Narutopedia — Geography](https://naruto.fandom.com/wiki/Geography) — 官方历史脉络\n3. [Narutoverse Historian — Timeline](https://narutoversehistorian.wordpress.com/naruto-timeline-and-birthdays/) — 逐年编年表\n4. [百度百科·忍界大战](https://baike.baidu.com/item/x) — 战争起止\n5. [萌娘百科 — 火影忍者](https://moegirl.uk/x) — 剧情梗概`
}

function fakeDeepResearchSubagent() {
  const calls = []
  return {
    calls,
    async startActivation(spec) {
      calls.push(spec)
      const label = String(spec.label ?? '')
      let text
      if (label.includes('初步调研')) {
        text = `初调摘要：本课题围绕木叶纪年展开，覆盖建村、三次忍界大战与九尾之乱等关键节点 ([来源A](https://a.example.com/a)) ([来源B](https://b.example.com/b)) ([来源C](https://c.example.com/c)) ([来源D](https://d.example.com/d)) ([来源E](https://e.example.com/e)) ([来源F](https://f.example.com/f)) ([来源G](https://g.example.com/g)) ([来源H](https://h.example.com/h)) ([来源I](https://i.example.com/i))。`
      } else if (label.includes('大纲规划')) {
        text = '这次没有按 JSON 输出，只是一段说明文字。' // → Phase 2 降级为 3 章占位大纲
      } else if (label.includes('报告框架')) {
        text = '框架也不是 JSON。' // → Phase 4 降级为占位框架
      } else if (label.includes('发布输出')) {
        text = '# 深度研究报告\n\n最终报告正文 [来源A](https://a.example.com/a)\n'
      } else if (label.includes('谭溯源·第')) {
        const n = Number(label.match(/第(\d+)章/)?.[1] ?? 1)
        text = buildGoodChapter(n)
      } else {
        text = '{}'
      }
      return {
        result: Promise.resolve({ output: [{ type: 'text', text }], stopReason: 'completed' }),
        dispose: async () => {},
      }
    },
  }
}

test('deep_research(quick) 端到端：无 outputSchema 调度；大纲/框架解析失败走原降级；报告落在 rc.1 mainDirectory 下', async () => {
  const wsRoot = await mkdtemp(join(tmpdir(), 'dsh-rt-rc1-'))
  try {
    const subagents = fakeDeepResearchSubagent()
    const { tools } = fakeToolContext(subagents)
    // 用 rc.1 形态的 workspaceRegistry：无 .path，只有 defaultEnvironmentId + environments.mainDirectory
    const ctx = {
      subagents,
      effect(fn) { fn() },
      tools: { register(tool) { tools.set(tool.name, tool); return () => {} } },
      inject() {},
      logger: { info() {}, warn() {} },
      workspaceRegistry: {
        list: () => [{ id: 'w1', title: '项目一', sessionIds: ['s1'], defaultEnvironmentId: 'env1' }],
        environments: { mainDirectory: (id) => (id === 'env1' ? wsRoot : (() => { throw new Error('ENVIRONMENT_UNKNOWN') })()) },
      },
    }
    apply(ctx, { maxChapters: 5, reportsDir: 'reports' })
    const tool = tools.get('deep_research')
    assert.ok(tool, '应注册 deep_research 工具')
    const exec = { agent: { session: { id: 's1', header: { cwd: 'C:\\should-not-be-used' } } }, signal: new AbortController().signal }
    const result = await tool.execute({ topic: '木叶纪年研究', mode: 'quick' }, exec)

    assert.equal(result.ok, true, JSON.stringify(result).slice(0, 400))
    assert.equal(result.status, 'completed')
    // 工作区根来自 mainDirectory，而不是 header.cwd
    assert.ok(result.reportPath.startsWith(join(wsRoot, 'reports')), `reportPath=${result.reportPath}`)
    const report = await readFile(result.reportPath, 'utf8')
    assert.match(report, /最终报告正文/)
    // 降级语义保留：大纲解析失败 → 3 章占位大纲；框架解析失败 → 占位框架
    assert.ok(result.progressLog.some((line) => line.includes('Phase 2 降级')), result.progressLog.join('\n'))
    assert.ok(result.progressLog.some((line) => line.includes('Phase 4 降级')), result.progressLog.join('\n'))
    assert.equal(result.degradedChapters, 0, '章节成稿均合格，不应有降级章节')
    // 全流程没有任何一次向子代理传 outputSchema（包括 deep_research 的 4 类结构化/非结构化阶段）
    assert.ok(subagents.calls.length >= 6, `dispatch 次数=${subagents.calls.length}`)
    assert.ok(subagents.calls.every((spec) => !('outputSchema' in spec)), 'startActivation spec 不应出现 outputSchema')
  } finally {
    await rm(wsRoot, { recursive: true, force: true })
  }
})
