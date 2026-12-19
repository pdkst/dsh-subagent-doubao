/**
 * dsh-subagent-doubao 的 Client 半区：在 DSH 设置页注册「豆包子智能体」配置页。
 *
 * 不依赖打包器：按 DSH 浏览器的 `window.__ModuleLoader__` 格式手写一个模块，
 * 只通过宿主提供的 `require("react")` 使用 React，不引用任何其它运行时包。
 * 配置读写走宿主的 `configForms` 服务：读取 `getSnapshot()`，保存用
 * `mutate([{ op: 'set', path: [字段], value }])`，由 Host 侧 schemastery schema
 * 校验并写入 profile patch，再通过 loader/volatile-update 热更新到插件。
 *
 * @module dsh-subagent-doubao/client
 */

window.__ModuleLoader__.load({
  id: 'dsh-subagent-doubao',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback, useRef, useSyncExternalStore } = React

    const CLIENT_NAME = 'dsh-subagent-doubao-client'
    const SECTION_ID = 'dsh-subagent-doubao'
    /** 设置命名空间候选：Loader 条目 id 可能是包名，也可能是 include:<包名>。 */
    const SETTINGS_NAMESPACE_CANDIDATES = [SECTION_ID, 'include:dsh-subagent-doubao']
    /** Host 注册的动态模型列表路由（前缀与 lib/routes.js 保持一致）。 */
    const MODELS_PATH = '/plugin/dsh-subagent-doubao/models'

    const DEFAULTS = {
      providerName: 'doubao',
      cliPath: 'doubao',
      model: 'seed-2-2-preview',
      effort: 'high',
      permissionMode: 'always_allow',
      timeoutSeconds: 900,
      extraArgs: [],
    }

    const EFFORT_IDS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
    const PERMISSION_MODES = ['ask_always', 'ask_risky', 'always_allow']
    const TIMEOUT_MIN = 10
    const TIMEOUT_MAX = 3600

    const FIELDS = [
      { key: 'providerName', type: 'string', group: 'basic', label: 'Provider 名称', hint: '注册到 DSH 的 SubagentProvider 名称，也是 subagent_doubao 工具使用的 provider。一般无需修改；不能包含空白字符。', defaultValue: DEFAULTS.providerName },
      { key: 'cliPath', type: 'string', group: 'basic', label: 'doubao 命令路径', hint: '豆包 CLI 可执行文件的绝对路径或命令名，默认 doubao。DSH 以 GUI 启动时若找不到 PATH 中的命令，请填写绝对路径。', defaultValue: DEFAULTS.cliPath },

      { key: 'model', type: 'model-select', group: 'model', label: '模型 ID', hint: '下拉选项由本机豆包 CLI（doubao model list --json）实时读取，可点「刷新模型列表」重试；默认 seed-2-2-preview。留空则不传 --model，使用豆包 CLI 当前账号的默认模型。已保存但不在当前列表中的值会原样保留。', defaultValue: DEFAULTS.model },
      { key: 'effort', type: 'select', group: 'model', label: '推理强度', hint: '传给 --effort 的推理强度，默认 high；选择「跟随模型默认」则不传 --effort。', defaultValue: DEFAULTS.effort, options: [
        ['', '跟随模型默认'],
        ['none', 'none'],
        ['minimal', 'minimal'],
        ['low', 'low'],
        ['medium', 'medium'],
        ['high', 'high（默认）'],
        ['xhigh', 'xhigh'],
        ['max', 'max'],
      ] },

      { key: 'permissionMode', type: 'select', group: 'run', label: '工具审批模式', hint: '传给 --permission-mode 的工具审批策略。非交互任务中通常保持「全部放行」，否则需要审批的操作可能被拒绝。', defaultValue: DEFAULTS.permissionMode, options: [
        ['ask_always', '每次询问（ask_always）'],
        ['ask_risky', '仅风险操作询问（ask_risky）'],
        ['always_allow', '全部放行（always_allow，默认）'],
      ] },
      { key: 'timeoutSeconds', type: 'number', group: 'run', label: '单次任务超时（秒）', hint: `范围 ${TIMEOUT_MIN}–${TIMEOUT_MAX} 的整数，默认 ${DEFAULTS.timeoutSeconds}。超时后终止 CLI 进程组并让子智能体以 error 结束。`, defaultValue: DEFAULTS.timeoutSeconds, min: TIMEOUT_MIN, max: TIMEOUT_MAX, step: 1 },
      { key: 'extraArgs', type: 'list', group: 'run', label: '额外 CLI 参数', hint: '追加给 doubao 命令的高级参数，多个参数用空格或换行分隔（例如 --foo bar 会拆成两个参数）；留空不追加。不要重复指定 --output-format 或 -C。', defaultValue: DEFAULTS.extraArgs },
    ]

    const GROUPS = [
      { id: 'basic', title: '基本设置', description: 'Provider 名称与豆包 CLI 的调用路径。' },
      { id: 'model', title: '模型与推理', description: '传给豆包 CLI 的模型 ID 与推理强度。' },
      { id: 'run', title: '运行参数', description: '审批模式、超时与高级参数。' },
    ]

    const palette = {
      text: 'var(--dsw-alias-label-primary, #1f2328)',
      secondary: 'var(--dsw-alias-label-secondary, #6b7280)',
      tertiary: 'var(--dsw-alias-label-tertiary, #8b9099)',
      border: 'var(--dsw-alias-border-l2, rgba(128,128,128,0.28))',
      card: 'var(--dsw-alias-bg-layer-2, rgba(128,128,128,0.05))',
      input: 'var(--dsw-alias-bg-layer-3, transparent)',
      brand: 'var(--dsw-alias-brand-primary, #4d6bfe)',
      ok: 'var(--dsw-alias-status-success, #16a34a)',
      error: 'var(--dsw-alias-status-error, #dc2626)',
      warn: 'var(--dsw-alias-status-warning, #b45309)',
    }

    const styles = {
      page: { display: 'flex', flexDirection: 'column', gap: '16px', padding: '4px 0', color: palette.text, fontSize: '13px', lineHeight: '20px' },
      header: { display: 'flex', flexDirection: 'column', gap: '4px' },
      title: { margin: 0, fontSize: '16px', fontWeight: 600, lineHeight: '24px' },
      desc: { margin: 0, fontSize: '12px', lineHeight: '18px', color: palette.tertiary },
      group: { border: `1px solid ${palette.border}`, borderRadius: '12px', padding: '4px 16px 6px', display: 'flex', flexDirection: 'column' },
      groupTitle: { margin: '12px 0 2px', fontSize: '13px', fontWeight: 600 },
      groupDesc: { margin: 0, fontSize: '12px', color: palette.tertiary, lineHeight: '18px' },
      row: { display: 'flex', flexDirection: 'column', gap: '3px', padding: '12px 0', borderTop: `1px solid ${palette.border}` },
      rowFirst: { borderTop: 'none', marginTop: '8px' },
      label: { fontSize: '13px', fontWeight: 500 },
      hint: { fontSize: '12px', lineHeight: '18px', color: palette.tertiary },
      controlWrap: { marginTop: '4px', maxWidth: '560px' },
      input: { width: '100%', boxSizing: 'border-box', height: '32px', padding: '0 10px', borderRadius: '8px', border: `1px solid ${palette.border}`, background: palette.input, color: 'inherit', fontSize: '13px', fontFamily: 'inherit', outline: 'none' },
      textarea: { width: '100%', boxSizing: 'border-box', minHeight: '64px', padding: '8px 10px', borderRadius: '8px', border: `1px solid ${palette.border}`, background: palette.input, color: 'inherit', fontSize: '13px', fontFamily: 'ui-monospace, Menlo, monospace', outline: 'none', resize: 'vertical' },
      footer: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', paddingTop: '2px' },
      button: { height: '32px', padding: '0 16px', borderRadius: '8px', border: 'none', background: palette.brand, color: '#fff', fontSize: '13px', fontWeight: 500, cursor: 'pointer', fontFamily: 'inherit' },
      buttonDisabled: { opacity: 0.55, cursor: 'default' },
      buttonGhost: { height: '32px', padding: '0 14px', borderRadius: '8px', border: `1px solid ${palette.border}`, background: 'transparent', color: palette.secondary, fontSize: '13px', cursor: 'pointer', fontFamily: 'inherit' },
      message: { fontSize: '12px', lineHeight: '18px' },
      notice: { padding: '14px 16px', borderRadius: '10px', border: `1px solid ${palette.border}`, background: palette.card, color: palette.secondary, fontSize: '13px', lineHeight: '20px' },
      traceCard: { display: 'flex', flexDirection: 'column', gap: '6px', padding: '8px 0', borderBottom: `1px solid ${palette.border}`, color: palette.text, fontSize: '13px', lineHeight: '20px' },
      traceRow: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', minHeight: '24px', cursor: 'pointer', userSelect: 'none' },
      traceBadge: { display: 'inline-flex', alignItems: 'center', padding: '0 7px', height: '20px', borderRadius: '999px', background: palette.card, border: `1px solid ${palette.border}`, color: palette.secondary, fontSize: '11px', flex: 'none' },
      traceTitle: { fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '420px' },
      traceMeta: { color: palette.tertiary, fontSize: '12px' },
      traceToggle: { marginLeft: 'auto', color: palette.brand, fontSize: '12px', flex: 'none' },
      pill: { display: 'inline-flex', alignItems: 'center', padding: '0 6px', height: '18px', borderRadius: '999px', fontSize: '11px', lineHeight: '18px', flex: 'none' },
      pillOk: { background: 'rgba(22,163,74,0.12)', color: palette.ok },
      pillError: { background: 'rgba(220,38,38,0.12)', color: palette.error },
      pillRunning: { background: 'rgba(77,107,254,0.12)', color: palette.brand },
      pillMuted: { background: palette.card, color: palette.secondary },
      tracePanel: { display: 'flex', flexDirection: 'column', gap: '8px', padding: '10px 12px', borderRadius: '10px', border: `1px solid ${palette.border}`, background: palette.card, marginTop: '2px' },
      traceChild: { display: 'flex', flexDirection: 'column', gap: '4px', padding: '6px 10px', borderRadius: '8px', border: `1px solid ${palette.border}`, background: palette.input },
      traceFieldLabel: { fontSize: '11px', color: palette.tertiary, marginTop: '2px' },
      tracePre: { margin: 0, padding: '6px 8px', borderRadius: '6px', border: `1px solid ${palette.border}`, background: palette.card, color: palette.text, fontSize: '12px', lineHeight: '18px', fontFamily: 'ui-monospace, Menlo, monospace', whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: '260px', overflow: 'auto' },
      traceEmpty: { fontSize: '12px', color: palette.tertiary },
      traceError: { fontSize: '12px', color: palette.error },
      traceListRow: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', padding: '8px 0', borderTop: `1px solid ${palette.border}`, cursor: 'pointer' },
      traceButton: { height: '26px', padding: '0 10px', borderRadius: '6px', border: `1px solid ${palette.border}`, background: 'transparent', color: palette.secondary, fontSize: '12px', cursor: 'pointer', fontFamily: 'inherit' },
    }

    /** 按空白（空格、制表符、换行）拆分为参数数组；空文本得到 []。 */
    function parseList(text) {
      if (typeof text !== 'string') return []
      return text.split(/\s+/).map(part => part.trim()).filter(part => part !== '')
    }

    /** 把 Host 的已解析配置值转成可编辑草稿（数字与列表都先变成字符串）。 */
    function toDraft(value) {
      const source = value !== null && typeof value === 'object' ? value : DEFAULTS
      const draft = {}
      for (const field of FIELDS) {
        const raw = source[field.key] !== undefined && source[field.key] !== null ? source[field.key] : field.defaultValue
        if (field.type === 'list') draft[field.key] = Array.isArray(raw) ? raw.map(String).join(' ') : String(raw ?? '')
        else draft[field.key] = String(raw)
      }
      return draft
    }

    /** 把已解析配置值转成类型化的已保存快照，用于和草稿比较是否改动。 */
    function toSaved(value) {
      const source = value !== null && typeof value === 'object' ? value : DEFAULTS
      const saved = {}
      for (const field of FIELDS) {
        const raw = source[field.key] !== undefined && source[field.key] !== null ? source[field.key] : field.defaultValue
        if (field.type === 'number') saved[field.key] = Number(raw)
        else if (field.type === 'list') saved[field.key] = Array.isArray(raw) ? raw.map(String) : parseList(String(raw))
        else saved[field.key] = String(raw)
      }
      return saved
    }

    /** 校验并转换草稿，返回 { values } 或 { error }。 */
    function parseDraft(draft) {
      const values = {}
      for (const field of FIELDS) {
        const key = field.key
        if (field.type === 'number') {
          const text = String(draft[key] ?? '').trim()
          const num = Number(text)
          if (text === '' || !Number.isFinite(num) || !Number.isInteger(num)) {
            return { error: `「${field.label}」必须是整数。` }
          }
          if (num < field.min || num > field.max) {
            return { error: `「${field.label}」必须在 ${field.min}–${field.max} 之间。` }
          }
          values[key] = num
          continue
        }
        if (field.type === 'list') {
          values[key] = parseList(String(draft[key] ?? ''))
          continue
        }
        let text = String(draft[key] ?? '').trim()
        if (field.type === 'select') {
          const allowed = field.options.map(option => option[0])
          if (!allowed.includes(text)) return { error: `「${field.label}」取值无效。` }
          values[key] = text
          continue
        }
        // 与 Host 侧 normalizeConfig 一致：providerName/cliPath 留空回落到默认值。
        if (key === 'providerName') {
          if (text === '') text = field.defaultValue
          if (!/^\S+$/.test(text)) return { error: `「${field.label}」不能包含空白字符。` }
        } else if (key === 'cliPath') {
          if (text === '') text = field.defaultValue
        }
        values[key] = text
      }
      return { values }
    }

    function sameJson(a, b) {
      return JSON.stringify(a) === JSON.stringify(b)
    }

    function messageOf(error) {
      return error !== null && typeof error === 'object' && typeof error.message === 'string'
        ? error.message
        : String(error)
    }

    /**
     * Desktop 页面 baseURI 可能是 `dsh-app://app/`，直接用绝对路径 fetch 会打到
     * 自定义协议上；按已验证做法把 `/plugin/...` 转成相对路径（仅保留 path+query）。
     * @param {string} logical
     * @returns {string}
     */
    function resolveRequestUrl(logical) {
      try {
        const base = globalThis.document && globalThis.document.baseURI
        if (!base) return logical
        const url = new URL(logical.replace(/^\//, ''), base)
        return url.pathname + url.search
      } catch {
        return logical
      }
    }

    /**
     * 请求 Host 模型列表路由。非 2xx、非 JSON 或 ok:false 都转成可读错误。
     * @param {AbortSignal} [signal]
     * @returns {Promise<Array<{id:string,name?:string,isDefault?:boolean,efforts?:string[],defaultEffort?:string}>>}
     */
    async function requestModels(signal) {
      const response = await fetch(resolveRequestUrl(MODELS_PATH), {
        method: 'GET',
        credentials: 'same-origin',
        headers: { accept: 'application/json' },
        signal,
      })
      let data = null
      try {
        data = await response.json()
      } catch {
        data = null
      }
      if (!response.ok) {
        const detail = data && typeof data.error === 'string' && data.error !== ''
          ? data.error
          : `HTTP ${response.status}`
        throw new Error(detail)
      }
      if (data === null || data.ok !== true || !Array.isArray(data.models)) {
        throw new Error(data && typeof data.error === 'string' && data.error !== ''
          ? data.error
          : '宿主返回的模型列表格式无效')
      }
      return data.models
        .filter(item => item && typeof item === 'object' && typeof item.id === 'string' && item.id.trim() !== '')
        .map(item => ({
          id: item.id.trim(),
          name: typeof item.name === 'string' && item.name.trim() !== '' ? item.name.trim() : item.id.trim(),
          isDefault: item.isDefault === true,
          efforts: Array.isArray(item.efforts) ? item.efforts.filter(level => typeof level === 'string') : [],
          defaultEffort: typeof item.defaultEffort === 'string' ? item.defaultEffort : undefined,
        }))
    }

    /**
     * 构造模型下拉选项：固定的「跟随 CLI 默认」+ Host 返回的模型 + 不在列表中的当前值。
     * 除空值与已保存的当前值外，不内置任何模型 ID。
     * @param {string} currentValue
     * @param {{models?:Array<object>}|null} modelState
     * @returns {Array<{value:string,label:string}>}
     */
    function buildModelOptions(currentValue, modelState) {
      const entries = [{ value: '', label: '跟随豆包 CLI 账号默认模型（不传 --model）' }]
      const known = new Set([''])
      const models = modelState && Array.isArray(modelState.models) ? modelState.models : []
      for (const model of models) {
        if (!model || typeof model.id !== 'string' || model.id === '' || known.has(model.id)) continue
        known.add(model.id)
        const sameName = !model.name || model.name === model.id
        let label = sameName ? model.id : `${model.name}（${model.id}）`
        if (model.isDefault === true) label += '（CLI 默认）'
        entries.push({ value: model.id, label })
      }
      const current = String(currentValue ?? '')
      if (current !== '' && !known.has(current)) {
        entries.push({ value: current, label: `${current}（当前配置，不在模型列表中）` })
      }
      return entries
    }

    function ModelSelectControl({ field, value, disabled, modelState, onChange, onRefresh }) {
      const state = modelState && typeof modelState === 'object'
        ? modelState
        : { status: 'loading', models: [], error: '' }
      const loading = state.status === 'loading'
      const models = Array.isArray(state.models) ? state.models : []
      const options = buildModelOptions(value, state)
      const refreshDisabled = disabled || loading || typeof onRefresh !== 'function'

      let statusNode
      if (state.status === 'error') {
        statusNode = h('div', { style: Object.assign({}, styles.hint, { color: palette.error }) },
          `无法读取豆包模型列表：${state.error || '未知错误'}。当前值仍保留，可点击「刷新模型列表」重试。`)
      } else if (loading) {
        statusNode = h('div', { style: styles.hint }, '正在读取豆包模型列表…')
      } else {
        statusNode = h('div', { style: styles.hint }, `共 ${models.length} 个模型；留空则跟随豆包 CLI 账号默认模型。`)
      }

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
        h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' } },
          h('select', {
            style: Object.assign({}, styles.input, { flex: '1 1 320px', maxWidth: '460px', width: 'auto' }),
            value: String(value ?? ''),
            disabled,
            onChange: event => onChange(field.key, event.target.value),
          }, options.map(option => h('option', { key: option.value === '' ? '__default__' : option.value, value: option.value }, option.label))),
          h('button', {
            type: 'button',
            style: Object.assign({}, styles.buttonGhost, refreshDisabled ? styles.buttonDisabled : null),
            disabled: refreshDisabled,
            onClick: () => { if (!refreshDisabled) onRefresh() },
          }, loading ? '刷新中…' : '刷新模型列表'),
        ),
        statusNode,
      )
    }

    function Control({ field, value, disabled, onChange, modelState, onRefreshModels }) {
      if (field.type === 'model-select') {
        return h(ModelSelectControl, {
          field,
          value,
          disabled,
          modelState,
          onChange,
          onRefresh: onRefreshModels,
        })
      }
      if (field.type === 'select') {
        return h('select', {
          style: styles.input,
          value: String(value ?? ''),
          disabled,
          onChange: event => onChange(field.key, event.target.value),
        }, field.options.map(option => h('option', { key: option[0], value: option[0] }, option[1])))
      }
      if (field.type === 'number') {
        return h('input', {
          type: 'number',
          style: styles.input,
          value: String(value ?? ''),
          min: field.min,
          max: field.max,
          step: field.step || 1,
          disabled,
          onChange: event => onChange(field.key, event.target.value),
        })
      }
      if (field.type === 'list') {
        return h('textarea', {
          style: styles.textarea,
          value: String(value ?? ''),
          placeholder: '例如 --foo bar',
          disabled,
          spellCheck: false,
          onChange: event => onChange(field.key, event.target.value),
        })
      }
      return h('input', {
        type: 'text',
        style: styles.input,
        value: String(value ?? ''),
        disabled,
        spellCheck: false,
        autoComplete: 'off',
        onChange: event => onChange(field.key, event.target.value),
      })
    }

    function FieldRow({ field, value, disabled, first, onChange, modelState, onRefreshModels }) {
      return h('div', { style: first ? Object.assign({}, styles.row, styles.rowFirst) : styles.row },
        h('div', { style: styles.label }, field.label),
        h('div', { style: styles.hint }, field.hint),
        h('div', { style: styles.controlWrap },
          h(Control, { field, value, disabled, onChange, modelState, onRefreshModels }),
        ),
      )
    }

    function SettingsForm({ settingsScope }) {
      const subscribe = useCallback(listener => settingsScope.subscribe(listener), [settingsScope])
      const getSnapshot = useCallback(() => settingsScope.getSnapshot(), [settingsScope])
      const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)

      const [draft, setDraft] = useState(() => toDraft(snapshot.value))
      const [saving, setSaving] = useState(false)
      const [message, setMessage] = useState(null)
      const [modelState, setModelState] = useState({ status: 'loading', models: [], error: '' })
      const [modelTick, setModelTick] = useState(0)
      const modelSeq = useRef(0)

      const valueKey = JSON.stringify(snapshot.value === undefined ? null : snapshot.value)
      const revisionKey = snapshot.revision
      useEffect(() => {
        setDraft(toDraft(snapshot.value))
      }, [settingsScope, valueKey, revisionKey])

      const writable = snapshot.writable === true

      const updateField = useCallback((key, value) => {
        setDraft(prev => Object.assign({}, prev, { [key]: value }))
        setMessage(null)
      }, [])

      // 模型选项只来自 Host 路由（实时执行 doubao model list --json）。
      // modelSeq 保证并发刷新时以最后一次请求为准；effect 清理时 abort 旧请求，
      // 避免卸载或连续点击后 setState。
      const loadModels = useCallback(async (signal) => {
        const seq = modelSeq.current + 1
        modelSeq.current = seq
        try {
          const models = await requestModels(signal)
          if (seq !== modelSeq.current || signal?.aborted) return
          setModelState({ status: 'ready', models, error: '' })
        } catch (error) {
          if (seq !== modelSeq.current || signal?.aborted) return
          if (error && error.name === 'AbortError') return
          setModelState(prev => ({
            status: 'error',
            models: prev && Array.isArray(prev.models) ? prev.models : [],
            error: messageOf(error),
          }))
        }
      }, [])

      useEffect(() => {
        const controller = typeof AbortController === 'function' ? new AbortController() : undefined
        void loadModels(controller ? controller.signal : undefined)
        return () => {
          if (controller) {
            try { controller.abort() } catch { /* 忽略 */ }
          }
        }
      }, [modelTick, loadModels])

      const refreshModels = useCallback(() => {
        setModelState(prev => ({
          status: 'loading',
          models: prev && Array.isArray(prev.models) ? prev.models : [],
          error: '',
        }))
        setModelTick(tick => tick + 1)
      }, [])

      if (snapshot.status === 'loading' && snapshot.value === undefined) {
        return h('div', { style: styles.notice }, '正在读取豆包子智能体的配置…')
      }
      if (snapshot.status === 'unavailable' && snapshot.value === undefined) {
        return h('div', { style: styles.notice }, '当前 DSH 尚未暴露「豆包子智能体」的设置命名空间。请确认插件已启用并且 Host 半区加载成功后再打开此页面。')
      }

      const save = async () => {
        const parsed = parseDraft(draft)
        if (parsed.error) {
          setMessage({ kind: 'error', text: parsed.error })
          return
        }
        const savedNow = toSaved(snapshot.value)
        const ops = []
        for (const field of FIELDS) {
          const key = field.key
          if (!sameJson(parsed.values[key], savedNow[key])) {
            ops.push({ op: 'set', path: [key], value: parsed.values[key] })
          }
        }
        if (ops.length === 0) {
          setMessage({ kind: 'info', text: '没有需要保存的改动。' })
          return
        }
        setSaving(true)
        setMessage(null)
        try {
          const accepted = await settingsScope.mutate(ops)
          if (accepted === false || (accepted !== null && typeof accepted === 'object' && accepted.accepted === false)) {
            setMessage({ kind: 'error', text: '保存失败：宿主拒绝了这次写入（请检查字段取值）。' })
          } else {
            setMessage({ kind: 'ok', text: '已保存并生效。' })
          }
        } catch (error) {
          setMessage({ kind: 'error', text: `保存失败：${messageOf(error)}` })
        } finally {
          setSaving(false)
        }
      }

      return h('div', { style: styles.page },
        h('div', { style: styles.header },
          h('h3', { style: styles.title }, '豆包子智能体'),
          h('p', { style: styles.desc }, '通过 subagent_doubao 工具把独立任务委派给本机豆包 CLI（doubao）。以下修改保存后即时生效，无需重启；也可以继续在 profile 的 cordis.patch.yml 中覆盖。'),
        ),
        !writable ? h('div', { style: styles.notice }, '当前 profile 为只读，无法保存配置修改。') : null,
        GROUPS.map(group => h('div', { key: group.id, style: styles.group },
          h('div', null,
            h('div', { style: styles.groupTitle }, group.title),
            h('div', { style: styles.groupDesc }, group.description),
          ),
          FIELDS.filter(field => field.group === group.id).map((field, index) => h(FieldRow, {
            key: field.key,
            field,
            value: draft[field.key],
            disabled: saving || !writable,
            first: index === 0,
            onChange: updateField,
            modelState: field.key === 'model' ? modelState : undefined,
            onRefreshModels: field.key === 'model' ? refreshModels : undefined,
          })),
        )),
        h('div', { style: styles.footer },
          h('button', {
            type: 'button',
            style: Object.assign({}, styles.button, (saving || !writable) ? styles.buttonDisabled : null),
            disabled: saving || !writable,
            onClick: () => { void save() },
          }, saving ? '保存中…' : '保存'),
          h('button', {
            type: 'button',
            style: Object.assign({}, styles.buttonGhost, (saving || !writable) ? styles.buttonDisabled : null),
            disabled: saving || !writable,
            onClick: () => {
              setDraft(toDraft(DEFAULTS))
              setMessage({ kind: 'info', text: '已填入默认值，点击「保存」后生效。' })
            },
          }, '恢复默认值'),
          message !== null ? h('span', {
            style: Object.assign({}, styles.message, {
              color: message.kind === 'error' ? palette.error : message.kind === 'ok' ? palette.ok : palette.tertiary,
            }),
          }, message.text) : null,
        ),
        h(RecentTraceRuns, null),
      )
    }

    /** 从一组已提供的命名空间里选出本插件的设置命名空间。 */
    function pickNamespace(served) {
      const exact = SETTINGS_NAMESPACE_CANDIDATES.find(candidate => served.has(candidate))
      if (exact !== undefined) return exact
      for (const candidate of served) {
        if (/subagent[-_]?doubao/i.test(candidate)) return candidate
      }
      return undefined
    }

    /**
     * 懒绑定设置的入口组件。
     *
     * `configForms` 等客户端服务可能晚于本插件 apply 才注册，而渲染器会缓存
     * slot entry 的 inject 结果，所以在 apply 时拿一次服务并不可靠。这里在组件
     * 挂载后自己解析：先轮询等待 configForms 出现，再用它的 whileServed 跟踪
     * 本插件的设置命名空间是否已被 Host 提供；拿到 ConfigForm 后才渲染表单。
     */
    function DoubaoConfigSection(props) {
      const getForms = props && props.getForms
      const [scope, setScope] = useState(undefined)
      const [phase, setPhase] = useState('binding')
      const [detail, setDetail] = useState('')
      const [formsReady, setFormsReady] = useState(false)

      useEffect(() => {
        let cancelled = false
        let timer
        let offWhile
        let offScope

        const bind = () => {
          if (cancelled) return
          let forms
          try {
            forms = typeof getForms === 'function' ? getForms() : undefined
          } catch (error) {
            setDetail(messageOf(error))
            forms = undefined
          }
          if (forms === undefined || forms === null || typeof forms.get !== 'function') {
            setPhase('waiting-service')
            timer = setTimeout(bind, 400)
            return
          }
          setFormsReady(true)
          if (typeof forms.whileServed === 'function') {
            try {
              offWhile = forms.whileServed(SETTINGS_NAMESPACE_CANDIDATES, (served) => {
                if (cancelled) return undefined
                const ns = pickNamespace(served)
                if (ns === undefined) {
                  setPhase('waiting-namespace')
                  setDetail([...served].join(', '))
                  setScope(undefined)
                  return () => { if (!cancelled) setScope(undefined) }
                }
                setScope(forms.get(ns))
                setPhase('ready')
                return () => { if (!cancelled) setScope(undefined) }
              })
            } catch (error) {
              setDetail(messageOf(error))
              setPhase('waiting-service')
              timer = setTimeout(bind, 400)
            }
            return
          }
          // 旧宿主没有 whileServed：直接按候选命名空间取 form，由表单自身状态判断。
          setScope(forms.get(SETTINGS_NAMESPACE_CANDIDATES[0]))
          setPhase('ready')
        }

        bind()
        return () => {
          cancelled = true
          if (timer !== undefined) clearTimeout(timer)
          if (typeof offWhile === 'function') { try { offWhile() } catch { /* 忽略 */ } }
          if (typeof offScope === 'function') { try { offScope() } catch { /* 忽略 */ } }
        }
      }, [getForms])

      if (phase === 'ready' && scope !== undefined && scope !== null) {
        return h(SettingsForm, { settingsScope: scope })
      }

      let notice
      if (phase === 'waiting-namespace') {
        notice = '设置服务已就绪，但还没有提供「豆包子智能体」的设置命名空间'
          + (formsReady ? '' : '')
          + '。请确认插件在「插件」页处于启用状态并且 Host 半区加载成功，然后重启 DSH；若仍不行，请把下面的已服务命名空间发给开发者诊断。'
      } else if (phase === 'waiting-service') {
        notice = '设置服务尚未就绪（还没有拿到 configForms）。页面会每 0.4 秒自动重试，一般稍候即可；若一直如此，请确认 DSH 设置服务已正常加载。'
      } else {
        notice = '正在读取豆包子智能体的配置…'
      }

      return h('div', { style: styles.page },
        h('div', { style: styles.header },
          h('h3', { style: styles.title }, '豆包子智能体'),
        ),
        h('div', { style: styles.notice }, notice),
        detail !== '' ? h('div', { style: Object.assign({}, styles.notice, { marginTop: '-8px', fontSize: '12px', fontFamily: 'ui-monospace, Menlo, monospace' }) }, `调试信息：${detail}`) : null,
      )
    }

    /** Host 调用链路由（前缀与 lib/routes.js 保持一致）。 */
    const RUNS_PATH = '/plugin/dsh-subagent-doubao/runs'
    const TRACE_POLL_MS = 1000

    /** 与 lib/trace.js 相同的 32 位 FNV-1a 哈希，用于按提示词匹配运行。 */
    function fnv1aHash(text) {
      const value = typeof text === 'string' ? text : String(text ?? '')
      let hash = 0x811c9dc5
      for (let index = 0; index < value.length; index += 1) {
        hash ^= value.charCodeAt(index)
        hash = Math.imul(hash, 0x01000193) >>> 0
      }
      return hash.toString(16).padStart(8, '0')
    }

    /** 从工具调用块里读取一个字符串参数（优先懒读器，其次原始 JSON 兜底）。 */
    function readArg(block, key) {
      if (!block || typeof block !== 'object') return ''
      try {
        if (block.args && typeof block.args.text === 'function') {
          const value = block.args.text(key)
          if (typeof value === 'string') return value
          if (value !== undefined && value !== null) return String(value)
        }
      } catch { /* 忽略读取失败 */ }
      const raw = (typeof block.argsRaw === 'string' && block.argsRaw !== '' ? block.argsRaw : '')
        || (block.call && typeof block.call.argsRaw === 'string' ? block.call.argsRaw : '')
      if (raw === '') return ''
      try {
        const parsed = JSON.parse(raw)
        if (parsed && typeof parsed === 'object' && parsed[key] !== undefined && parsed[key] !== null) {
          return String(parsed[key])
        }
      } catch { /* 参数 JSON 可能还未完整 */ }
      return ''
    }

    function formatDuration(ms) {
      if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return ''
      if (ms < 1000) return `${Math.round(ms)}ms`
      if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
      return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`
    }

    function statusLabel(status) {
      switch (status) {
        case 'completed': return '已完成'
        case 'error': return '失败'
        case 'aborted': return '已取消'
        case 'running': return '运行中'
        default: return status || '未知'
      }
    }

    function statusPillStyle(status) {
      if (status === 'completed') return styles.pillOk
      if (status === 'error' || status === 'aborted' || status === 'failed') return styles.pillError
      if (status === 'running') return styles.pillRunning
      return styles.pillMuted
    }

    /** 拼接 /runs 查询地址；只带非空参数。 */
    function buildRunsQuery(params) {
      const source = params || {}
      const parts = []
      for (const key of ['label', 'cwd', 'promptHash', 'status', 'parentSessionId', 'limit']) {
        const value = source[key]
        if (value === undefined || value === null || value === '') continue
        parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`)
      }
      return RUNS_PATH + (parts.length > 0 ? `?${parts.join('&')}` : '')
    }

    async function requestJson(path, signal) {
      const response = await fetch(resolveRequestUrl(path), {
        method: 'GET',
        credentials: 'same-origin',
        headers: { accept: 'application/json' },
        signal,
      })
      let data = null
      try { data = await response.json() } catch { data = null }
      if (!response.ok) {
        const detail = data && typeof data.error === 'string' && data.error !== '' ? data.error : `HTTP ${response.status}`
        throw new Error(detail)
      }
      if (data === null || data.ok !== true) {
        throw new Error(data && typeof data.error === 'string' && data.error !== '' ? data.error : '宿主返回了无效的调用链响应')
      }
      return data
    }

    /** 从候选运行中挑出与工具调用时间最接近的一条。 */
    function pickNearestRun(runs, referenceTime) {
      if (!Array.isArray(runs) || runs.length === 0) return null
      if (typeof referenceTime !== 'number' || !Number.isFinite(referenceTime)) return runs[0]
      let best = runs[0]
      let bestDistance = Math.abs((best.startedAt || 0) - referenceTime)
      for (const run of runs.slice(1)) {
        const distance = Math.abs((run.startedAt || 0) - referenceTime)
        if (distance < bestDistance) {
          best = run
          bestDistance = distance
        }
      }
      return best
    }

    /**
     * 为一次 subagent_doubao 工具调用查找对应的调用链。
     * 先用 label + cwd + promptHash 精确匹配，再逐步放宽，避免旧记录/重启后无结果。
     */
    async function findRunForCall(query, referenceTime, signal) {
      const attempts = []
      if (query.label && query.cwd && query.promptHash) {
        attempts.push({ label: query.label, cwd: query.cwd, promptHash: query.promptHash, limit: '20' })
      }
      if (query.label && query.cwd) attempts.push({ label: query.label, cwd: query.cwd, limit: '20' })
      if (query.label) attempts.push({ label: query.label, limit: '20' })
      if (query.promptHash) attempts.push({ promptHash: query.promptHash, limit: '20' })
      for (const attempt of attempts) {
        const data = await requestJson(buildRunsQuery(attempt), signal)
        const runs = Array.isArray(data.runs) ? data.runs : []
        if (runs.length > 0) return pickNearestRun(runs, referenceTime)
      }
      return null
    }

    /** 渲染一条调用链时间线（纯展示，不发起请求）。 */
    function TraceTimeline(props) {
      const run = props && props.run
      if (!run || typeof run !== 'object') return null
      const events = Array.isArray(run.events) ? run.events : []
      const items = []
      let toolIndex = 0
      events.forEach((event, index) => {
        if (!event || typeof event !== 'object') return
        if (event.kind === 'assistant') {
          items.push(h('div', { key: `assistant-${index}`, style: styles.traceChild },
            h('div', { style: styles.traceFieldLabel }, '助手'),
            h('div', { style: { whiteSpace: 'pre-wrap', wordBreak: 'break-word' } }, typeof event.text === 'string' ? event.text : ''),
          ))
          return
        }
        if (event.kind !== 'tool') return
        const number = toolIndex + 1
        toolIndex += 1
        const status = event.status || 'running'
        const label = status === 'completed' ? '成功' : status === 'failed' ? '失败' : '运行中'
        const inputText = event.input !== undefined && event.input !== null
          ? (typeof event.input === 'string' ? event.input : JSON.stringify(event.input, null, 2))
          : (event.inputStatus === 'truncated' ? '（入参过大，已被 CLI 截断）' : '（入参不可用）')
        let outputText
        if (event.result && typeof event.result === 'object') {
          if (typeof event.result.text === 'string' && event.result.text !== '') outputText = event.result.text
          else if (event.result.contentStatus === 'truncated') outputText = '（结果过大，已被 CLI 截断）'
          else if (event.result.isError === true) outputText = '（失败，无文本输出）'
          else outputText = '（无输出）'
        } else if (event.resultStatus === 'truncated') outputText = '（结果过大，已被 CLI 截断）'
        else if (status === 'running') outputText = '（仍在运行）'
        else outputText = '（结果不可用）'
        items.push(h('details', { key: `tool-${event.id || number}`, style: styles.traceChild },
          h('summary', { style: { cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } },
            h('span', { style: styles.traceMeta }, `${number}.`),
            h('span', { style: { fontWeight: 500 } }, event.name || 'unknown'),
            h('span', { style: Object.assign({}, styles.pill, statusPillStyle(status)) }, label),
            event.threadId ? h('span', { style: styles.traceMeta }, `线程 ${String(event.threadId).slice(0, 8)}`) : null,
          ),
          h('div', { style: styles.traceFieldLabel }, '输入'),
          h('pre', { style: styles.tracePre }, inputText),
          h('div', { style: styles.traceFieldLabel }, event.result && event.result.isError === true ? '错误输出' : '输出'),
          h('pre', { style: styles.tracePre }, outputText),
        ))
      })
      const metaParts = []
      if (run.model) metaParts.push(`模型 ${run.model}`)
      if (run.effort) metaParts.push(`强度 ${run.effort}`)
      if (typeof run.durationMs === 'number') metaParts.push(`耗时 ${formatDuration(run.durationMs)}`)
      metaParts.push(`工具 ${toolIndex} 次`)
      if (run.sessionId) metaParts.push(`豆包会话 ${String(run.sessionId).slice(0, 16)}`)
      return h('div', { style: styles.tracePanel },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
          h('span', { style: Object.assign({}, styles.pill, statusPillStyle(run.status)) }, statusLabel(run.status)),
          h('span', { style: styles.traceMeta }, metaParts.join(' · ')),
        ),
        run.label ? h('div', { style: styles.traceMeta }, `任务：${run.label}`) : null,
        run.promptPreview ? h('details', null,
          h('summary', { style: { cursor: 'pointer', fontSize: '12px', color: palette.secondary } }, '任务提示词'),
          h('pre', { style: Object.assign({}, styles.tracePre, { marginTop: '4px' }) }, run.promptPreview),
        ) : null,
        run.diagnostic ? h('div', { style: styles.traceError }, `诊断：${run.diagnostic}`) : null,
        Array.isArray(run.permissionDenials) && run.permissionDenials.length > 0
          ? h('div', { style: styles.traceError }, `有 ${run.permissionDenials.length} 个工具调用被拒绝：${run.permissionDenials.map(item => item && item.toolName ? item.toolName : '未知工具').join('、')}`)
          : null,
        run.eventsTruncated ? h('div', { style: styles.traceMeta }, '部分时间线事件超出保留上限，已省略。') : null,
        items.length > 0 ? items : h('div', { style: styles.traceEmpty }, '暂无过程事件（CLI 可能未输出流式事件，或事件超出保留上限）。'),
        run.finalText ? h('details', null,
          h('summary', { style: { cursor: 'pointer', fontSize: '12px', color: palette.secondary } }, '最终答复'),
          h('pre', { style: Object.assign({}, styles.tracePre, { marginTop: '4px' }) }, run.finalText),
        ) : null,
      )
    }

    /** 在对话中替换 subagent_doubao 工具卡片：展示任务描述 + 可展开的豆包调用链。 */
    function DoubaoSubagentToolView(props) {
      const phase = props && props.phase
      const block = props && props.block
      const cwd = props && props.cwd
      const [expanded, setExpanded] = useState(false)
      const [tick, setTick] = useState(0)
      const [state, setState] = useState({ status: 'idle', run: null, error: '' })

      const label = (readArg(block, 'description') || '').trim()
      const prompt = readArg(block, 'prompt') || ''
      const promptHash = prompt !== '' ? fnv1aHash(prompt) : ''
      const referenceTime = block && typeof block.time === 'number' ? block.time : undefined
      const callKey = block && block.callId ? block.callId : ''

      useEffect(() => {
        if (phase === 'preparing' || phase === undefined) return undefined
        let cancelled = false
        let timer
        let controller
        const tickOnce = async () => {
          try {
            controller = typeof AbortController === 'function' ? new AbortController() : undefined
            const signal = controller ? controller.signal : undefined
            setState(prev => ({ status: prev.run ? prev.status : 'loading', run: prev.run, error: '' }))
            const summary = await findRunForCall({ label, cwd, promptHash }, referenceTime, signal)
            if (cancelled) return
            if (!summary) {
              setState({ status: 'empty', run: null, error: '' })
              return
            }
            const detail = await requestJson(`${RUNS_PATH}/${encodeURIComponent(summary.id)}`, signal)
            if (cancelled) return
            const run = detail.run
            setState({ status: 'ready', run, error: '' })
            if (run && run.status === 'running' && expanded) {
              timer = setTimeout(() => { void tickOnce() }, TRACE_POLL_MS)
            }
          } catch (error) {
            if (cancelled || (error && error.name === 'AbortError')) return
            setState({ status: 'error', run: null, error: messageOf(error) })
          }
        }
        void tickOnce()
        return () => {
          cancelled = true
          if (timer !== undefined) clearTimeout(timer)
          if (controller) { try { controller.abort() } catch { /* 忽略 */ } }
        }
      }, [phase, callKey, label, cwd, promptHash, referenceTime, expanded, tick])

      const toggle = useCallback(() => { setExpanded(value => !value) }, [])
      const onKeyDown = useCallback((event) => {
        if (event && (event.key === 'Enter' || event.key === ' ')) {
          if (typeof event.preventDefault === 'function') event.preventDefault()
          setExpanded(value => !value)
        }
      }, [])

      const description = label || (prompt.trim() !== '' ? prompt.trim().split(/\r?\n/)[0] : '')
      let toolState = 'running'
      if (phase === 'preparing') toolState = 'preparing'
      else if (phase === 'result') {
        toolState = block && block.error && block.error.code === 'interrupted'
          ? 'stopped'
          : block && block.isError ? 'error' : 'ok'
      }
      const run = state.run
      const runStatus = run ? run.status : phase === 'result' ? toolState : 'running'
      const runToolCount = run && typeof run.toolCount === 'number'
        ? run.toolCount
        : run && Array.isArray(run.events)
          ? run.events.filter(event => event && event.kind === 'tool').length
          : undefined
      const badge = run && typeof runToolCount === 'number'
        ? `${statusLabel(run.status)} · ${runToolCount} 个工具`
        : phase === 'preparing' ? '准备中'
          : phase === 'result' ? (toolState === 'error' ? '失败' : toolState === 'stopped' ? '已取消' : '已完成')
            : '运行中'
      const panel = expanded
        ? (state.status === 'loading' && !run
          ? h('div', { style: styles.traceMeta }, '正在加载调用链…')
          : state.status === 'error'
            ? h('div', { style: styles.tracePanel },
                h('div', { style: styles.traceError }, `调用链加载失败：${state.error}`),
                h('button', { type: 'button', style: Object.assign({}, styles.traceButton, { marginTop: '6px' }), onClick: () => setTick(v => v + 1) }, '重试'),
              )
            : state.status === 'empty' || (!run && phase === 'result')
              ? h('div', { style: Object.assign({}, styles.tracePanel, styles.traceEmpty) }, '未找到调用链记录：DSH 重启、记录超出 50 条上限或插件版本不支持采集时，内存中的调用链会被清理。')
              : run
                ? TraceTimeline({ run })
                : h('div', { style: styles.traceMeta }, '正在加载调用链…'))
        : null

      return h('div', { style: styles.traceCard, 'data-tool': 'subagent_doubao', 'data-state': toolState },
        h('div', { style: styles.traceRow, role: 'button', tabIndex: 0, onClick: toggle, onKeyDown },
          h('span', { style: styles.traceBadge }, '豆包子智能体'),
          h('span', { style: styles.traceTitle }, description || '（未命名任务）'),
          h('span', { style: Object.assign({}, styles.pill, statusPillStyle(runStatus)) }, badge),
          h('span', { style: styles.traceToggle }, expanded ? '收起调用链 ▾' : '查看调用链 ▸'),
        ),
        panel,
      )
    }

    /** 设置页底部的「最近调用链」浏览区。 */
    function RecentTraceRuns() {
      const [state, setState] = useState({ status: 'loading', runs: [], error: '' })
      const [selectedId, setSelectedId] = useState('')
      const [detail, setDetail] = useState(null)
      const [detailError, setDetailError] = useState('')
      const [tick, setTick] = useState(0)

      useEffect(() => {
        let cancelled = false
        const controller = typeof AbortController === 'function' ? new AbortController() : undefined
        setState(prev => ({ status: prev.runs.length > 0 ? 'ready' : 'loading', runs: prev.runs, error: '' }))
        requestJson(buildRunsQuery({ limit: '30' }), controller ? controller.signal : undefined)
          .then(data => {
            if (cancelled) return
            setState({ status: 'ready', runs: Array.isArray(data.runs) ? data.runs : [], error: '' })
          })
          .catch(error => {
            if (cancelled || (error && error.name === 'AbortError')) return
            setState(prev => ({ status: 'error', runs: prev.runs, error: messageOf(error) }))
          })
        return () => {
          cancelled = true
          if (controller) { try { controller.abort() } catch { /* 忽略 */ } }
        }
      }, [tick])

      useEffect(() => {
        if (selectedId === '') { setDetail(null); return undefined }
        let cancelled = false
        let timer
        const controller = typeof AbortController === 'function' ? new AbortController() : undefined
        setDetailError('')
        const load = async () => {
          try {
            const data = await requestJson(`${RUNS_PATH}/${encodeURIComponent(selectedId)}`, controller ? controller.signal : undefined)
            if (cancelled) return
            setDetail(data.run)
            if (data.run && data.run.status === 'running') {
              timer = setTimeout(() => { void load() }, TRACE_POLL_MS)
            }
          } catch (error) {
            if (cancelled || (error && error.name === 'AbortError')) return
            setDetailError(messageOf(error))
          }
        }
        void load()
        return () => {
          cancelled = true
          if (timer !== undefined) clearTimeout(timer)
          if (controller) { try { controller.abort() } catch { /* 忽略 */ } }
        }
      }, [selectedId])

      const runs = state.runs
      return h('div', { style: styles.group },
        h('div', null,
          h('div', { style: styles.groupTitle }, '最近调用链'),
          h('div', { style: styles.groupDesc }, '内存中保留最近 50 次豆包子智能体的调用链（DSH 重启后清空）。点击一行查看助手文本与工具调用过程；对话中的 subagent_doubao 卡片也可直接展开查看。'),
        ),
        state.status === 'loading' ? h('div', { style: styles.traceMeta }, '正在读取调用链…') : null,
        state.status === 'error' ? h('div', { style: styles.traceError }, `读取失败：${state.error}`) : null,
        state.status === 'ready' && runs.length === 0
          ? h('div', { style: Object.assign({}, styles.traceEmpty, { padding: '8px 0' }) }, '还没有调用链记录。')
          : null,
        runs.map(run => h('div', { key: run.id, style: styles.traceListRow, onClick: () => setSelectedId(selectedId === run.id ? '' : run.id) },
          h('span', { style: Object.assign({}, styles.pill, statusPillStyle(run.status)) }, statusLabel(run.status)),
          h('span', { style: { fontWeight: 500 } }, run.label || '（未命名任务）'),
          h('span', { style: styles.traceMeta }, `${run.toolCount} 个工具 · ${formatDuration(run.durationMs)} · ${new Date(run.startedAt).toLocaleString()}`),
          h('span', { style: Object.assign({}, styles.traceMeta, { marginLeft: 'auto' }) }, selectedId === run.id ? '收起 ▾' : '查看 ▸'),
        )),
        selectedId !== '' && detailError !== '' ? h('div', { style: styles.traceError }, `详情读取失败：${detailError}`) : null,
        selectedId !== '' && detail && detail.id === selectedId ? TraceTimeline({ run: detail }) : null,
        h('div', { style: styles.footer },
          h('button', { type: 'button', style: styles.traceButton, onClick: () => { setTick(v => v + 1) } }, '刷新调用链'),
        ),
      )
    }

    const name = CLIENT_NAME
    const inject = ['slots']

    function apply(ctx) {
      try {
        // 不在这里捕获 configForms：客户端服务可能晚于本插件 apply 才出现，
        // 交给 DoubaoConfigSection 在挂载时通过 getForms() 动态解析。
        const getForms = () => (typeof ctx.get === 'function' ? ctx.get('configForms') : undefined)
        const handle = ctx.slots.inject('settings.section', () => {
          try {
            return ctx.slots.register({
              name: 'settings.section',
              id: SECTION_ID,
              order: 38,
              label: () => '豆包子智能体',
              inject: () => ({ getForms }),
            }, DoubaoConfigSection)
          } catch (error) {
            console.error('[dsh-subagent-doubao] settings section registration failed:', error)
            return () => {}
          }
        })
        ctx.effect(() => () => {
          if (typeof handle === 'function') {
            try { handle() } catch { /* 忽略单个注销失败 */ }
          }
        }, 'dsh-subagent-doubao: settings section')

        // 用自定义卡片替换 subagent_doubao 的通用工具行，提供「查看调用链」入口。
        const toolHandle = ctx.slots.inject('tool.call.toolview', () => {
          try {
            return ctx.slots.register({
              name: 'tool.call.toolview',
              key: 'subagent_doubao',
            }, DoubaoSubagentToolView)
          } catch (error) {
            console.error('[dsh-subagent-doubao] toolview registration failed:', error)
            return () => {}
          }
        })
        ctx.effect(() => () => {
          if (typeof toolHandle === 'function') {
            try { toolHandle() } catch { /* 忽略单个注销失败 */ }
          }
        }, 'dsh-subagent-doubao: subagent toolview')
      } catch (error) {
        console.error('[dsh-subagent-doubao] client setup failed (host provider unaffected):', error)
      }
    }

    exports.name = name
    exports.inject = inject
    exports.apply = apply
    // 供单测直接挂载表单组件；宿主只消费 name/inject/apply。
    exports.SettingsForm = SettingsForm
    exports.DoubaoConfigSection = DoubaoConfigSection
    exports.DEFAULTS = DEFAULTS
    exports.FIELDS = FIELDS
    exports.Control = Control
    exports.ModelSelectControl = ModelSelectControl
    exports.parseList = parseList
    exports.buildModelOptions = buildModelOptions
    exports.resolveRequestUrl = resolveRequestUrl
    exports.MODELS_PATH = MODELS_PATH
    exports.RUNS_PATH = RUNS_PATH
    exports.fnv1aHash = fnv1aHash
    exports.readArg = readArg
    exports.formatDuration = formatDuration
    exports.buildRunsQuery = buildRunsQuery
    exports.pickNearestRun = pickNearestRun
    exports.findRunForCall = findRunForCall
    exports.TraceTimeline = TraceTimeline
    exports.DoubaoSubagentToolView = DoubaoSubagentToolView
    exports.RecentTraceRuns = RecentTraceRuns
    return module.exports
  },
})