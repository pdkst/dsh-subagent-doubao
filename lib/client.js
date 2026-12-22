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
      traceRow: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', minHeight: '24px' },
      traceBadge: { display: 'inline-flex', alignItems: 'center', padding: '0 7px', height: '20px', borderRadius: '999px', background: palette.card, border: `1px solid ${palette.border}`, color: palette.secondary, fontSize: '11px', flex: 'none' },
      traceTitle: { fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '420px' },
      traceMeta: { color: palette.tertiary, fontSize: '12px' },
      pill: { display: 'inline-flex', alignItems: 'center', padding: '0 6px', height: '18px', borderRadius: '999px', fontSize: '11px', lineHeight: '18px', flex: 'none' },
      pillOk: { background: 'rgba(22,163,74,0.12)', color: palette.ok },
      pillError: { background: 'rgba(220,38,38,0.12)', color: palette.error },
      pillRunning: { background: 'rgba(77,107,254,0.12)', color: palette.brand },
      pillMuted: { background: palette.card, color: palette.secondary },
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

    function toolPillStyle(state) {
      if (state === 'ok') return styles.pillOk
      if (state === 'error' || state === 'stopped') return styles.pillError
      if (state === 'running' || state === 'preparing') return styles.pillRunning
      return styles.pillMuted
    }

    /**
     * 对话中的 subagent_doubao 工具卡片：只展示任务描述与执行状态，
     * 不再自定义展开调用链。完整调用过程请到会话面板「子智能体」分栏点击该子智能体查看。
     */
    function DoubaoSubagentToolView(props) {
      const phase = props && props.phase
      const block = props && props.block
      const label = (readArg(block, 'description') || '').trim()
      let toolState = 'running'
      if (phase === 'preparing') toolState = 'preparing'
      else if (phase === 'result') {
        toolState = block && block.error && block.error.code === 'interrupted'
          ? 'stopped'
          : block && block.isError ? 'error' : 'ok'
      }
      const badge = toolState === 'preparing' ? '准备中'
        : toolState === 'ok' ? '已完成'
        : toolState === 'error' ? '失败'
        : toolState === 'stopped' ? '已取消'
        : '运行中'
      return h('div', { style: styles.traceCard, 'data-tool': 'subagent_doubao', 'data-state': toolState },
        h('div', { style: styles.traceRow },
          h('span', { style: styles.traceBadge }, '豆包子智能体'),
          h('span', { style: styles.traceTitle }, label || '（未命名任务）'),
          h('span', { style: Object.assign({}, styles.pill, toolPillStyle(toolState)) }, badge),
        ),
        h('div', { style: styles.traceMeta }, '调用过程可在会话面板「子智能体」分栏中点击查看。'),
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

        // 用紧凑卡片替换 subagent_doubao 的通用工具行（只显示描述与状态）。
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
    exports.readArg = readArg
    exports.DoubaoSubagentToolView = DoubaoSubagentToolView
    return module.exports
  },
})