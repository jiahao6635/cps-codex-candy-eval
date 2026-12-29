const $ = (id) => document.getElementById(id)
let busy = false,
  paused = false,
  accounts = [],
  runs = [],
  modelVersion = 0,
  activity = null,
  activityTimer = null
const selected = new Set(),
  expandedAccounts = new Set(),
  expandedRuns = new Set(),
  runCache = new Map()
const activities = new Map()
let historyQueue = Promise.resolve(),
  pendingHistory = null,
  historyReady = false
let apiActive = 0
const apiWaiters = []
const kindNames = {
  candy: '糖果题',
  fingerprint: '模型指纹',
  audio: '音频输入',
  top_p: 'top_p 采样',
  pelican: '画鹈鹕',
  donald: '画唐老鸭',
}
const probeKinds = ['audio', 'top_p']
let historyMode = false,
  page = 1,
  refreshing = false,
  accountsReady = false,
  allowed = null,
  grouped = new Map()
const pageSize = 25
const icons = {
  users:
    'M3 20v-2a5 5 0 0 1 5-5h3a5 5 0 0 1 5 5v2M9.5 10a3.5 3.5 0 1 0 0-7 3.5 3.5 0 1 0 0 7M16 4a3 3 0 0 1 0 6m2 4a4 4 0 0 1 3 4v2',
  history: 'M3 5v5h5M3 10a9 9 0 1 1 1 7m8-10v5l3 2',
  refresh: 'M20 4v6h-6M4 20v-6h6M4 9a8.5 8.5 0 0 1 16 0M20 15a8.5 8.5 0 0 1-16 0',
  reset: 'M3 4v6h6m-6 0a9 9 0 1 1 1.6 7',
  check: 'M21 12a9 9 0 1 1-9-9 9 9 0 0 1 9 9ZM8 12l3 3 5-6',
  alert: 'M10.2 4.4a2 2 0 0 1 3.6 0l8 14A1.9 1.9 0 0 1 20 21H4a1.9 1.9 0 0 1-1.8-2.6ZM12 9v4m0 4h.01',
  clock: 'M21 12a9 9 0 1 1-9-9 9 9 0 0 1 9 9ZM12 7v5l3 2',
  play: 'M6 4.8q0-1.5 1.5-.7l12 7q1.6.9 0 1.8l-12 7Q6 20.7 6 19.2Z',
  search: 'M17 10a7 7 0 1 1-7-7 7 7 0 0 1 7 7Zm-2 5 6 6',
  info: 'M21 12a9 9 0 1 1-9-9 9 9 0 0 1 9 9ZM12 11v5m0-9h.01',
}
function icon(name) {
  const ns = 'http://www.w3.org/2000/svg',
    svg = document.createElementNS(ns, 'svg'),
    path = document.createElementNS(ns, 'path')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('class', 'icon')
  path.setAttribute('d', icons[name])
  svg.append(path)
  return svg
}
document.querySelectorAll('[data-icon]').forEach((el) => el.append(icon(el.dataset.icon)))
const drawingModelSeconds = 600
const drawingNames = { pelican: '鹈鹕画面', donald: '唐老鸭黑白线稿' }
const statusNames = { ready: '待继续', running: '请求未确认 / 请核对日志', completed: '已完成', stopped: '已停止' }
async function api(path, data, deadline = Infinity) {
  if (apiActive >= 7) await new Promise((resolve) => apiWaiters.push(resolve))
  else apiActive++
  try {
    // Never submit an expired drawing request after waiting in the bridge queue.
    if (performance.now() >= deadline) throw Error('绘图请求等待超时，请核对历史记录')
    const bridge = window.codexProxyPlugin
    if (!bridge || bridge.version !== 2) throw Error('请从 CPS 插件菜单打开此页')
    const response = await bridge.request({
      path: 'api/' + path,
      method: data === undefined ? 'GET' : 'POST',
      ...(data === undefined ? {} : { contentType: 'application/json', body: JSON.stringify(data) }),
    })
    if (!response.contentType.toLowerCase().startsWith('application/json')) throw Error('插件响应类型错误')
    const body = JSON.parse(new TextDecoder().decode(response.body))
    if (response.status < 200 || response.status >= 300)
      throw Error(body.error?.message || '请求失败 (' + response.status + ')')
    return body
  } finally {
    const next = apiWaiters.shift()
    if (next) next()
    else apiActive--
  }
}
function node(tag, text, className) {
  const el = document.createElement(tag)
  if (text !== undefined) el.textContent = text
  if (className) el.className = className
  return el
}
function error(e) {
  $('error').textContent = e.message || String(e)
}
function options(el, items, empty) {
  el.replaceChildren(new Option(empty, ''), ...items.map((item) => new Option(item.name || item.id, item.id)))
}
function button(text, handler) {
  const b = node('button', text, 'secondary')
  b.type = 'button'
  b.onclick = () => Promise.resolve().then(handler).catch(error)
  return b
}
function accountState(a) {
  if (a.removed) return 'removed'
  if (!a.enabled) return 'disabled'
  if (!accountsReady || !allowed) return 'loading'
  return allowed.has(a.id) ? 'enabled' : 'denied'
}
function selectable(a) {
  return a && accountState(a) === 'enabled'
}
function spinner() {
  const el = node('span', undefined, 'spinner')
  el.setAttribute('aria-hidden', 'true')
  return el
}
function paintActivity() {
  const waiting = activity ? Math.floor((performance.now() - activity.startedAt) / 1000) : 0
  $('progress-spinner').hidden = !activity
  $('progress-panel').classList.toggle('is-active', !!activity)
  if (activity) {
    const question = activity.question ? ' · 第 ' + activity.question + '/' + activity.questions + ' 题' : ''
    const pauseNote = activity.question ? '本题完成后暂停' : '准备完成后暂停'
    const message =
      (activities.size > 1 ? '并行 ' + activities.size + ' 个账号 · ' : '') +
      activity.name +
      ' · ' +
      kindNames[activity.kind] +
      question +
      (paused ? ' · ' + pauseNote : '')
    if ($('progress').textContent !== message) $('progress').textContent = message
    $('progress-detail').textContent =
      '账号 ' +
      activity.accountIndex +
      '/' +
      activity.accountTotal +
      ' · ' +
      activity.phase +
      ' · 已等待 ' +
      waiting +
      ' 秒'
  } else $('progress-detail').textContent = ''
  for (const row of document.querySelectorAll('article.account')) {
    const item = activities.get(row.dataset.account),
      current = !!item
    row.classList.toggle('is-running', current)
    const status = row.querySelector('.account-activity')
    status.hidden = !current
    if (current) {
      status.querySelector('.activity-label').textContent =
        item.phase + (item.question ? ' · 第 ' + item.question + '/' + item.questions + ' 题' : '')
      status.querySelector('.elapsed').textContent =
        '已等待 ' +
        Math.floor((performance.now() - item.startedAt) / 1000) +
        ' 秒' +
        (paused ? ' · ' + (item.question ? '本题完成后暂停' : '准备完成后暂停') : '')
    }
    const test = row.querySelector('.test-account')
    if (test.getAttribute('aria-busy') !== String(current)) {
      test.setAttribute('aria-busy', String(current))
      test.setAttribute('aria-label', (current ? '正在测评 ' : '测试 ') + row.querySelector('strong').textContent)
      test.replaceChildren(...(current ? [spinner(), node('span', '测评中')] : [node('span', '测试')]))
    }
  }
}
function setActivity(value, accountId) {
  if (value) activities.set(value.accountId, { ...value, startedAt: performance.now() })
  else if (accountId) activities.delete(accountId)
  else activities.clear()
  activity = activities.values().next().value || null
  clearInterval(activityTimer)
  activityTimer = activity ? setInterval(paintActivity, 1000) : null
  paintActivity()
}
function locked(value) {
  busy = value
  document.querySelectorAll('#config input,#config select,#refresh').forEach((el) => (el.disabled = value))
  $('runs').disabled = value || $('kind').value !== 'candy'
  $('pause').disabled = !value
  $('pause').hidden = !value
  $('pause').textContent = '本题完成后暂停'
  $('start').setAttribute('aria-busy', String(value))
  $('start').replaceChildren(
    ...(value ? [spinner(), node('span', '测评进行中')] : [icon('play'), node('span', '开始测试')]),
  )
  syncSelection()
}
function defaultModel(ids) {
  const preferred = probeKinds.includes($('kind').value) ? 'gpt-6.3-astra' : 'gpt-6.1-sol'
  return ids.includes(preferred) ? preferred : ids[0] || ''
}
async function models(keepModel = '') {
  const sequence = ++modelVersion,
    key = $('key').value
  allowed = null
  options($('model'), [], '加载模型…')
  syncSelection()
  try {
    if (!key) {
      options($('model'), [], '先选择 Client Key')
      return
    }
    const body = await api('models', { key_id: key })
    if (sequence !== modelVersion) return
    if (!Array.isArray(body.models) || !Array.isArray(body.allowed_accounts))
      throw Error('模型或账号授权信息不完整，请刷新')
    allowed = new Set(body.allowed_accounts)
    for (const id of selected) if (!allowed.has(id)) selected.delete(id)
    options(
      $('model'),
      body.models.map((id) => ({ id })),
      body.models.length ? '请选择模型' : '没有可用模型',
    )
    if (keepModel && !body.models.includes(keepModel)) {
      selected.clear()
      error(Error('原模型已不可用，请重新选择模型和账号'))
    } else $('model').value = keepModel || defaultModel(body.models)
  } catch (e) {
    if (sequence === modelVersion) {
      options($('model'), [], '模型加载失败')
      error(e)
    }
  } finally {
    if (sequence === modelVersion) drawAccounts()
  }
}
function accountTitle(a) {
  const name = (a.name || '').trim(),
    email = (a.email || '').trim()
  return !name || /^openai(?:\s+(?:oauth|账号|account))?$/i.test(name) ? email || name || a.id : name
}
function allAccounts() {
  const byId = new Map(accounts.map((a) => [a.id, a]))
  for (const [id, records] of grouped) {
    const run = records[0]
    if (!byId.has(id))
      byId.set(id, {
        id,
        name: run.account_name,
        email: run.account_email,
        plan: run.account_plan,
        enabled: false,
        removed: true,
      })
  }
  return Array.from(byId.values())
}
function runAccount(run) {
  return (
    accounts.find((a) => a.id === run.account_id) || {
      id: run.account_id,
      name: run.account_name,
      email: run.account_email,
      plan: run.account_plan,
    }
  )
}
function recordsFor(id) {
  return grouped.get(id) || []
}
function latestFor(id) {
  return recordsFor(id).find((r) => r.kind === $('kind').value)
}
function failed(r) {
  return r?.attempts?.some((x) => x.status === 'failed')
}
function wrong(r) {
  return r?.kind === 'candy' && r.attempts?.some((x) => x.status === 'completed' && x.correct === false)
}
function bucket(r) {
  if (!r) return 'untested'
  if (r.status !== 'completed' || !r.report || r.report.error || failed(r) || wrong(r)) return 'review'
  if (r.kind === 'candy' && (r.report.valid !== r.report.total || r.report.correct !== r.report.valid))
    return 'review'
  if (r.kind === 'fingerprint' && r.report.attribution?.probability == null) return 'review'
  if (probeKinds.includes(r.kind) && r.report.signal !== 'clear') return 'review'
  if (drawingNames[r.kind] && (!r.has_drawing || r.report.over_limit)) return 'review'
  return 'done'
}
function matchesResult(r, filter) {
  if (filter === 'all') return true
  if (filter === 'wrong') return wrong(r)
  if (filter === 'failed') return failed(r)
  if (filter === 'pending') return r?.status === 'ready' || r?.status === 'running'
  if (filter === 'hit') return r?.report?.signal === 'hit'
  return bucket(r) === filter
}
function baseAccounts() {
  const search = $('account-search').value.trim().toLowerCase(),
    state = $('state-filter').value
  const plan = $('plan-filter').value,
    group = $('group-filter').value
  return allAccounts().filter((a) => {
    if (state && accountState(a) !== state) return false
    if (plan && (a.plan || '未知') !== plan) return false
    if (group === 'ungrouped' && a.group_ids?.length !== 0) return false
    if (group.startsWith('id:') && !a.group_ids?.includes(group.slice(3))) return false
    const match = (s) =>
      String(s || '')
        .toLowerCase()
        .includes(search)
    return (
      !search ||
      [a.id, a.name, a.email].some(match) ||
      (historyMode && recordsFor(a.id).some((r) => match(r.account_name) || match(r.account_email)))
    )
  })
}
function visibleAccounts(base = baseAccounts()) {
  const visible = base.filter((a) => matchesResult(latestFor(a.id), $('account-filter').value))
  const sort = $('account-sort').value
  if (sort === 'recent')
    visible.sort((a, b) => (latestFor(b.id)?.created_at || 0) - (latestFor(a.id)?.created_at || 0))
  if (sort === 'name') visible.sort((a, b) => accountTitle(a).localeCompare(accountTitle(b), 'zh-CN'))
  if (sort === 'rate') visible.sort((a, b) => rate(a.id).value - rate(b.id).value)
  return visible
}
function rate(id) {
  const attempts = recordsFor(id)
    .filter(
      (r) => r.kind === 'candy' && r.model === $('model').value && (r.effort || 'none') === $('effort').value,
    )
    .flatMap((r) => r.attempts || [])
    .filter((a) => a.status === 'completed' && typeof a.correct === 'boolean')
  const correct = attempts.filter((a) => a.correct).length
  return { correct, total: attempts.length, value: attempts.length ? correct / attempts.length : Infinity }
}
function markKind(a) {
  return a.status === 'failed'
    ? 'failed'
    : a.status === 'completed' && a.correct === true
      ? 'correct'
      : a.status === 'completed' && a.correct === false
        ? 'wrong'
        : 'pending'
}
const markLabels = { correct: '答对', wrong: '答错', failed: '请求失败', pending: '待确认' }
async function showRecord(run, index) {
  const attempt = (await fullRun(run)).attempts?.[index]
  if (!attempt) throw Error('此记录不存在，请刷新列表')
  $('record-title').textContent = accountTitle(runAccount(run)) + ' · ' + markLabels[markKind(attempt)]
  const content = $('record-content')
  content.replaceChildren(
    node('p', metadata(run), 'meta'),
    node('p', usageText({ ...run, attempts: [attempt] }), 'meta'),
    answerView(attempt.error || attempt.answer || '没有保存回答原文'),
  )
  $('record-preview').showModal()
}
function recentMarks(accountRuns) {
  const wrap = node('div', undefined, 'recent-marks')
  const records = accountRuns
    .filter((r) => r.kind === 'candy')
    .flatMap((r) => (r.attempts || []).map((a, i) => ({ run: r, attempt: a, index: i })).reverse())
    .slice(0, 20)
  for (const { run, attempt, index } of records) {
    const kind = markKind(attempt),
      label = markLabels[kind],
      mark = button(kind === 'correct' ? '✓' : kind === 'wrong' ? '×' : kind === 'failed' ? '!' : '–', () =>
        showRecord(run, index),
      )
    mark.className =
      'result-mark mark-' +
      kind +
      (run.model !== $('model').value || (run.effort || 'none') !== $('effort').value ? ' mark-other' : '')
    mark.title = label + ' · ' + metadata(run) + ' · ' + (attempt.preview || attempt.error || '点击查看详情')
    mark.setAttribute('aria-label', mark.title)
    wrap.append(mark)
  }
  return wrap
}
function answerView(text) {
  const el = node('div', undefined, 'answer-text')
  // Build text nodes only: model output cannot inject HTML, links, images or scripts.
  const pattern = /(\*\*[^*\n]+\*\*|`[^`\n]+`|\\\([^\n]*?\\\)|\\\[[\s\S]*?\\\])/g
  let last = 0
  for (const match of text.matchAll(pattern)) {
    el.append(document.createTextNode(text.slice(last, match.index)))
    const token = match[0],
      tag = token.startsWith('**') ? 'strong' : token.startsWith('`') ? 'code' : 'span'
    const part = node(tag, undefined, tag === 'span' ? 'math-text' : undefined),
      body = token.slice(tag === 'code' ? 1 : 2, tag === 'code' ? -1 : -2)
    if (tag === 'span' && window.temml) {
      try {
        window.temml.render(body, part, { trust: false, throwOnError: true, displayMode: token.startsWith('\\[') })
      } catch {
        part.textContent = body
      }
    } else part.textContent = body
    el.append(part)
    last = match.index + token.length
  }
  el.append(document.createTextNode(text.slice(last)))
  return el
}
function syncSelection(visible = visibleAccounts()) {
  const available = visible.filter(selectable),
    checked = available.filter((a) => selected.has(a.id)).length
  $('all').checked = available.length > 0 && checked === available.length
  $('all').indeterminate = checked > 0 && checked < available.length
  $('all').disabled = busy || refreshing || !available.length
  const hidden = allowed ? selected.size - checked : 0
  const per = $('kind').value === 'fingerprint' ? 3 : $('kind').value === 'candy' ? Number($('runs').value) : 1
  $('selected-count').textContent =
    '已选 ' +
    checked +
    ' 个' +
    (hidden ? ' · 另有 ' + hidden + ' 个已隐藏，不参与测试' : '') +
    (checked && per > 0 ? ' · 预计 ' + checked * per + ' 次请求' : '')
  $('clear').hidden = !selected.size
  $('clear').disabled = busy
  const blocked = busy || refreshing || historyMode || !$('model').value || !allowed
  $('start').disabled = blocked || !checked
  if (!busy) $('start').lastChild.textContent = '开始测试' + (checked ? ' (' + checked + ')' : '')
  const activeIds = new Set(available.map((a) => a.id))
  document
    .querySelectorAll('.select-account,.test-account')
    .forEach((el) => {
      el.disabled = blocked || !activeIds.has(el.dataset.account)
      if (el.type === 'checkbox') el.checked = selected.has(el.dataset.account)
    })
  document
    .querySelectorAll('.account')
    .forEach((row) => row.classList.toggle('is-selected', selected.has(row.dataset.account)))
  document.querySelectorAll('.resume').forEach((el) => (el.disabled = busy || refreshing || !canResume(el.run)))
}
function result(run) {
  const r = run.report,
    attempt = run.attempts?.[0]
  // Older drawing reports scored an empty answer after a failed request.
  if (drawingNames[run.kind] && attempt?.status === 'failed') return attempt.error || '请展开记录查看原因'
  if (!r) return statusNames[run.status] || run.status
  if (probeKinds.includes(run.kind)) {
    if (r.error) return r.error
    return r.observation || '未获取有效信号'
  }
  if (run.kind === 'donald') {
    if (r.error) return '无法生成线稿 · ' + r.error
    return r.strokes + ' / 10 笔 · ' + (r.over_limit ? '超出笔数限制' : '请看图比较')
  }
  if (
    run.kind === 'pelican' &&
    r.error === '绘图回答缺少 HTML/SVG 或超过 256 KiB' &&
    attempt?.status === 'completed' &&
    (attempt.answer || attempt.preview)
  )
    return '绘图回答缺少 HTML/SVG'
  if (r.error) return '无法评分：' + r.error
  if (run.kind === 'candy') return '正确 ' + r.correct + '/' + r.valid + ' · 请求失败 ' + (r.total - r.valid)
  if (run.kind === 'pelican') return run.has_drawing || r.html ? '绘图已生成' : '未生成绘图'
  const a = r.attribution
  if (a?.decision === 'not_model') return '数字序列不符合参考库特征'
  if (!a?.prediction_name) return '有效样本不足'
  return (
    a.prediction_name +
    ' · ' +
    (a.probability == null ? '样本不足，未计算概率' : (a.probability * 100).toFixed(1) + '% 参考库归因概率')
  )
}
function statusBadge(label, tone) {
  return node('span', label, 'status-badge status-' + tone)
}
function resultNode(run, classes = 'result') {
  const el = node('div', undefined, classes),
    r = run.report
  if (drawingNames[run.kind] && run.attempts?.[0]?.status === 'failed')
    el.append(statusBadge('! 请求失败', 'danger'))
  else if (drawingNames[run.kind] && (r?.over_limit || r?.error)) el.classList.add('error-text')
  if (probeKinds.includes(run.kind) && r) {
    const [text, tone] = r.error
      ? ['请求失败', 'danger']
      : r.signal === 'hit'
        ? ['命中信号', 'warning']
        : r.signal === 'clear'
          ? ['未命中', 'success']
          : ['仅观测', 'neutral']
    el.append(statusBadge(text, tone))
  }
  if (run.kind === 'candy' && r && !r.error && run.status === 'completed') {
    const allCorrect = r.total > 0 && r.valid === r.total && r.correct === r.total
    const label = allCorrect ? '✓ 答对' : r.correct > 0 ? '◐ 部分答对' : r.valid > 0 ? '✕ 答错' : '! 请求失败'
    el.append(statusBadge(label, allCorrect ? 'success' : r.correct > 0 ? 'warning' : 'danger'))
  }
  el.append(node('span', result(run)))
  return el
}
function attemptBadge(attempt, kind) {
  if (attempt.status === 'failed') return statusBadge('! 请求失败', 'danger')
  if (attempt.status !== 'completed') return statusBadge('待确认', 'neutral')
  if (kind !== 'candy') return statusBadge('✓ 已完成', 'neutral')
  if (attempt.correct === true) return statusBadge('✓ 答对', 'success')
  if (attempt.correct === false) return statusBadge('✕ 答错', 'danger')
  return statusBadge('未评分', 'neutral')
}
function metadata(run) {
  const effort = run.kind === 'fingerprint' || run.effort === 'none' ? '默认' : run.effort
  return [
    kindNames[run.kind],
    run.model,
    effort,
    run.kind === 'pelican' ? (run.variant === 'all-in-one' ? '多合一' : '原版') : null,
    new Date(run.created_at).toLocaleString(),
    statusNames[run.status],
  ]
    .filter(Boolean)
    .join(' · ')
}
function usageText(run) {
  const attempts = run.attempts || []
  if (!attempts.length) return '尚无请求记录'
  const tokens = (key) =>
    attempts.every((a) => Number.isFinite(a.usage?.[key]))
      ? attempts.reduce((n, a) => n + a.usage[key], 0).toLocaleString()
      : '—'
  return (
    (attempts.reduce((n, a) => n + (a.duration_ms || 0), 0) / 1000).toFixed(1) +
    ' 秒 · 输入 ' +
    tokens('input_tokens') +
    ' / 输出 ' +
    tokens('output_tokens') +
    ' Token'
  )
}
async function fullRun(run) {
  // Another step can finish while this report is open. Cache immutable runs only.
  if (!['completed', 'stopped'].includes(run.status)) {
    return (await api('run', { id: run.id, slot: run.slot })).run
  }
  if (runCache.has(run.id)) return runCache.get(run.id)
  const pending = api('run', { id: run.id, slot: run.slot }).then((body) => body.run)
  runCache.set(run.id, pending)
  try {
    return await pending
  } catch (e) {
    if (runCache.get(run.id) === pending) runCache.delete(run.id)
    throw e
  }
}
function drawingSource(html, still = false) {
  // SVG image mode disables scripts, DOM access and external resources under the CPS CSP.
  const lower = html.toLowerCase(),
    start = lower.search(/<svg(?:\s|>)/),
    end = lower.lastIndexOf('</svg>')
  if (start < 0 || end < start) throw Error('回答中没有可预览的 SVG，请展开回答原文')
  const doc = new DOMParser().parseFromString(html.slice(start, end + 6), 'image/svg+xml')
  if (doc.querySelector('parsererror')) throw Error('SVG 格式错误，请展开回答原文')
  const svg = doc.documentElement
  if (!svg.getAttribute('xmlns')) svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
  const styles = Array.from(html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi), (m) => m[1]).join('\n')
  if (styles) {
    const style = doc.createElementNS('http://www.w3.org/2000/svg', 'style')
    style.textContent = styles
    svg.prepend(style)
  }
  if (still) {
    svg.querySelectorAll('animate,animateTransform,animateMotion,set').forEach((el) => el.remove())
    const style = doc.createElementNS('http://www.w3.org/2000/svg', 'style')
    style.textContent = '*{animation-play-state:paused!important}'
    svg.append(style)
  }
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(svg))
}
function selectExport(text, message) {
  const input = $('export-text')
  input.value = text
  input.hidden = false
  input.focus()
  input.select()
  $('export-status').textContent = message
}
function setupExport(run) {
  const save = $('save-html'),
    status = $('export-status')
  $('export').hidden = run.kind !== 'donald'
  if (run.kind !== 'donald') return
  const filename = 'donald-' + run.id + '.html'
  save.disabled = false
  $('copy-html').onclick = () => {
    selectExport(run.report.html, '请复制已选中的源码，另存为 ' + filename)
    try {
      if (document.execCommand('copy')) {
        $('export-text').hidden = true
        status.textContent = '已复制 HTML，可另存为 ' + filename
      }
    } catch {
      /* The sandbox may only permit manual copying. */
    }
  }
  // The CPS iframe does not allow <a download>. Its bridge can open a
  // short-lived attachment for this run after the administrator confirms.
  save.onclick = async () => {
    const current = save.onclick
    save.disabled = true
    status.textContent = '正在准备 HTML…'
    $('export-text').hidden = true
    try {
      const bridge = window.codexProxyPlugin
      const ticket = await bridge.callbackTicket({ path: 'donald.html', ttlSeconds: 120 })
      if (save.onclick !== current) return
      await api('download', { id: run.id, slot: run.slot, state: ticket.state })
      if (save.onclick !== current) return
      const url = new URL(ticket.callbackUrl)
      if (url.protocol === 'https:') {
        await bridge.openExternal(url.href)
        if (save.onclick === current)
          status.textContent = '请在 CPS 中确认下载 ' + filename + '，链接 2 分钟内有效。'
      } else if (url.protocol === 'http:') {
        selectExport(url.href, '请在 2 分钟内将此一次性地址粘贴到浏览器地址栏下载。请勿分享地址。')
      } else throw Error('无效的下载地址')
    } catch {
      if (save.onclick === current)
        selectExport(run.report.html, '当前环境无法直接下载。请复制已选中的源码，另存为 ' + filename)
    } finally {
      if (save.onclick === current) save.disabled = false
    }
  }
}
async function preview(run) {
  const full = await fullRun(run)
  const title = drawingNames[full.kind]
  $('drawing').src = drawingSource(full.report?.html || '', matchMedia('(prefers-reduced-motion: reduce)').matches)
  $('drawing').alt = title
  $('preview-title').textContent = accountTitle(runAccount(full)) + ' · ' + title
  $('preview-meta').textContent = metadata(full) + ' · ' + usageText(full)
  $('preview-hint').textContent =
    full.kind === 'donald' ? result(full) : '支持 SVG / CSS 动画，依赖 HTML 脚本的动画无法播放'
  setupExport(full)
  $('preview-error').textContent = ''
  $('preview').showModal()
}
const thumbnails = new IntersectionObserver(
  (entries) =>
    entries.forEach((entry) => {
      if (entry.isIntersecting) {
        thumbnails.unobserve(entry.target)
        entry.target.loadDrawing()
      }
    }),
  { rootMargin: '150px' },
)
function thumbnail(run) {
  const b = button('加载画面…', () => preview(run))
  b.className = 'thumbnail'
  b.setAttribute('aria-label', '放大查看 ' + accountTitle(runAccount(run)) + ' 的' + drawingNames[run.kind])
  if (run.kind === 'donald') b.classList.add('donald')
  b.loadDrawing = async () => {
    try {
      const full = await fullRun(run),
        img = node('img')
      img.alt = drawingNames[run.kind] + '缩略图'
      img.src = drawingSource(full.report?.html || '', true)
      img.onerror = () => {
        b.textContent = '画面无法显示，请展开原文'
      }
      b.replaceChildren(img, node('span', '放大查看'))
    } catch (e) {
      b.textContent = '无法预览，展开原文'
      b.title = e.message
    }
  }
  thumbnails.observe(b)
  return b
}
function fingerprintReport(report) {
  const wrap = node('div', undefined, 'fingerprint'),
    a = report.attribution
  const items = a.results || [],
    calibrated = a.probability != null && items.every((c) => Number.isFinite(c.probability))
  wrap.append(
    node(
      'p',
      '有效样本 ' +
        (a.used_outputs ?? '—') +
        ' / 3 · ' +
        (calibrated ? '概率仅在参考库内比较' : '证据不足，不给出概率'),
      'meta',
    ),
  )
  if (report.detector_candidates)
    wrap.append(
      node(
        'p',
        '指纹库 ' + (report.detector_built_at || '').slice(0, 10) + ' · ' + report.detector_candidates + ' 个候选',
        'meta',
      ),
    )
  function ranking(title, rows) {
    const section = node('section', undefined, 'ranking')
    section.append(node('h3', title))
    for (const [name, value] of rows) {
      const row = node('div', undefined, 'rank-row')
      row.append(node('span', name))
      if (calibrated) {
        const bar = node('progress')
        bar.max = 1
        bar.value = value
        bar.setAttribute('aria-label', name + ' 参考概率')
        row.append(bar)
      }
      row.append(node('b', calibrated ? (value * 100).toFixed(1) + '%' : Number(value).toFixed(3)))
      section.append(row)
    }
    wrap.append(section)
  }
  if (items.length) {
    ranking(
      calibrated ? '候选模型 · 参考概率' : '候选模型 · 排名分',
      items.slice(0, 5).map((c) => [c.display_name || c.model, calibrated ? c.probability : c.score]),
    )
    if (calibrated) {
      const families = new Map()
      for (const c of items) {
        const name = c.family_name || c.family || '其他'
        families.set(name, (families.get(name) || 0) + c.probability)
      }
      ranking('模型家族 · 概率合计', [...families].sort((a, b) => b[1] - a[1]).slice(0, 5))
    }
  }
  const raw = node('details', undefined, 'raw')
  raw.append(node('summary', '完整排名和样本诊断'), node('pre', JSON.stringify(a, null, 2)))
  if (report.detector_revision) raw.append(node('p', '指纹库 ' + report.detector_revision, 'meta'))
  wrap.append(raw)
  return wrap
}
function samples(full, body) {
  if (full.report?.attribution) body.append(fingerprintReport(full.report))
  if (full.kind === 'top_p' && full.report?.top_p != null)
    body.append(
      node('p', 'top_p = ' + full.report.top_p + ' · ' + (full.report.source || '未记录事件来源'), 'meta'),
    )
  for (const [index, attempt] of full.attempts.entries()) {
    const block = node('div', undefined, 'sample'),
      heading = node('div', undefined, 'sample-heading')
    heading.append(
      node('span', '第 ' + (index + 1) + ' 题'),
      attemptBadge(attempt, full.kind),
      node('span', usageText({ attempts: [attempt] }), 'meta'),
    )
    block.append(heading)
    if (attempt.request_id) block.append(node('div', '请求 ID ' + attempt.request_id, 'meta'))
    if (attempt.storage_note) block.append(node('p', attempt.storage_note, 'muted'))
    block.append(answerView(attempt.error || attempt.answer || attempt.audio_error || '没有保存回答原文'))
    body.append(block)
  }
}
async function openReport(run) {
  const content = $('record-content')
  $('record-title').textContent = accountTitle(runAccount(run)) + ' · ' + kindNames[run.kind] + '报告'
  content.replaceChildren(node('p', '正在加载报告…', 'muted'))
  $('record-preview').showModal()
  const token = content.firstChild
  try {
    const full = await fullRun(run)
    if (content.firstChild !== token) return
    const key = [...$('key').options].find((opt) => opt.value && opt.value === full.key_id)?.text
    content.replaceChildren(
      resultNode(full),
      node('p', metadata(full), 'meta'),
      node('p', (key ? 'Client Key ' + key + ' · ' : '') + usageText(full), 'meta'),
    )
    if (run.has_drawing) content.append(thumbnail(run))
    samples(full, content)
  } catch (e) {
    if (content.firstChild === token)
      content.replaceChildren(
        node('p', e.message, 'error-text'),
        button('重新加载', () => openReport(run)),
      )
  }
}
function canResume(run) {
  return (
    accountsReady &&
    run.key_id === $('key').value &&
    allowed?.has(run.account_id) &&
    accounts.some((a) => a.id === run.account_id && a.enabled) &&
    [...$('model').options].some((o) => o.value === run.model)
  )
}
function resumeButton(full) {
  const key = [...$('key').options].find((o) => o.value === full.key_id)
  const remaining = full.jobs.length - full.attempts.length
  const explanation = !key
    ? '原 Key 不可用'
    : full.key_id !== $('key').value
      ? '请在账号检测页选择原 Key ' + key.text
      : !canResume(full)
        ? '原账号或模型不可用'
        : '按 ' + key.text + ' 计费'
  const resume = button('继续测试 · 剩余 ' + remaining + ' 题 · ' + explanation, async () => {
    if (busy || refreshing || !canResume(full)) throw Error('请核对原 Key、账号和模型')
    await perform(() => drive(full))
  })
  resume.classList.add('resume')
  resume.run = full
  resume.disabled = busy || refreshing || !canResume(full)
  return resume
}
function runDetails(run) {
  const el = node('details', undefined, 'run'),
    summary = node('summary'),
    body = node('div', undefined, 'run-body')
  el.dataset.run = run.id
  el.open = expandedRuns.has(run.id)
  summary.append(resultNode(run), node('div', metadata(run), 'meta'), node('div', usageText(run), 'meta'))
  const snippet = (run.attempts || []).find((a) => a.preview || a.error)
  if (snippet) {
    const excerpt = answerView(snippet.error || snippet.preview)
    excerpt.className = 'answer-snippet'
    summary.append(excerpt)
  }
  el.append(summary, body)
  const load = async () => {
    body.replaceChildren(node('p', '正在加载原文…', 'muted'))
    try {
      const full = await fullRun(run)
      if (!el.isConnected) return
      body.replaceChildren()
      const actions = node('div', undefined, 'actions')
      if (full.kind === 'donald' && full.report?.html)
        actions.append(button('查看并保存 HTML', () => preview(full)))
      if (full.status === 'ready') actions.append(resumeButton(full))
      if (full.status === 'ready' || full.status === 'running')
        actions.append(
          button('停止此轮', async () => {
            if (busy) throw Error('请先等待本题完成')
            await api('stop', { id: full.id, slot: full.slot })
            runCache.delete(full.id)
            await history()
          }),
        )
      body.append(actions)
      samples(full, body)
    } catch (e) {
      body.replaceChildren(node('p', e.message, 'error-text'), button('重新加载', load))
    }
  }
  el.ontoggle = () => {
    if (!el.isConnected) return
    if (el.open) {
      expandedRuns.add(run.id)
      load()
    } else expandedRuns.delete(run.id)
  }
  const card = node('div', undefined, 'history-card')
  card.append(el)
  if (run.has_drawing) card.append(thumbnail(run))
  return card
}
function drawOverview(base) {
  const counts = { all: base.length, done: 0, review: 0, untested: 0 }
  for (const a of base) counts[bucket(latestFor(a.id))]++
  for (const item of $('overview').children) {
    const key = item.dataset.filter,
      n = counts[key]
    item.disabled = key !== 'all' && !historyReady
    if (item.disabled) {
      item.querySelector('b').textContent = '—'
      item.querySelector('small').textContent = ''
      continue
    }
    item.querySelector('b').textContent = n
    item.querySelector('small').textContent =
      key === 'all'
        ? '可测 ' + base.filter(selectable).length + ' 个'
        : !base.length
          ? '—'
          : Math.round((n / base.length) * 100) + '%'
    item.setAttribute('aria-pressed', String($('account-filter').value === key))
  }
}
function subscription(a) {
  const box = node('div', undefined, 'subscription')
  const plan = node('span', a.plan || '未知', 'tag')
  plan.dataset.plan = a.plan?.toLowerCase() || ''
  box.append(plan)
  const ids = a.group_ids
  const label = (id) => (id.length > 16 ? id.slice(0, 4) + '…' + id.slice(-8) : id)
  const value = !ids
    ? '分组未知'
    : !ids.length
      ? '未分组'
      : label(ids[0]) + (ids.length > 1 ? ' +' + (ids.length - 1) : '')
  const group = node('span', value, 'group meta')
  group.title = ids?.join(' · ') || value
  box.append(group)
  return box
}
function renderPage(items) {
  const pages = Math.max(1, Math.ceil(items.length / pageSize))
  page = Math.min(page, pages)
  $('pagination').hidden = pages === 1
  $('page-number').textContent = page + ' / ' + pages
  $('prev').disabled = page === 1
  $('next').disabled = page === pages
  return items.slice((page - 1) * pageSize, page * pageSize)
}
function drawHistory(base) {
  const ids = new Set(base.map((a) => a.id)),
    scope = $('history-scope').value,
    filter = $('account-filter').value
  const list = runs.filter(
    (r) => ids.has(r.account_id) && (scope === 'all' || r.kind === scope) && matchesResult(r, filter),
  )
  $('count').textContent = '匹配 ' + list.length + ' 轮'
  const items = renderPage(list).map((run) => {
    const line = node('div', undefined, 'history-row'),
      identity = node('div', undefined, 'history-identity')
    identity.append(node('strong', accountTitle(runAccount(run))), node('span', kindNames[run.kind], 'tag'))
    const report = button('报告', () => openReport(run))
    line.append(identity, runDetails(run), report)
    return line
  })
  $('history-list').replaceChildren(...items)
  if (!items.length && historyReady) $('history-list').append(node('p', '没有匹配的历史记录', 'empty muted'))
}
function drawAccounts() {
  thumbnails.disconnect()
  const base = baseAccounts(),
    kind = $('kind').value,
    allKinds = $('history-scope').value === 'all'
  $('history-count').textContent = historyReady
    ? '已保存 ' + runs.length + ' / 1200 轮 · 每账号每类型保留最近 20 轮 · 总空间 16 MiB'
    : ''
  $('account-filter').disabled = !historyReady
  if (historyMode) {
    drawHistory(base)
    return
  }
  const visible = visibleAccounts(base)
  drawOverview(base)
  $('stats-column').textContent = {
    candy: '正确率 · 最近 20 次',
    fingerprint: '有效样本',
    audio: '音频信号',
    top_p: '采样值',
    pelican: '绘图预览',
    donald: '线稿预览',
  }[kind]
  $('accounts').replaceChildren(
    ...renderPage(visible).map((a) => {
      const accountRuns = recordsFor(a.id),
        shown = accountRuns.filter((r) => allKinds || r.kind === kind),
        latest = latestFor(a.id)
      const article = node('article', undefined, 'account')
      article.dataset.account = a.id
      const row = node('div', undefined, 'account-row'),
        identity = node('label', undefined, 'account-identity'),
        box = node('input'),
        info = node('span', undefined, 'identity-text')
      box.type = 'checkbox'
      box.className = 'select-account'
      box.dataset.account = a.id
      box.value = a.id
      box.checked = selected.has(a.id)
      box.disabled = busy || !selectable(a)
      box.setAttribute('aria-label', '选择 ' + accountTitle(a) + ' ' + a.id)
      box.onchange = () => {
        box.checked ? selected.add(a.id) : selected.delete(a.id)
        syncSelection()
      }
      info.append(node('strong', accountTitle(a)))
      info.title = [a.name, a.email, 'ID: ' + a.id, ...(a.group_ids || [])].filter(Boolean).join(' · ')
      const availability = accountState(a)
      const note = { removed: '已移除 · 仅历史', disabled: '已停用 · 仅历史', denied: 'Key 无权限' }[availability]
      const detail = a.email && a.email !== accountTitle(a) ? a.email : 'ID: ' + a.id
      info.append(node('small', note || detail, note ? 'unavailable' : 'account-id'))
      if (note || !detail.startsWith('ID: ')) info.append(node('small', 'ID: ' + a.id, 'sr-only'))
      identity.append(box, info)
      row.append(identity, subscription(a))
      const recent = node('div', undefined, 'recent')
      const current = node('div', undefined, 'account-activity'),
        state = node('div', undefined, 'activity-state')
      current.hidden = true
      state.append(spinner(), node('span', undefined, 'activity-label'))
      current.append(state, node('div', undefined, 'meta elapsed'))
      recent.append(current)
      recent.append(
        latest
          ? resultNode(latest, 'result recent-result')
          : node('div', historyReady ? '暂无' + kindNames[kind] + '结果' : '—', 'result recent-result'),
      )
      if (latest) {
        const date = new Date(latest.created_at)
        const compact = date.toLocaleString('zh-CN', {
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        })
        const meta = node(
          'div',
          [latest.model, latest.effort !== 'none' && latest.effort, compact].filter(Boolean).join(' · '),
          'meta compact-meta',
        )
        meta.title = metadata(latest) + ' · ' + usageText(latest)
        recent.append(meta)
      } else recent.classList.add('muted')
      row.append(recent)
      if (kind === 'candy') {
        const stats = rate(a.id),
          statsEl = node('div', undefined, 'account-stats')
        const value = node(
          'div',
          stats.total ? Math.round(stats.value * 100) + '% · ' + stats.correct + '/' + stats.total : '暂无评分',
          'rate-value',
        )
        value.title = '当前模型与推理强度的已评分回答，失败不计入分母'
        if (!stats.total) value.classList.add('muted')
        statsEl.append(value, recentMarks(accountRuns))
        row.append(statsEl)
      } else if (latest?.has_drawing) row.append(thumbnail(latest))
      else {
        const r = latest?.report
        const data =
          kind === 'fingerprint' && r?.attribution?.used_outputs != null
            ? r.attribution.used_outputs + ' / 3'
            : kind === 'top_p'
              ? r?.top_p
              : kind === 'audio'
                ? latest?.attempts[0]?.audio_error || latest?.attempts[0]?.preview
                : null
        row.append(node('span', data ?? '—', 'readout meta'))
      }
      const test = button('测试', () => startAccounts([a.id]))
      test.classList.add('test-account')
      test.dataset.account = a.id
      test.setAttribute('aria-label', '测试 ' + accountTitle(a))
      const report = button('报告', () => openReport(latest))
      report.disabled = !latest
      report.classList.add('quiet')
      const operations = node('div', undefined, 'operations')
      operations.append(test, report)
      row.append(operations)
      article.append(row)
      const details = node('details', undefined, 'account-history'),
        summary = node('summary'),
        records = node('div', undefined, 'history-grid')
      details.open = expandedAccounts.has(a.id)
      summary.textContent =
        '历史记录 · ' +
        (allKinds ? '全部测试' : kindNames[kind]) +
        ' · ' +
        (historyReady || shown.length ? shown.length : '—') +
        ' 轮' +
        (!allKinds && accountRuns.length > shown.length ? '（全部 ' + accountRuns.length + ' 轮）' : '')
      const fill = () => {
        if (!records.childElementCount) {
          records.append(...shown.map(runDetails))
          if (!shown.length && historyReady)
            records.append(
              node('p', allKinds ? '该账号还没有历史记录' : '当前类型没有记录，可切换为全部测试', 'muted'),
            )
        }
      }
      details.append(summary, records)
      if (details.open) fill()
      details.ontoggle = () => {
        if (!details.isConnected) return
        if (details.open) {
          expandedAccounts.add(a.id)
          fill()
        } else expandedAccounts.delete(a.id)
      }
      article.append(details)
      return article
    }),
  )
  if (!visible.length && accountsReady) $('accounts').append(node('p', '没有匹配的账号或历史记录', 'empty muted'))
  $('count').textContent = '匹配 ' + visible.length + ' / ' + allAccounts().length + ' 个'
  syncSelection(visible)
  paintActivity()
}
function filterOptions() {
  const all = allAccounts(),
    plans = new Set(all.map((a) => a.plan || '未知')),
    groups = new Set(all.flatMap((a) => a.group_ids || []))
  function update(id, items, label) {
    const select = $(id),
      prior = select.value
    options(select, items, label)
    if (items.some((i) => i.id === prior)) select.value = prior
  }
  update(
    'plan-filter',
    [...plans].sort().map((id) => ({ id })),
    '全部订阅',
  )
  update(
    'group-filter',
    [{ id: 'ungrouped', name: '未分组' }, ...[...groups].sort().map((name) => ({ id: 'id:' + name, name }))],
    '全部分组',
  )
}
async function history() {
  // A test can finish while earlier pages still contain the old occupant of its slot.
  const updates = new Map(),
    status = $('history-status')
  pendingHistory = updates
  status.classList.remove('failed')
  status.textContent = '正在加载历史记录…'
  let cursor = 0,
    all = []
  try {
    do {
      const body = await api('history', { cursor })
      if (pendingHistory !== updates) return
      all.push(...body.runs)
      cursor = body.next
    } while (cursor != null)
    historyReady = true
    replaceHistory([...updates.values(), ...all.filter((run) => !updates.has(run.slot))])
    status.textContent = ''
  } catch (e) {
    if (pendingHistory !== updates) return
    status.classList.add('failed')
    status.textContent = '历史记录加载失败，结果可能不完整。请点击刷新重试。' + e.message
    throw e
  } finally {
    if (pendingHistory === updates) pendingHistory = null
  }
}
function replaceHistory(all) {
  runs = all.sort((a, b) => b.created_at - a.created_at)
  grouped = new Map()
  for (const run of runs) {
    if (!grouped.has(run.account_id)) grouped.set(run.account_id, [])
    grouped.get(run.account_id).push(run)
  }
  filterOptions()
  const retained = new Set(runs.filter((r) => ['completed', 'stopped'].includes(r.status)).map((r) => r.id))
  for (const id of runCache.keys()) if (!retained.has(id)) runCache.delete(id)
  drawAccounts()
}
function queueHistory() {
  historyQueue = historyQueue.catch(() => {}).then(history)
  return historyQueue
}
function mergeSummaries(summaries) {
  for (const run of summaries) pendingHistory?.set(run.slot, run)
  const changed = new Set(summaries.map((r) => r.slot))
  replaceHistory([...summaries, ...runs.filter((r) => !changed.has(r.slot))])
}
function backgroundDrawing(run) {
  return drawingNames[run.kind] && ['high', 'xhigh'].includes(run.effort)
}
async function drawRequest(path, pending, deadline) {
  const remaining = deadline - performance.now()
  const timeout = Error(
    path === 'draw' ? '未确认后台是否接收绘图，请核对历史记录' : '等待绘图结果超时，后台可能仍在执行，请稍后刷新历史',
  )
  if (remaining <= 0) throw timeout
  let timer
  try {
    return await Promise.race([
      api(path, { runs: pending.map(({ id, slot }) => ({ id, slot })) }, deadline),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(timeout), remaining)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}
async function drawBatch(pending) {
  // Submit once. Even after a pause or a per-account error, finish watching accepted runs.
  let { results } = await drawRequest('draw', pending, performance.now() + 50_000)
  const deadline = performance.now() + (drawingModelSeconds + 30) * 1000
  let firstError
  while (pending.length) {
    const byId = new Map(results.map((result) => [result.id, result]))
    const summaries = []
    pending = pending.filter((run) => {
      const result = byId.get(run.id)
      if (result?.status === 'running' && !result.error) {
        activities.get(run.account_id).phase = '等待后台绘图'
        return true
      }
      if (
        result?.status === 'completed' &&
        !result.error &&
        result.summary?.id === run.id &&
        result.summary.slot === run.slot
      )
        summaries.push(result.summary)
      else firstError ||= Error(result?.error || '后台绘图结果缺失，请核对历史记录')
      setActivity(null, run.account_id)
      return false
    })
    if (summaries.length) mergeSummaries(summaries)
    if (!pending.length) break
    paintActivity()
    await new Promise((resolve) => setTimeout(resolve, Math.min(4000, deadline - performance.now())))
    results = (await drawRequest('draw-status', pending, deadline)).results
  }
  if (firstError) throw firstError
}
async function drive(run, accountIndex = 1, accountTotal = 1) {
  while (run.status === 'ready' && !paused) {
    setActivity({
      accountId: run.account_id,
      name: accountTitle(runAccount(run)),
      kind: run.kind,
      question: run.attempts.length + 1,
      questions: run.jobs.length,
      accountIndex,
      accountTotal,
      phase: backgroundDrawing(run) ? '等待后台接收' : '等待模型返回',
    })
    if (backgroundDrawing(run)) return drawBatch([run])
    run = (await api('step', { id: run.id, slot: run.slot })).run
    const item = activities.get(run.account_id)
    if (item) item.phase = '正在刷新结果'
    paintActivity()
    runCache.delete(run.id)
    await queueHistory()
  }
  return run
}
async function perform(work) {
  if (busy || refreshing) return
  paused = false
  $('error').textContent = ''
  $('progress-panel').classList.remove('idle')
  locked(true)
  try {
    await work()
    $('progress').textContent = paused ? '已暂停，可在历史记录中继续' : '测试已完成'
  } catch (e) {
    error(e)
    setActivity(null)
    $('progress').textContent = '执行已中止，请刷新历史核对请求状态'
    try {
      await history()
    } catch {}
  } finally {
    setActivity(null)
    locked(false)
  }
}
async function startAccounts(ids) {
  if (busy) throw Error('已有测试在执行')
  if (!ids.length) throw Error('请至少选择一个账号')
  if (!$('key').value || !$('model').value) throw Error('请选择 Client Key 和模型')
  if (!$('config').reportValidity() || refreshing) return
  const kind = $('kind').value,
    limit = Number($('parallel').value)
  const effort = kind === 'top_p' ? 'low' : kind === 'audio' || kind === 'fingerprint' ? 'none' : $('effort').value
  const query = {
    kind,
    key_id: $('key').value,
    model: $('model').value,
    effort,
    variant: kind === 'pelican' ? $('variant').value : 'original',
    runs: kind === 'candy' ? Number($('runs').value) : 1,
  }
  await perform(async () => {
    let firstError = null
    const indexById = new Map(ids.map((id, i) => [id, i + 1]))
    for (let offset = 0; offset < ids.length && !paused; offset += limit) {
      const prepared = await Promise.all(
        ids.slice(offset, offset + limit).map(async (account_id) => {
          const a = accounts.find((a) => a.id === account_id)
          try {
            if (!selectable(a)) throw Error('账号不可测试，请刷新列表')
            setActivity({
              accountId: account_id,
              name: accountTitle(a),
              kind,
              accountIndex: indexById.get(account_id),
              accountTotal: ids.length,
              phase: '正在准备测试',
            })
            return (await api('start', { ...query, account_id })).run
          } catch (e) {
            firstError ||= e
            setActivity(null, account_id)
            return null
          }
        }),
      )
      if (firstError) throw firstError
      let pending = prepared.filter(Boolean)
      if (paused) await queueHistory()
      while (pending.length && !paused && !firstError) {
        for (const run of pending)
          setActivity({
            accountId: run.account_id,
            name: accountTitle(runAccount(run)),
            kind,
            question: run.attempts.length + 1,
            questions: run.jobs.length,
            accountIndex: indexById.get(run.account_id),
            accountTotal: ids.length,
            phase: backgroundDrawing(run) ? '等待后台接收' : '等待模型返回',
          })
        if (backgroundDrawing(pending[0])) {
          await drawBatch(pending)
          break
        }
        const { results } = await api('steps', { runs: pending.map(({ id, slot }) => ({ id, slot })) })
        const byId = new Map(results.map((result) => [result.id, result]))
        pending = pending.filter((run) => {
          const result = byId.get(run.id)
          if (!result || result.error) {
            firstError ||= Error(result?.error || '批量结果缺失')
            setActivity(null, run.account_id)
            return false
          }
          run.attempts.push({})
          run.status = result.status
          if (run.status !== 'ready') {
            setActivity(null, run.account_id)
            return false
          }
          return true
        })
        if (results.length && results.every((result) => result.summary))
          mergeSummaries(results.map((result) => result.summary))
        else await queueHistory()
      }
      // A management failure leaves accounting uncertain. Never retry or launch another group.
      if (firstError) throw firstError
      if (paused && offset + limit < ids.length)
        $('error').textContent = '本批之后的 ' + (ids.length - offset - limit) + ' 个账号尚未创建测试。'
    }
  })
}
$('config').onsubmit = (e) => {
  e.preventDefault()
  startAccounts(
    visibleAccounts()
      .filter((a) => selected.has(a.id) && selectable(a))
      .map((a) => a.id),
  ).catch(error)
}
$('pause').onclick = () => {
  paused = true
  $('pause').disabled = true
  $('pause').textContent = activity?.question ? '正在等待本题结束…' : '正在等待准备完成…'
  paintActivity()
}
$('all').onchange = () => {
  for (const a of visibleAccounts().filter(selectable))
    $('all').checked ? selected.add(a.id) : selected.delete(a.id)
  drawAccounts()
}
$('clear').onclick = () => {
  selected.clear()
  drawAccounts()
}
$('runs').oninput = () => syncSelection()
$('key').onchange = () => {
  $('error').textContent = ''
  selected.clear()
  autoModel = true
  models()
}
function resultFilters() {
  const kind = historyMode ? $('history-scope').value : $('kind').value
  const filter = $('account-filter')
  filter.querySelector('[value=wrong]').hidden = kind !== 'all' && kind !== 'candy'
  filter.querySelector('[value=hit]').hidden = kind !== 'all' && !probeKinds.includes(kind)
  if (filter.selectedOptions[0]?.hidden) filter.value = 'all'
}
function refilter() {
  resultFilters()
  page = 1
  drawAccounts()
}
$('account-search').oninput = refilter
for (const id of [
  'history-scope',
  'account-filter',
  'account-sort',
  'plan-filter',
  'group-filter',
  'state-filter',
  'effort',
])
  $(id).onchange = refilter
for (const item of $('overview').children)
  item.onclick = () => {
    $('account-filter').value = item.getAttribute('aria-pressed') === 'true' ? 'all' : item.dataset.filter
    refilter()
  }
$('reset').onclick = () => {
  for (const id of ['account-search', 'plan-filter', 'group-filter', 'state-filter']) $(id).value = ''
  $('account-filter').value = 'all'
  $('account-sort').value = 'default'
  $('history-scope').value = historyMode ? 'all' : 'current'
  refilter()
}
function changePage(delta) {
  page += delta
  drawAccounts()
  document.querySelector('.account-panel').scrollIntoView({ block: 'start' })
}
$('prev').onclick = () => changePage(-1)
$('next').onclick = () => changePage(1)
let previousScope = 'current'
function view(showHistory) {
  if (historyMode === showHistory) return
  historyMode = showHistory
  $('show-accounts').setAttribute('aria-pressed', String(!showHistory))
  $('show-history').setAttribute('aria-pressed', String(showHistory))
  document.querySelector('main').classList.toggle('history-mode', showHistory)
  $('history-list').hidden = !showHistory
  $('overview').hidden = $('accounts').hidden = $('account-columns').hidden = showHistory
  const scope = $('history-scope')
  if (showHistory) {
    previousScope = scope.value
    scope.replaceChildren(
      new Option('全部测试', 'all'),
      ...Object.entries(kindNames).map(([k, v]) => new Option(v, k)),
    )
    $('accounts').replaceChildren()
  } else {
    scope.replaceChildren(new Option('当前类型', 'current'), new Option('全部测试', 'all'))
    scope.value = previousScope
    $('history-list').replaceChildren()
  }
  $('account-filter').value = 'all'
  $('account-filter').querySelector('[value="untested"]').hidden = showHistory
  refilter()
}
$('show-accounts').onclick = () => view(false)
$('show-history').onclick = () => view(true)
$('close-record').onclick = () => $('record-preview').close()
$('record-preview').onclose = () => $('record-content').replaceChildren()
let lastKind = 'candy',
  autoModel = true
$('model').onchange = () => {
  autoModel = false
  drawAccounts()
}
function configure() {
  const kind = $('kind').value,
    probe = probeKinds.includes(kind)
  $('runs-label').hidden = kind !== 'candy'
  $('variant-label').hidden = kind !== 'pelican'
  $('effort-label').hidden = kind === 'fingerprint' || probe
  $('runs').disabled = kind !== 'candy'
  $('account-sort').querySelector('[value=rate]').disabled = kind !== 'candy'
  if (kind !== 'candy' && $('account-sort').value === 'rate') $('account-sort').value = 'default'
  if (['wrong', 'hit'].includes($('account-filter').value)) $('account-filter').value = 'all'
  $('hint').textContent = {
    fingerprint: '随机抽取 3 道挑战。仅在 3 份回答都有效时计算参考库内的概率。',
    audio: '发送 10 毫秒静音。NONE 或明确拒绝音频输入会命中信号，建议使用 gpt-6.3-astra。',
    top_p: '读取返回的 top_p。仅对 gpt-6.3-astra 应用规则，0.98 命中，1 未命中。固定使用 low。',
    pelican: '点击缩略图放大查看，绘图质量由人工判断。',
    donald: '最多 10 笔，每次 M 或 m 算一笔。禁用工具和看图自检，可放大比较、保存 HTML。',
    candy: '回答中出现独立数字 21 即计为答对，可在报告中核对原文。',
  }[kind]
  if (drawingNames[kind]) $('hint').textContent += ` high 和 xhigh 由后台绘图，模型请求最长 ${drawingModelSeconds} 秒。`
  if (autoModel && probe !== probeKinds.includes(lastKind)) {
    const ids = [...$('model').options].map((o) => o.value).filter(Boolean)
    $('model').value = defaultModel(ids)
  }
  lastKind = kind
}
$('kind').onchange = () => {
  configure()
  refilter()
}
configure()
resultFilters()
$('close-preview').onclick = () => $('preview').close()
$('preview').addEventListener('close', () => {
  $('drawing').removeAttribute('src')
  $('save-html').onclick = $('copy-html').onclick = null
  $('export-text').value = ''
  $('export-text').hidden = true
  $('export-status').textContent = ''
})
$('drawing').onerror = () => {
  $('preview-error').textContent = '画面无法显示，请关闭预览并展开回答原文'
}
async function loadKeys(key, model) {
  const { keys } = await api('keys')
  if (!Array.isArray(keys)) throw Error('Client Key 列表不完整，请刷新')
  options($('key'), keys, keys.length ? '请选择 Client Key' : '没有已启用的 Client Key')
  if (keys.some((k) => k.id === key)) $('key').value = key
  else if (key) {
    selected.clear()
    error(Error('原 Client Key 已不可用，请重新选择 Key 和账号'))
  } else if (keys.length && !initialized) $('key').value = keys[0].id
  initialized = true
  $('key').disabled = !keys.length
  if (!accountsReady) $('progress').textContent = '正在加载账号…'
  // Selection stays interactive while models and access checks are in flight.
  // models() rejects stale results using modelVersion and starts with no grants.
  void models(model)
}
async function loadAccounts() {
  const data = await api('accounts')
  if (!Array.isArray(data.accounts)) throw Error('账号列表不完整，请刷新')
  accounts = data.accounts
  const enabled = new Set(accounts.filter((a) => a.enabled).map((a) => a.id))
  for (const id of selected) if (!enabled.has(id)) selected.delete(id)
  accountsReady = true
  filterOptions()
  drawAccounts()
}
async function refresh() {
  if (busy || refreshing) return
  const key = $('key').value,
    model = $('model').value
  refreshing = true
  accountsReady = false
  allowed = null
  modelVersion++
  $('progress-panel').classList.remove('idle')
  $('error').textContent = ''
  $('refresh').disabled = true
  $('key').disabled = true
  options($('model'), [], '先选择 Client Key')
  $('progress').textContent = '正在加载 Client Key 和账号…'
  syncSelection()
  runCache.clear()
  const results = await Promise.allSettled([loadKeys(key, model), loadAccounts()])
  refreshing = false
  $('refresh').disabled = false
  const failures = results.filter((r) => r.status === 'rejected')
  if (failures.length) {
    selected.clear()
    if (results[0].status === 'rejected' && !key) options($('key'), [], 'Client Key 加载失败')
    error(Error(failures.map((r) => r.reason.message).join(' · ')))
    $('progress').textContent = '加载失败，请重试'
  } else {
    $('progress').textContent = $('key').disabled ? '没有已启用的 Client Key' : '选择账号后开始测试'
    $('progress-panel').classList.toggle('idle', !$('key').disabled)
  }
  syncSelection()
  // History has its own loading/error status and must never block choosing a key or testing.
  history().catch(() => {})
}
let initialized = false
$('refresh').onclick = refresh
refresh()
