/**
 * 单元测试：校验 Client 半区模块的包装格式、设置页插槽注册、懒绑定逻辑与表单行为。
 * 用 vm 提供最小的 window 与 React 钩子桩，不启动浏览器、不修改 profile。
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const CLIENT_SOURCE = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')

/** 极简 React 钩子运行器：支持 useState / useEffect / useCallback / useSyncExternalStore。 */
function createReactHarness() {
  const hooks = []
  const callbackSlots = []
  const effectSlots = []
  const cleanups = []
  let hookIndex = 0
  let pendingEffects = []
  let root = null

  const React = {
    createElement(type, props, ...children) {
      return { type, props: props || {}, children }
    },
    useState(initial) {
      const index = hookIndex++
      if (!(index in hooks)) hooks[index] = typeof initial === 'function' ? initial() : initial
      const setState = (value) => {
        const next = typeof value === 'function' ? value(hooks[index]) : value
        if (Object.is(next, hooks[index])) return
        hooks[index] = next
        rerender()
      }
      return [hooks[index], setState]
    },
    useEffect(fn, deps) {
      const index = hookIndex++
      const prev = effectSlots[index]
      const changed = prev === undefined || deps === undefined || deps.length !== prev.deps.length
        || deps.some((dep, i) => !Object.is(dep, prev.deps[i]))
      if (changed) pendingEffects.push({ index, fn, deps })
    },
    useCallback(fn, deps) {
      const index = hookIndex++
      const prev = callbackSlots[index]
      if (prev !== undefined && deps !== undefined && prev.deps !== undefined
        && prev.deps.length === deps.length && deps.every((dep, i) => Object.is(dep, prev.deps[i]))) {
        return prev.fn
      }
      callbackSlots[index] = { fn, deps }
      return fn
    },
    useRef(initial) {
      const index = hookIndex++
      if (!(index in hooks)) {
        hooks[index] = { current: typeof initial === 'function' ? initial() : initial }
      }
      return hooks[index]
    },
    useSyncExternalStore(_subscribe, getSnapshot) {
      hookIndex++
      return getSnapshot()
    },
  }

  const rerender = () => {
    if (root === null) return
    hookIndex = 0
    pendingEffects = []
    const tree = root.component(root.props)
    root.tree = tree
    for (const effect of pendingEffects) {
      const prev = effectSlots[effect.index]
      // 前面的 effect 若同步触发了嵌套 rerender，该 effect 可能已在嵌套流程中
      // 以相同 deps 执行过；跳过外层重复执行（更接近真实 React 行为）。
      if (prev !== undefined && effect.deps !== undefined && prev.deps !== undefined
        && effect.deps.length === prev.deps.length
        && effect.deps.every((dep, i) => Object.is(dep, prev.deps[i]))) {
        continue
      }
      if (prev?.cleanup !== undefined) {
        try { prev.cleanup() } catch { /* 忽略 */ }
      }
      const slot = { deps: effect.deps, cleanup: undefined }
      effectSlots[effect.index] = slot
      const cleanup = effect.fn()
      slot.cleanup = typeof cleanup === 'function' ? cleanup : undefined
      if (typeof cleanup === 'function') cleanups.push(cleanup)
    }
    return tree
  }

  const mount = (component, props) => {
    root = { component, props }
    rerender()
    return root
  }

  const unmount = () => {
    for (const cleanup of cleanups.splice(0)) {
      try { cleanup() } catch { /* 忽略 */ }
    }
    root = null
  }

  return { React, mount, unmount, getTree: () => root?.tree }
}

const DEFAULT_MODELS = [
  { id: '9', name: 'Auto', isDefault: true, efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' },
  { id: 'seed-2-2-preview', name: 'Seed 2.2 Preview', isDefault: false, efforts: ['high'], defaultEffort: 'high' },
  { id: 'seed-lite', name: 'Seed Lite', isDefault: false, efforts: ['low'], defaultEffort: 'low' },
]

function createJsonResponse(payload, { status = 200, ok } = {}) {
  return {
    status,
    ok: ok ?? (status >= 200 && status < 300),
    json: async () => payload,
  }
}

/** 可控 fetch 桩：handler(url, options, callIndex) 返回 Response 或抛错。 */
function createFetchMock(handler) {
  const calls = []
  const fetchMock = async (url, options = {}) => {
    calls.push({ url, options })
    return handler(url, options, calls.length - 1)
  }
  fetchMock.calls = calls
  return fetchMock
}

function defaultFetch() {
  return createFetchMock(async () => createJsonResponse({ ok: true, models: DEFAULT_MODELS, error: '' }))
}

function loadClientModule(React, options = {}) {
  let definition
  const sandbox = {
    window: { __ModuleLoader__: { load(def) { definition = def } } },
    console,
    setTimeout,
    clearTimeout,
    URL,
    AbortController,
    fetch: options.fetch ?? defaultFetch(),
  }
  if (options.document !== undefined) sandbox.document = options.document
  vm.runInNewContext(CLIENT_SOURCE, sandbox)
  assert.ok(definition, 'client.js 必须调用 window.__ModuleLoader__.load')
  assert.equal(definition.id, 'dsh-subagent-doubao')
  return definition.factory((id) => {
    if (id === 'react') return React
    throw new Error(`unexpected require: ${id}`)
  })
}

function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join(' ')
  return textOf(node.children ?? [])
}

function findNode(tree, predicate) {
  const walk = (node) => {
    if (node === null || node === undefined || typeof node !== 'object') return undefined
    if (Array.isArray(node)) {
      for (const item of node) { const hit = walk(item); if (hit) return hit }
      return undefined
    }
    if (predicate(node)) return node
    for (const child of node.children ?? []) { const hit = walk(child); if (hit) return hit }
    return undefined
  }
  return walk(tree)
}

function createScope(overrides = {}) {
  return {
    getSnapshot: () => ({
      status: 'ready',
      value: {},
      base: {},
      user: {},
      revision: 1,
      writable: true,
    }),
    subscribe: () => () => {},
    mutate: async () => true,
    ...overrides,
  }
}

function createCtx(registered, handles) {
  return {
    get() { return undefined },
    slots: {
      inject(_slot, callback) { return callback() },
      register(options, component) {
        registered.push({ options, component })
        const dispose = () => { handles.push('disposed') }
        handles.push(dispose)
        return dispose
      },
    },
    effect(fn) { fn() },
  }
}

test('client 模块按窗口加载器格式注册，id 为 dsh-subagent-doubao', () => {
  const harness = createReactHarness()
  const mod = loadClientModule(harness.React)
  assert.equal(mod.name, 'dsh-subagent-doubao-client')
  assert.deepEqual([...mod.inject], ['slots'])
  assert.equal(typeof mod.apply, 'function')
  assert.deepEqual(JSON.parse(JSON.stringify(mod.DEFAULTS)), {
    providerName: 'doubao',
    cliPath: 'doubao',
    model: 'seed-2-2-preview',
    effort: 'high',
    permissionMode: 'always_allow',
    timeoutSeconds: 900,
    extraArgs: [],
  })
})

test('apply 注册 settings.section「豆包子智能体」，并在 effect 释放时注销', () => {
  const harness = createReactHarness()
  const mod = loadClientModule(harness.React)
  const registered = []
  const handles = []
  const effects = []
  const ctx = {
    get() { return undefined },
    slots: {
      inject(_slot, callback) { return callback() },
      register(options, component) {
        registered.push({ options, component })
        return () => { handles.push('disposed') }
      },
    },
    effect(fn) { effects.push(fn()) },
  }
  mod.apply(ctx)
  assert.equal(registered.length, 2)
  const settings = registered.find(item => item.options.name === 'settings.section')
  const toolview = registered.find(item => item.options.name === 'tool.call.toolview')
  assert.ok(settings)
  assert.ok(toolview)
  const { options, component } = settings
  assert.equal(options.id, 'dsh-subagent-doubao')
  assert.equal(options.order, 38)
  assert.equal(options.label(), '豆包子智能体')
  assert.equal(component, mod.DoubaoConfigSection)
  assert.equal(toolview.options.key, 'subagent_doubao')
  assert.equal(toolview.component, mod.DoubaoSubagentToolView)
  const injected = options.inject()
  assert.equal(injected.getForms(), undefined)
  assert.equal(typeof effects[0], 'function')
  assert.equal(typeof effects[1], 'function')
  effects[0]()
  effects[1]()
  assert.deepEqual(handles, ['disposed', 'disposed'])
})

test('configForms 晚到时轮询等待，命名空间 include:dsh-subagent-doubao 就绪后渲染表单', async () => {
  const harness = createReactHarness()
  const mod = loadClientModule(harness.React)
  let forms
  const scope = createScope()
  const ctx = {
    get(name) { return name === 'configForms' ? forms : undefined },
    slots: {
      inject(_slot, callback) { return callback() },
      register(options, component) {
        if (options.name === 'settings.section') ctx.registered = { options, component }
        return () => {}
      },
    },
    effect(fn) { fn() },
  }
  mod.apply(ctx)
  const { options, component } = ctx.registered
  harness.mount(component, options.inject())
  assert.match(textOf(harness.getTree()), /设置服务尚未就绪/)

  forms = {
    whileServed(namespaces, callback) {
      const off = callback(new Set(['include:dsh-subagent-doubao']))
      return () => { if (typeof off === 'function') off() }
    },
    get(ns) {
      assert.equal(ns, 'include:dsh-subagent-doubao')
      return scope
    },
  }
  await new Promise(resolve => setTimeout(resolve, 450))
  const tree = harness.getTree()
  assert.equal(tree.type, mod.SettingsForm)
  assert.equal(tree.props.settingsScope, scope)
  harness.unmount()
})

test('命名空间尚未被 Host 提供时显示诊断信息而不是崩溃', () => {
  const harness = createReactHarness()
  const mod = loadClientModule(harness.React)
  const forms = {
    whileServed(_namespaces, callback) {
      const off = callback(new Set(['some-other-plugin']))
      return () => { if (typeof off === 'function') off() }
    },
    get() { return createScope() },
  }
  const ctx = {
    get(name) { return name === 'configForms' ? forms : undefined },
    slots: {
      inject(_slot, callback) { return callback() },
      register(options, component) {
        if (options.name === 'settings.section') ctx.registered = { options, component }
        return () => {}
      },
    },
    effect(fn) { fn() },
  }
  mod.apply(ctx)
  harness.mount(ctx.registered.component, ctx.registered.options.inject())
  const text = textOf(harness.getTree())
  assert.match(text, /还没有提供「豆包子智能体」的设置命名空间/)
  assert.match(text, /some-other-plugin/)
  harness.unmount()
})

test('表单渲染全部配置项，缺省字段回退到新的默认值', () => {
  const harness = createReactHarness()
  const mod = loadClientModule(harness.React)
  const scope = createScope()
  harness.mount(mod.SettingsForm, { settingsScope: scope })
  const tree = harness.getTree()
  const json = JSON.stringify(tree, (key, value) => typeof value === 'function' ? '[fn]' : value)
  const text = textOf(tree)
  assert.match(text, /豆包子智能体/)
  assert.match(text, /基本设置/)
  assert.match(text, /模型与推理/)
  assert.match(text, /运行参数/)
  assert.match(text, /保存/)
  assert.match(text, /恢复默认值/)
  for (const label of ['Provider 名称', 'doubao 命令路径', '模型 ID', '推理强度', '工具审批模式', '单次任务超时（秒）', '额外 CLI 参数']) {
    assert.ok(json.includes(label), `应渲染字段：${label}`)
  }
  assert.match(json, /"value":"seed-2-2-preview"/)
  assert.match(json, /"value":"always_allow"/)
  assert.match(json, /"value":"900"/)
  // effort / permissionMode 下拉选项与当前值
  const fieldOf = key => mod.FIELDS.find(field => field.key === key)
  harness.mount(mod.Control, { field: fieldOf('effort'), value: 'high', disabled: false, onChange: () => {} })
  const effortSelect = harness.getTree()
  assert.equal(effortSelect.type, 'select')
  assert.equal(effortSelect.props.value, 'high')
  assert.deepEqual(effortSelect.children.flat(2).map(option => option.props.value), ['', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
  harness.unmount()
  harness.mount(mod.Control, { field: fieldOf('permissionMode'), value: 'always_allow', disabled: false, onChange: () => {} })
  const modeSelect = harness.getTree()
  assert.equal(modeSelect.props.value, 'always_allow')
  assert.deepEqual(modeSelect.children.flat(2).map(option => option.props.value), ['ask_always', 'ask_risky', 'always_allow'])
  harness.unmount()
})

test('保存只提交改动字段，extraArgs 文本↔数组转换正确', async () => {
  const harness = createReactHarness()
  const mod = loadClientModule(harness.React)
  const mutations = []
  const scope = createScope({
    getSnapshot: () => ({
      status: 'ready',
      value: { model: 'seed-2-2-preview', effort: 'high', extraArgs: ['--foo', 'bar'], timeoutSeconds: 900 },
      base: {},
      user: {},
      revision: 1,
      writable: true,
    }),
    mutate: async (ops) => { mutations.push(ops); return true },
  })
  harness.mount(mod.SettingsForm, { settingsScope: scope })
  let tree = harness.getTree()
  const extraRow = findNode(tree, node => node.props?.field?.key === 'extraArgs')
  assert.equal(extraRow.props.value, '--foo bar')

  const modelRow = findNode(tree, node => node.props?.field?.key === 'model')
  modelRow.props.onChange('model', ' seed-lite-preview ')
  const timeoutRow = findNode(tree, node => node.props?.field?.key === 'timeoutSeconds')
  timeoutRow.props.onChange('timeoutSeconds', '120')
  const extraAfter = findNode(harness.getTree(), node => node.props?.field?.key === 'extraArgs')
  extraAfter.props.onChange('extraArgs', ' --x\n--y   value ')

  const saveButton = findNode(harness.getTree(), node => node.type === 'button' && (node.children ?? []).some(child => child === '保存'))
  saveButton.props.onClick()
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(mutations.length, 1)
  assert.deepEqual(JSON.parse(JSON.stringify(mutations[0])), [
    { op: 'set', path: ['model'], value: 'seed-lite-preview' },
    { op: 'set', path: ['timeoutSeconds'], value: 120 },
    { op: 'set', path: ['extraArgs'], value: ['--x', '--y', 'value'] },
  ])
  assert.match(textOf(harness.getTree()), /已保存并生效/)
  harness.unmount()
})

test('无改动时不调用 mutate 并提示', async () => {
  const harness = createReactHarness()
  const mod = loadClientModule(harness.React)
  let mutated = 0
  const scope = createScope({ mutate: async () => { mutated++; return true } })
  harness.mount(mod.SettingsForm, { settingsScope: scope })
  const saveButton = findNode(harness.getTree(), node => node.type === 'button' && (node.children ?? []).some(child => child === '保存'))
  saveButton.props.onClick()
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(mutated, 0)
  assert.match(textOf(harness.getTree()), /没有需要保存的改动/)
  harness.unmount()
})

test('恢复默认值只填入草稿，点击保存后才写入新默认值', async () => {
  const harness = createReactHarness()
  const mod = loadClientModule(harness.React)
  const mutations = []
  const scope = createScope({
    getSnapshot: () => ({
      status: 'ready',
      value: { model: 'seed-lite', effort: 'low', permissionMode: 'ask_risky', timeoutSeconds: 60, extraArgs: ['--a'] },
      base: {},
      user: {},
      revision: 1,
      writable: true,
    }),
    mutate: async (ops) => { mutations.push(ops); return true },
  })
  harness.mount(mod.SettingsForm, { settingsScope: scope })
  const resetButton = findNode(harness.getTree(), node => node.type === 'button' && (node.children ?? []).some(child => child === '恢复默认值'))
  resetButton.props.onClick()
  assert.equal(mutations.length, 0)
  assert.match(textOf(harness.getTree()), /已填入默认值/)

  const modelRow = findNode(harness.getTree(), node => node.props?.field?.key === 'model')
  assert.equal(modelRow.props.value, 'seed-2-2-preview')
  const effortRow = findNode(harness.getTree(), node => node.props?.field?.key === 'effort')
  assert.equal(effortRow.props.value, 'high')

  const saveButton = findNode(harness.getTree(), node => node.type === 'button' && (node.children ?? []).some(child => child === '保存'))
  saveButton.props.onClick()
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(mutations.length, 1)
  assert.deepEqual(JSON.parse(JSON.stringify(mutations[0])), [
    { op: 'set', path: ['model'], value: 'seed-2-2-preview' },
    { op: 'set', path: ['effort'], value: 'high' },
    { op: 'set', path: ['permissionMode'], value: 'always_allow' },
    { op: 'set', path: ['timeoutSeconds'], value: 900 },
    { op: 'set', path: ['extraArgs'], value: [] },
  ])
  harness.unmount()
})

test('只读 profile 下禁用输入与按钮并提示，不调用 mutate', async () => {
  const harness = createReactHarness()
  const mod = loadClientModule(harness.React)
  let mutated = 0
  const scope = createScope({
    getSnapshot: () => ({ status: 'ready', value: {}, base: {}, user: {}, revision: 1, writable: false }),
    mutate: async () => { mutated++; return true },
  })
  harness.mount(mod.SettingsForm, { settingsScope: scope })
  const tree = harness.getTree()
  assert.match(textOf(tree), /只读/)
  const rows = []
  const collectRows = (node) => {
    if (node === null || node === undefined || typeof node !== 'object') return
    if (Array.isArray(node)) { node.forEach(collectRows); return }
    if (node.props?.field !== undefined) rows.push(node)
    for (const child of node.children ?? []) collectRows(child)
  }
  collectRows(tree)
  assert.equal(rows.length, 7)
  for (const row of rows) assert.equal(row.props.disabled, true)
  const saveButton = findNode(tree, node => node.type === 'button' && (node.children ?? []).some(child => child === '保存'))
  assert.equal(saveButton.props.disabled, true)
  saveButton.props.onClick()
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(mutated, 0)
  harness.unmount()
})

test('校验失败、被宿主拒绝或 mutate 抛错时给出明确错误', async () => {
  const harness = createReactHarness()
  const mod = loadClientModule(harness.React)
  let mode = 'reject'
  const scope = createScope({
    mutate: async () => {
      if (mode === 'reject') return false
      throw new Error('boom')
    },
  })
  harness.mount(mod.SettingsForm, { settingsScope: scope })
  const timeoutRow = findNode(harness.getTree(), node => node.props?.field?.key === 'timeoutSeconds')
  timeoutRow.props.onChange('timeoutSeconds', '5')
  let saveButton = findNode(harness.getTree(), node => node.type === 'button' && (node.children ?? []).some(child => child === '保存'))
  saveButton.props.onClick()
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.match(textOf(harness.getTree()), /必须在 10–3600 之间/)

  const timeoutRow2 = findNode(harness.getTree(), node => node.props?.field?.key === 'timeoutSeconds')
  timeoutRow2.props.onChange('timeoutSeconds', '120')
  saveButton = findNode(harness.getTree(), node => node.type === 'button' && (node.children ?? []).some(child => child === '保存'))
  saveButton.props.onClick()
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.match(textOf(harness.getTree()), /宿主拒绝了这次写入/)

  mode = 'throw'
  saveButton = findNode(harness.getTree(), node => node.type === 'button' && (node.children ?? []).some(child => child === '保存'))
  saveButton.props.onClick()
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.match(textOf(harness.getTree()), /保存失败：boom/)
  harness.unmount()
})

test('卸载入口组件时清理轮询定时器与 whileServed 订阅', async () => {
  const harness = createReactHarness()
  const mod = loadClientModule(harness.React)
  let offWhileCalled = false
  const ctx = {
    get() { return undefined },
    slots: {
      inject(_slot, callback) { return callback() },
      register(options, component) {
        if (options.name === 'settings.section') ctx.registered = { options, component }
        return () => {}
      },
    },
    effect(fn) { fn() },
  }
  mod.apply(ctx)
  harness.mount(ctx.registered.component, ctx.registered.options.inject())
  assert.match(textOf(harness.getTree()), /设置服务尚未就绪/)

  const forms = {
    whileServed(_namespaces, callback) {
      const off = callback(new Set(['dsh-subagent-doubao']))
      return () => {
        offWhileCalled = true
        if (typeof off === 'function') off()
      }
    },
    get() { return createScope() },
  }
  ctx.get = (name) => (name === 'configForms' ? forms : undefined)
  await new Promise(resolve => setTimeout(resolve, 450))
  assert.equal(harness.getTree().type, mod.SettingsForm)
  harness.unmount()
  assert.equal(offWhileCalled, true)
  // 卸载后即使还有定时器回调也不再更新已卸载的组件（不应抛错）
  await new Promise(resolve => setTimeout(resolve, 450))

  // 未拿到 configForms 时卸载也应清掉重试定时器
  let lateCalls = 0
  const ctx2 = {
    get() { return undefined },
    slots: {
      inject(_slot, callback) { return callback() },
      register(options, component) {
        if (options.name === 'settings.section') ctx2.registered = { options, component }
        return () => {}
      },
    },
    effect(fn) { fn() },
  }
  mod.apply(ctx2)
  harness.mount(ctx2.registered.component, ctx2.registered.options.inject())
  harness.unmount()
  ctx2.get = (name) => (name === 'configForms' ? { get: () => { lateCalls++; return createScope() } } : undefined)
  await new Promise(resolve => setTimeout(resolve, 500))
  assert.equal(lateCalls, 0)
})
// ===== 模型 ID 动态下拉（doubao model list --json 经 Host 路由获取）=====

function flush(ms = 10) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function collectNodes(node, predicate, out = []) {
  if (node === null || node === undefined || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const item of node) collectNodes(item, predicate, out)
    return out
  }
  if (predicate(node)) out.push(node)
  for (const child of node.children ?? []) collectNodes(child, predicate, out)
  return out
}

/**
 * 测试用：把无 hook 的函数子组件（FieldRow/Control/ModelSelectControl）展开成
 * 真实元素树。不能对带 hook 的顶层组件使用——它们已由 harness 渲染过一次。
 */
function deepRender(node) {
  if (Array.isArray(node)) return node.map(deepRender)
  if (node !== null && typeof node === 'object') {
    if (typeof node.type === 'function') {
      const rendered = deepRender(node.type(node.props || {}))
      // 保留函数组件入参 props（如 FieldRow 的 field/onChange），同时用其渲染输出替代。
      if (rendered !== null && typeof rendered === 'object' && !Array.isArray(rendered)) {
        return { ...rendered, props: { ...(rendered.props || {}), ...(node.props || {}) } }
      }
      return rendered
    }
    if (node.children !== undefined) return { ...node, children: deepRender(node.children) }
  }
  return node
}

function pageTree(harness) {
  return deepRender(harness.getTree())
}

function modelSelectOf(rawTree) {
  const tree = deepRender(rawTree)
  const row = findNode(tree, node => node.props?.field?.key === 'model')
  assert.ok(row, '应渲染模型字段行')
  const select = findNode(row, node => node.type === 'select')
  assert.ok(select, '模型字段应为 select 下拉')
  return { row, select }
}

function optionEntries(select) {
  return collectNodes(select, node => node.type === 'option')
    .map(option => ({ value: option.props.value, label: textOf(option) }))
}

function refreshButtonOf(row) {
  return findNode(row, node => node.type === 'button' && /刷新模型列表|刷新中/.test(textOf(node)))
}

test('模型选项动态来自 /models 路由，默认值选中，切换后保存提交新 id', async () => {
  const harness = createReactHarness()
  const fetchMock = defaultFetch()
  const mod = loadClientModule(harness.React, { fetch: fetchMock })
  const mutations = []
  const scope = createScope({
    mutate: async ops => { mutations.push(ops); return true },
  })

  harness.mount(mod.SettingsForm, { settingsScope: scope })
  await flush()

  const { row, select } = modelSelectOf(harness.getTree())
  assert.equal(select.props.value, 'seed-2-2-preview')
  const options = optionEntries(select)
  assert.deepEqual(options.map(item => item.value), ['', '9', 'seed-2-2-preview', 'seed-lite'])
  assert.match(options[0].label, /跟随豆包 CLI 账号默认模型/)
  assert.match(options[1].label, /Auto（9）/)
  assert.match(options[1].label, /CLI 默认/)
  assert.match(options[2].label, /Seed 2.2 Preview（seed-2-2-preview）/)

  assert.equal(fetchMock.calls.length, 1)
  assert.match(fetchMock.calls[0].url, /\/plugin\/dsh-subagent-doubao\/models$/)
  assert.equal(fetchMock.calls[0].options.credentials, 'same-origin')
  assert.equal(fetchMock.calls[0].options.headers.accept, 'application/json')

  select.props.onChange({ target: { value: 'seed-lite' } })
  await flush(0)
  assert.equal(modelSelectOf(harness.getTree()).select.props.value, 'seed-lite')

  const saveButton = findNode(harness.getTree(), node => node.type === 'button'
    && (node.children ?? []).some(child => child === '保存'))
  saveButton.props.onClick()
  await flush()

  const modelOps = mutations.flat().filter(op => op.path[0] === 'model')
  assert.deepEqual(JSON.parse(JSON.stringify(modelOps)), [
    { op: 'set', path: ['model'], value: 'seed-lite' },
  ])
  // 刷新按钮存在。
  assert.ok(refreshButtonOf(pageTree(harness)))
  harness.unmount()
})

test('点击刷新按钮重新拉取并更新选项，加载中按钮禁用并显示刷新中文案', async () => {
  const harness = createReactHarness()
  let includeNew = false
  const fetchMock = createFetchMock(async () => createJsonResponse({
    ok: true,
    models: includeNew
      ? [...DEFAULT_MODELS, { id: 'm-new', name: 'New Model' }]
      : DEFAULT_MODELS,
  }))
  const mod = loadClientModule(harness.React, { fetch: fetchMock })
  harness.mount(mod.SettingsForm, { settingsScope: createScope() })
  await flush()
  assert.equal(optionEntries(modelSelectOf(harness.getTree()).select).length, 4)

  includeNew = true
  const before = modelSelectOf(harness.getTree())
  const button = refreshButtonOf(before.row)
  assert.equal(button.props.disabled, false)
  button.props.onClick()

  const duringTree = harness.getTree()
  const duringButton = refreshButtonOf(modelSelectOf(duringTree).row)
  assert.equal(duringButton.props.disabled, true)
  assert.match(textOf(duringButton), /刷新中/)

  await flush()
  const values = optionEntries(modelSelectOf(harness.getTree()).select).map(item => item.value)
  assert.ok(values.includes('m-new'))
  assert.equal(fetchMock.calls.length, 2)
  harness.unmount()
})

test('模型列表失败时显示可读错误、保留当前值选项，刷新成功后恢复', async () => {
  const harness = createReactHarness()
  let shouldFail = true
  const fetchMock = createFetchMock(async () => (shouldFail
    ? createJsonResponse({ ok: false, models: [], error: '模拟 CLI 失败' }, { status: 502 })
    : createJsonResponse({ ok: true, models: DEFAULT_MODELS })))
  const mod = loadClientModule(harness.React, { fetch: fetchMock })
  const scope = createScope({
    getSnapshot: () => ({
      status: 'ready',
      value: { model: 'seed-2-2-preview' },
      base: {}, user: {}, revision: 1, writable: true,
    }),
  })

  harness.mount(mod.SettingsForm, { settingsScope: scope })
  await flush()

  assert.match(textOf(pageTree(harness)), /无法读取豆包模型列表：模拟 CLI 失败/)
  const failed = modelSelectOf(harness.getTree())
  assert.equal(failed.select.props.value, 'seed-2-2-preview')
  const failedOptions = optionEntries(failed.select)
  assert.deepEqual(failedOptions.map(item => item.value), ['', 'seed-2-2-preview'])
  assert.match(failedOptions[1].label, /seed-2-2-preview（当前配置，不在模型列表中）/)

  shouldFail = false
  refreshButtonOf(failed.row).props.onClick()
  await flush()

  assert.doesNotMatch(textOf(pageTree(harness)), /无法读取豆包模型列表/)
  const values = optionEntries(modelSelectOf(harness.getTree()).select).map(item => item.value)
  assert.deepEqual(values, ['', '9', 'seed-2-2-preview', 'seed-lite'])
  harness.unmount()
})

test('已保存的未知模型 ID 仍作为选项保留且不被静默修改', async () => {
  const harness = createReactHarness()
  const mod = loadClientModule(harness.React, { fetch: defaultFetch() })
  const scope = createScope({
    getSnapshot: () => ({
      status: 'ready',
      value: { model: 'custom-internal-model' },
      base: {}, user: {}, revision: 1, writable: true,
    }),
  })
  harness.mount(mod.SettingsForm, { settingsScope: scope })
  await flush()

  const { select } = modelSelectOf(harness.getTree())
  assert.equal(select.props.value, 'custom-internal-model')
  const current = optionEntries(select).find(item => item.value === 'custom-internal-model')
  assert.ok(current)
  assert.match(current.label, /当前配置，不在模型列表中/)
  harness.unmount()
})

test('卸载表单时 abort 进行中的模型请求，且不产生未处理异常', async () => {
  const harness = createReactHarness()
  let requestSignal
  const fetchMock = createFetchMock((_url, options = {}) => new Promise((_resolve, reject) => {
    requestSignal = options.signal
    options.signal?.addEventListener('abort', () => {
      const error = new Error('aborted')
      error.name = 'AbortError'
      reject(error)
    })
  }))
  const mod = loadClientModule(harness.React, { fetch: fetchMock })
  harness.mount(mod.SettingsForm, { settingsScope: createScope() })
  await flush(0)
  assert.ok(requestSignal)
  assert.equal(requestSignal.aborted, false)
  harness.unmount()
  assert.equal(requestSignal.aborted, true)
  await flush()
})

test('resolveRequestUrl 在 dsh-app:// baseURI 下转为相对路径，无 document 时原样返回', () => {
  const harness = createReactHarness()
  const withBase = loadClientModule(harness.React, { document: { baseURI: 'dsh-app://app/' } })
  assert.equal(
    withBase.resolveRequestUrl('/plugin/dsh-subagent-doubao/models'),
    '/plugin/dsh-subagent-doubao/models',
  )
  const noDoc = loadClientModule(harness.React)
  assert.equal(noDoc.resolveRequestUrl('/plugin/x/models'), '/plugin/x/models')
})

test('buildModelOptions：固定空选项、CLI 默认标记与未知当前值兜底', () => {
  const harness = createReactHarness()
  const mod = loadClientModule(harness.React)
  const options = JSON.parse(JSON.stringify(mod.buildModelOptions('saved-x', {
    status: 'ready',
    models: [
      { id: 'a', name: 'A', isDefault: true },
      { id: 'a', name: '重复 id 去重' },
      { id: '', name: '无效项' },
    ],
  })))
  assert.deepEqual(options.map(item => item.value), ['', 'a', 'saved-x'])
  assert.match(options[1].label, /A（a）（CLI 默认）/)
  assert.match(options[2].label, /saved-x（当前配置，不在模型列表中）/)

  const emptyCurrent = JSON.parse(JSON.stringify(mod.buildModelOptions('', { models: [] })))
  assert.deepEqual(emptyCurrent.map(item => item.value), [''])
})

// ===== 调用链（trace）工具卡片与查询辅助 =====

import { fnv1aHash as hostFnv1aHash } from '../lib/trace.js'

const SAMPLE_RUN = {
  id: 'run-1',
  label: '读取文件',
  cwd: '/work/a',
  model: 'seed-2-2-preview',
  effort: 'high',
  status: 'completed',
  sessionId: 'fake-session',
  startedAt: 1000,
  endedAt: 2500,
  durationMs: 1500,
  promptPreview: '帮我读文件',
  finalText: '完成',
  events: [
    { kind: 'assistant', id: 'm1', text: '我先读取文件。' },
    { kind: 'tool', id: 'c1', name: 'read_file', input: '{\n  "path": "a.txt"\n}', result: { isError: false, text: 'hello' }, status: 'completed' },
    { kind: 'tool', id: 'c2', name: 'bash', input: '{\n  "command": "ls"\n}', result: { isError: true, text: 'boom' }, status: 'failed' },
  ],
}

function createTraceFetch() {
  return createFetchMock(async (url) => {
    if (url.includes(`${'/plugin/dsh-subagent-doubao/runs'}/run-1`)) {
      return createJsonResponse({ ok: true, run: SAMPLE_RUN })
    }
    if (url.includes('/plugin/dsh-subagent-doubao/runs?')) {
      return createJsonResponse({ ok: true, runs: [{ ...SAMPLE_RUN, toolCount: 2 }] })
    }
    return createJsonResponse({ ok: true, runs: [] })
  })
}

test('调用链辅助函数：哈希与 Host 一致、参数读取、查询拼接与就近匹配', async () => {
  const harness = createReactHarness()
  const mod = loadClientModule(harness.React)
  assert.equal(mod.fnv1aHash('帮我读文件'), hostFnv1aHash('帮我读文件'))
  assert.equal(mod.readArg({ args: { text: key => (key === 'description' ? '描述' : undefined) } }, 'description'), '描述')
  assert.equal(mod.readArg({ argsRaw: JSON.stringify({ prompt: 'P', description: 'D' }) }, 'prompt'), 'P')
  assert.equal(mod.readArg({}, 'prompt'), '')
  assert.equal(mod.formatDuration(500), '500ms')
  assert.equal(mod.formatDuration(1500), '1.5s')
  assert.equal(mod.formatDuration(65_000), '1m 5s')
  const query = mod.buildRunsQuery({ label: '读取 文件', cwd: '/work/a', promptHash: '', limit: 5 })
  assert.equal(query, '/plugin/dsh-subagent-doubao/runs?label=%E8%AF%BB%E5%8F%96%20%E6%96%87%E4%BB%B6&cwd=%2Fwork%2Fa&limit=5')
  const nearest = mod.pickNearestRun([
    { id: 'old', startedAt: 1000 },
    { id: 'near', startedAt: 1950 },
    { id: 'new', startedAt: 5000 },
  ], 2000)
  assert.equal(nearest.id, 'near')

  // 第一步精确查询为空时，自动放宽到 label + cwd
  const fetchMock = createFetchMock(async (url) => {
    if (url.includes('promptHash=')) return createJsonResponse({ ok: true, runs: [] })
    return createJsonResponse({ ok: true, runs: [{ id: 'run-9', startedAt: 1900 }] })
  })
  const mod2 = loadClientModule(harness.React, { fetch: fetchMock })
  const found = await mod2.findRunForCall({ label: 'L', cwd: '/w', promptHash: 'abcd1234' }, 2000)
  assert.equal(found.id, 'run-9')
  assert.equal(fetchMock.calls.length, 2)
  assert.match(fetchMock.calls[0].url, /promptHash=abcd1234/)
  assert.doesNotMatch(fetchMock.calls[1].url, /promptHash=/)
})

test('TraceTimeline 渲染助手文本、工具入参/输出与错误状态', () => {
  const harness = createReactHarness()
  const mod = loadClientModule(harness.React)
  const tree = mod.TraceTimeline({ run: SAMPLE_RUN })
  const text = textOf(tree)
  assert.match(text, /已完成/)
  assert.match(text, /模型 seed-2-2-preview/)
  assert.match(text, /工具 2 次/)
  assert.match(text, /我先读取文件。/)
  assert.match(text, /read_file/)
  assert.match(text, /a\.txt/)
  assert.match(text, /hello/)
  assert.match(text, /bash/)
  assert.match(text, /错误输出/)
  assert.match(text, /boom/)
  assert.equal(findNode(tree, node => node.props && node.props.open !== undefined), undefined)
})

test('subagent_doubao 工具卡片：加载调用链并点击展开时间线', async () => {
  const harness = createReactHarness()
  const mod = loadClientModule(harness.React, { fetch: createTraceFetch() })
  const block = {
    callId: 'call-xyz',
    time: 1200,
    isError: false,
    args: {
      text(key) {
        if (key === 'description') return '读取文件'
        if (key === 'prompt') return '帮我读文件'
        return undefined
      },
    },
  }
  harness.mount(mod.DoubaoSubagentToolView, { phase: 'result', block, cwd: '/work/a' })
  await flush(20)
  let tree = harness.getTree()
  let text = textOf(tree)
  assert.match(text, /豆包子智能体/)
  assert.match(text, /读取文件/)
  assert.match(text, /已完成 · 2 个工具/)
  assert.match(text, /查看调用链/)
  assert.doesNotMatch(text, /read_file/)

  const row = findNode(tree, node => node.props && node.props.role === 'button')
  assert.ok(row)
  row.props.onClick()
  await flush(20)
  tree = harness.getTree()
  text = textOf(tree)
  assert.match(text, /收起调用链/)
  assert.match(text, /read_file/)
  assert.match(text, /hello/)
  assert.match(text, /boom/)
  harness.unmount()
})

test('subagent_doubao 工具卡片：查不到记录时给出说明而不是一直加载', async () => {
  const harness = createReactHarness()
  const fetchMock = createFetchMock(async () => createJsonResponse({ ok: true, runs: [] }))
  const mod = loadClientModule(harness.React, { fetch: fetchMock })
  const block = {
    callId: 'call-none',
    time: 1000,
    isError: false,
    args: { text: key => (key === 'description' ? '无记录任务' : key === 'prompt' ? 'hi' : undefined) },
  }
  harness.mount(mod.DoubaoSubagentToolView, { phase: 'result', block, cwd: '/work/a' })
  await flush(20)
  let tree = harness.getTree()
  assert.match(textOf(tree), /无记录任务/)
  const row = findNode(tree, node => node.props && node.props.role === 'button')
  row.props.onClick()
  await flush(20)
  tree = harness.getTree()
  assert.match(textOf(tree), /未找到调用链记录/)
  harness.unmount()
})
