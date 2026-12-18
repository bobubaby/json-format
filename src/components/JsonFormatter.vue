<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import UiIcon from './UiIcon.vue'
import { formatJson, tokenizeJsonLine } from '../utils/jsonTool'

const STORAGE_KEY = 'deepReport.jsonTool'
const MAX_FILE_BYTES = 20 * 1024 * 1024
const SAMPLE_MAX_SAVE = 200000
const LINE_H = 22
const PAD_Y = 14
const OVERSCAN = 8
const LONG_LINE = 2000
const CHUNK = 1000
const MAX_MATCHES = 800

const SAMPLE = `{
  "orderId": 1876543210987654321,
  "userId": 9007199254740993,
  "status": "paid",
  "customer": {
    "name": "林知微",
    "vip": true,
    "email": "lin@example.com",
    "tags": ["科技", "研究", "付费会员"]
  },
  "items": [
    {
      "sku": "SSB-2026-001",
      "title": "固态电池 \\u6df7\\u5408\\u56fa\\u6001",
      "price": 1299.5,
      "qty": 2,
      "discount": null
    },
    {
      "sku": "CHIP-A19-128",
      "title": "边缘计算模组",
      "price": 459.9,
      "qty": 1,
      "attrs": { "core": 8, "memory": "128GB", "power": 12.5 }
    }
  ],
  "total": 3058.9,
  "paidAt": "2026-12-18T09:30:00+08:00",
  "ext": { "channel": "web", "remark": "" }
}`

function readSaved() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return {}
    const data = JSON.parse(raw)
    return data && typeof data === 'object' ? data : {}
  } catch {
    return {}
  }
}

const saved = readSaved()

const input = ref(typeof saved.input === 'string' ? saved.input : '')
const indent = ref(saved.indent === 4 || saved.indent === 'tab' ? saved.indent : 2)
const compact = ref(Boolean(saved.compact))
const sortKeys = ref(Boolean(saved.sortKeys))
const decodeUnicode = ref(Boolean(saved.decodeUnicode))
const lenient = ref(Boolean(saved.lenient))

const fileName = ref('')
const result = ref(null)
const parseError = ref(null)
const formatMs = ref(0)
const warningsOpen = ref(false)
const dragOver = ref(false)
const cursorPos = ref({ line: 1, col: 1 })

const query = ref('')
const matches = ref([])
const matchesByLine = shallowRef(new Map())
const currentMatch = ref(-1)
const searchTruncated = ref(false)

const flashLine = ref(-1)

const toast = ref({ show: false, text: '', kind: 'info' })

const inputEl = ref(null)
const outBody = ref(null)
const fileInput = ref(null)
const searchInput = ref(null)

const inScrollTop = ref(0)
const inViewH = ref(400)
const outScrollTop = ref(0)
const outViewH = ref(360)

const indentOptions = [
  { value: 2, label: '2 空格' },
  { value: 4, label: '4 空格' },
  { value: 'tab', label: 'Tab' }
]

let formatTimer = null
let lastFormatted = null
let searchTimer = null
let saveTimer = null
let toastTimer = null
let flashTimer = null
let rafId = 0
let dragDepth = 0
let resizeObserver = null
const tokenCache = new Map()

/* ---------- 基础统计 ---------- */

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

const inputLineCount = computed(() => {
  const text = input.value
  if (!text) return 1
  let count = 1
  let idx = text.indexOf('\n')
  while (idx !== -1) {
    count += 1
    idx = text.indexOf('\n', idx + 1)
  }
  return count
})

const inputBytes = computed(() => new Blob([input.value]).size)
const outputBytes = computed(() => (result.value ? new Blob([result.value.text]).size : 0))

const formattedLineCount = computed(() => (result.value ? result.value.lines.length : 0))

const indentLabel = computed(() => {
  if (indent.value === 4) return '4 空格'
  if (indent.value === 'tab') return 'Tab'
  return '2 空格'
})

const inputMeta = computed(() => {
  if (!input.value) return '等待输入'
  const head = fileName.value ? `${fileName.value} · ` : ''
  return `${head}${inputLineCount.value} 行 · ${formatBytes(inputBytes.value)}`
})

const outputMeta = computed(() => {
  const res = result.value
  if (!res) return '等待输入'
  const mode = res.compact ? '压缩' : `美化 · ${indentLabel.value}`
  return `${mode} · ${formattedLineCount.value} 行 · ${formatBytes(outputBytes.value)}`
})

const errorCaret = computed(() => {
  const err = parseError.value
  if (!err) return ''
  return `${' '.repeat(Math.max(0, err.caret))}^`
})

/* ---------- 格式化 ---------- */

function showToast(text, kind = 'info') {
  toast.value = { show: true, text, kind }
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    toast.value.show = false
  }, 2600)
}

function runFormat() {
  clearTimeout(formatTimer)
  formatTimer = null
  const raw = input.value
  lastFormatted = raw
  if (!raw.trim()) {
    parseError.value = null
    result.value = null
    formatMs.value = 0
    return
  }
  const started = typeof performance !== 'undefined' ? performance.now() : Date.now()
  const res = formatJson(raw, {
    indent: indent.value,
    compact: compact.value,
    sortKeys: sortKeys.value,
    decodeUnicode: decodeUnicode.value,
    lenient: lenient.value
  })
  const elapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - started
  formatMs.value = Math.max(1, Math.round(elapsed))
  if (res.ok) {
    parseError.value = null
    result.value = res
  } else {
    result.value = null
    parseError.value = res.error
  }
}

function scheduleFormat() {
  clearTimeout(formatTimer)
  const delay = input.value.length > 1000000 ? 600 : 220
  formatTimer = setTimeout(() => {
    formatTimer = null
    if (input.value !== lastFormatted) runFormat()
  }, delay)
}

function scheduleSave() {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    saveTimer = null
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          input: input.value.length <= SAMPLE_MAX_SAVE ? input.value : '',
          indent: indent.value,
          compact: compact.value,
          sortKeys: sortKeys.value,
          decodeUnicode: decodeUnicode.value,
          lenient: lenient.value
        })
      )
    } catch {
      /* 忽略存储异常（如隐私模式或超限） */
    }
  }, 400)
}

/* ---------- 虚拟化渲染模型 ---------- */

const totalLineCount = computed(() => (result.value ? result.value.lines.length : 0))

const longLines = computed(() => {
  const res = result.value
  if (!res) return false
  const lines = res.lines
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].length > LONG_LINE) return true
  }
  return false
})

// 超长行（如压缩后的单行）按 CHUNK 切分为多条视觉行，避免一次渲染百万字符
const rowIndex = computed(() => {
  const res = result.value
  if (!res || !longLines.value) return null
  const lines = res.lines
  const starts = new Uint32Array(lines.length + 1)
  let total = 0
  for (let i = 0; i < lines.length; i += 1) {
    starts[i] = total
    const len = lines[i].length
    total += len <= LONG_LINE ? 1 : Math.ceil(len / CHUNK)
  }
  starts[lines.length] = total
  return { starts, total }
})

const totalRows = computed(() => (rowIndex.value ? rowIndex.value.total : totalLineCount.value))

const canvasHeight = computed(() => PAD_Y * 2 + totalRows.value * LINE_H)

const visibleStart = computed(() =>
  Math.max(0, Math.floor((outScrollTop.value - PAD_Y) / LINE_H) - OVERSCAN)
)
const visibleEnd = computed(() =>
  Math.min(totalRows.value, Math.ceil((outScrollTop.value - PAD_Y + outViewH.value) / LINE_H) + OVERSCAN)
)

function rowInfo(row) {
  const res = result.value
  if (!res) return null
  const lines = res.lines
  if (!rowIndex.value) {
    const line = lines[row]
    if (line === undefined) return null
    return { row, lineIdx: row, start: 0, text: line, cont: false, long: false }
  }
  const starts = rowIndex.value.starts
  let lo = 0
  let hi = lines.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (starts[mid] <= row) lo = mid
    else hi = mid - 1
  }
  const lineIdx = lo
  const full = lines[lineIdx]
  if (full.length <= LONG_LINE) {
    return { row, lineIdx, start: 0, text: full, cont: false, long: false }
  }
  const chunkIdx = row - starts[lineIdx]
  const start = chunkIdx * CHUNK
  return {
    row,
    lineIdx,
    start,
    text: full.slice(start, start + CHUNK),
    cont: chunkIdx > 0,
    long: true
  }
}

function rowForLine(lineIdx) {
  const res = result.value
  if (!res) return 0
  const safe = Math.max(0, Math.min(lineIdx, res.lines.length - 1))
  return rowIndex.value ? rowIndex.value.starts[safe] : safe
}

const dupLines = computed(() => {
  const set = new Set()
  const res = result.value
  if (!res) return set
  for (const w of res.warnings) {
    if (w.outLine >= 0) set.add(w.outLine)
  }
  return set
})

function lineTokens(lineIdx, text) {
  let cached = tokenCache.get(lineIdx)
  if (cached) return cached
  cached = tokenizeJsonLine(text)
  if (tokenCache.size > 3000) tokenCache.clear()
  tokenCache.set(lineIdx, cached)
  return cached
}

function splitTokens(tokens, marks) {
  const pieces = []
  let pos = 0
  let markCursor = 0
  for (const tok of tokens) {
    const tokStart = pos
    const tokEnd = pos + tok.v.length
    while (markCursor < marks.length && marks[markCursor].end <= tokStart) markCursor += 1
    let cursor = tokStart
    let k = markCursor
    while (k < marks.length && marks[k].start < tokEnd) {
      const mk = marks[k]
      const from = Math.max(mk.start, cursor)
      const to = Math.min(mk.end, tokEnd)
      if (from > cursor) pieces.push({ t: tok.t, v: tok.v.slice(cursor - tokStart, from - tokStart) })
      if (to > from) {
        pieces.push({
          t: tok.t,
          v: tok.v.slice(from - tokStart, to - tokStart),
          mark: true,
          cur: mk.cur
        })
      }
      cursor = to
      if (mk.end <= tokEnd) k += 1
      else break
    }
    if (cursor < tokEnd) pieces.push({ t: tok.t, v: tok.v.slice(cursor - tokStart) })
    pos = tokEnd
  }
  return pieces
}

function buildRow(info, current, markMap, dup, flash) {
  const text = info.text
  const lineMarks = markMap.get(info.lineIdx)
  let marks = null
  if (lineMarks && lineMarks.length) {
    const from = info.start
    const to = from + text.length
    for (const m of lineMarks) {
      if (m.end <= from) continue
      if (m.start >= to) break
      if (!marks) marks = []
      marks.push({
        start: Math.max(m.start, from) - from,
        end: Math.min(m.end, to) - from,
        idx: m.idx,
        cur: m.idx === current
      })
    }
  }
  const tokens = info.long ? [{ t: 'plain', v: text }] : lineTokens(info.lineIdx, text)
  const pieces = marks ? splitTokens(tokens, marks) : tokens
  return {
    row: info.row,
    lineIdx: info.lineIdx,
    cont: info.cont,
    dup: !info.cont && dup.has(info.lineIdx),
    flash: !info.cont && flash === info.lineIdx,
    pieces
  }
}

const visibleRows = computed(() => {
  const res = result.value
  if (!res) return []
  const rows = []
  const start = visibleStart.value
  const end = visibleEnd.value
  const current = currentMatch.value
  const markMap = matchesByLine.value
  const dup = dupLines.value
  const flash = flashLine.value
  for (let r = start; r < end; r += 1) {
    const info = rowInfo(r)
    if (!info) continue
    rows.push(buildRow(info, current, markMap, dup, flash))
  }
  return rows
})

const visibleGutter = computed(() => {
  const list = []
  const dup = dupLines.value
  for (const r of visibleRows.value) {
    if (r.cont) continue
    list.push({ n: r.lineIdx + 1, row: r.row, dup: dup.has(r.lineIdx) })
  }
  return list
})

/* ---------- 原始输入区 ---------- */

const inputGutterStart = computed(() =>
  Math.max(0, Math.floor((inScrollTop.value - PAD_Y) / LINE_H) - OVERSCAN)
)
const inputGutterEnd = computed(() =>
  Math.min(inputLineCount.value, Math.ceil((inScrollTop.value - PAD_Y + inViewH.value) / LINE_H) + OVERSCAN)
)
const visibleInputLines = computed(() => {
  const list = []
  for (let n = inputGutterStart.value + 1; n <= inputGutterEnd.value; n += 1) list.push(n)
  return list
})
const inputGutterStyle = computed(() => ({
  transform: `translateY(${PAD_Y + inputGutterStart.value * LINE_H - inScrollTop.value}px)`
}))

function onInputScroll(event) {
  inScrollTop.value = event.target.scrollTop
}

/* ---------- 查找 ---------- */

const searchLabel = computed(() => {
  if (!query.value.trim()) return ''
  if (!matches.value.length) return '无匹配'
  return `${currentMatch.value + 1} / ${matches.value.length}${searchTruncated.value ? '+' : ''}`
})

function runSearch() {
  const q = query.value.trim()
  const res = result.value
  if (!q || !res) {
    matches.value = []
    matchesByLine.value = new Map()
    currentMatch.value = -1
    searchTruncated.value = false
    return
  }
  const needle = q.toLowerCase()
  const lines = res.lines
  const list = []
  const map = new Map()
  let truncated = false
  outer: for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
    const line = lines[lineIdx]
    const lower = line.toLowerCase()
    let from = 0
    while (true) {
      const at = lower.indexOf(needle, from)
      if (at === -1) break
      const m = { line: lineIdx, start: at, end: at + needle.length, idx: list.length }
      list.push(m)
      let lineList = map.get(lineIdx)
      if (!lineList) {
        lineList = []
        map.set(lineIdx, lineList)
      }
      lineList.push(m)
      if (list.length >= MAX_MATCHES) {
        truncated = true
        break outer
      }
      from = at + Math.max(1, needle.length)
    }
  }
  matches.value = list
  matchesByLine.value = map
  searchTruncated.value = truncated
  currentMatch.value = -1
  if (list.length) jumpToMatch(0)
}

function scrollOutputToRow(row, center = true) {
  const el = outBody.value
  if (!el) return
  const target = PAD_Y + row * LINE_H
  const viewH = el.clientHeight || outViewH.value
  const top = center ? target - Math.max(LINE_H * 2, viewH * 0.32) : Math.max(0, target - viewH * 0.3)
  el.scrollTop = Math.max(0, top)
  outScrollTop.value = el.scrollTop
}

function jumpToMatch(index) {
  const m = matches.value[index]
  const res = result.value
  if (!m || !res) return
  currentMatch.value = index
  nextTick(() => {
    const full = res.lines[m.line] || ''
    let row = rowForLine(m.line)
    if (rowIndex.value && full.length > LONG_LINE) row += Math.floor(m.start / CHUNK)
    scrollOutputToRow(row, true)
  })
}

function stepMatch(delta) {
  const total = matches.value.length
  if (!total) return
  jumpToMatch((currentMatch.value + delta + total) % total)
}

function flushSearch() {
  if (!searchTimer) return false
  clearTimeout(searchTimer)
  searchTimer = null
  runSearch()
  return true
}

function onSearchEnter(event) {
  if (!query.value.trim()) return
  if (flushSearch()) return
  stepMatch(event.shiftKey ? -1 : 1)
}

function clearSearch() {
  query.value = ''
  clearTimeout(searchTimer)
  searchTimer = null
  runSearch()
}

function onOutputScroll() {
  if (rafId) return
  rafId = requestAnimationFrame(() => {
    rafId = 0
    if (outBody.value) outScrollTop.value = outBody.value.scrollTop
  })
}

/* ---------- 错误与警告定位 ---------- */

function jumpToError() {
  const err = parseError.value
  const el = inputEl.value
  if (!err || !el) return
  const bom = input.value.charCodeAt(0) === 0xfeff ? 1 : 0
  const idx = Math.max(0, Math.min(err.index + bom, input.value.length))
  const end = Math.min(input.value.length, idx + 1)
  el.focus()
  el.setSelectionRange(idx, Math.max(idx, end))
  el.scrollTop = Math.max(0, PAD_Y + (err.line - 1) * LINE_H - el.clientHeight / 3)
  inScrollTop.value = el.scrollTop
  updateCursor()
}

function jumpToWarning(warning) {
  if (!result.value || warning.outLine < 0) return
  const lineIdx = warning.outLine
  nextTick(() => {
    scrollOutputToRow(rowForLine(lineIdx), true)
  })
  flashLine.value = lineIdx
  clearTimeout(flashTimer)
  flashTimer = setTimeout(() => {
    flashLine.value = -1
  }, 1600)
}

/* ---------- 输入区交互 ---------- */

function updateCursor() {
  const el = inputEl.value
  if (!el) return
  const pos = el.selectionStart || 0
  const text = input.value
  let line = 1
  let lastNl = -1
  for (let i = 0; i < pos && i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) {
      line += 1
      lastNl = i
    }
  }
  cursorPos.value = { line, col: pos - lastNl }
}

function insertSpaces() {
  const el = inputEl.value
  if (!el) return
  const start = el.selectionStart ?? 0
  const end = el.selectionEnd ?? start
  const text = input.value
  input.value = `${text.slice(0, start)}  ${text.slice(end)}`
  nextTick(() => {
    el.selectionStart = el.selectionEnd = start + 2
    updateCursor()
  })
}

function onInputKeydown(event) {
  if (event.key === 'Tab' && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey) {
    event.preventDefault()
    insertSpaces()
    return
  }
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
    event.preventDefault()
    runFormat()
    if (parseError.value) {
      showToast(`格式化失败：第 ${parseError.value.line} 行第 ${parseError.value.column} 列`, 'error')
    } else if (result.value) {
      showToast('已按当前选项更新结果', 'success')
    }
  }
}

/* ---------- 文件 / 示例 / 清空 ---------- */

function decodeBuffer(buffer) {
  const bytes = new Uint8Array(buffer)
  if (bytes.length >= 2) {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) {
      return new TextDecoder('utf-16le').decode(bytes.subarray(2))
    }
    if (bytes[0] === 0xfe && bytes[1] === 0xff) {
      return new TextDecoder('utf-16be').decode(bytes.subarray(2))
    }
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    /* 不是合法 UTF-8，尝试按 GB18030 解码 */
  }
  try {
    return new TextDecoder('gb18030').decode(bytes)
  } catch {
    return new TextDecoder('utf-8').decode(bytes)
  }
}

async function loadFile(file) {
  if (!file) return
  if (file.size > MAX_FILE_BYTES) {
    showToast(`文件超过 ${Math.round(MAX_FILE_BYTES / 1024 / 1024)} MB，请拆分后再导入`, 'error')
    return
  }
  try {
    const buffer = await file.arrayBuffer()
    input.value = decodeBuffer(buffer)
    fileName.value = file.name || ''
    runFormat()
    showToast(`已载入 ${file.name || '文件'}`, 'success')
  } catch {
    showToast('读取文件失败，请确认文件可读后重试', 'error')
  }
}

function pickFile() {
  fileInput.value?.click()
}

function onFileChange(event) {
  const chosen = event.target.files?.[0] || null
  event.target.value = ''
  if (chosen) loadFile(chosen)
}

function loadSample() {
  input.value = SAMPLE
  fileName.value = ''
  query.value = ''
  runFormat()
  showToast('已填入示例 JSON', 'info')
  nextTick(() => {
    if (inputEl.value) inputEl.value.scrollTop = 0
    inScrollTop.value = 0
    updateCursor()
  })
}

function clearAll() {
  input.value = ''
  fileName.value = ''
  query.value = ''
  clearTimeout(formatTimer)
  formatTimer = null
  result.value = null
  parseError.value = null
  formatMs.value = 0
  warningsOpen.value = false
  flashLine.value = -1
  inScrollTop.value = 0
  if (inputEl.value) inputEl.value.scrollTop = 0
  nextTick(() => {
    inputEl.value?.focus()
    updateCursor()
  })
  scheduleSave()
}

function hasFiles(event) {
  const types = event.dataTransfer?.types
  if (!types) return false
  for (const t of Array.from(types)) {
    if (String(t).toLowerCase() === 'files') return true
  }
  return false
}

function onDragEnter(event) {
  if (!hasFiles(event)) return
  event.preventDefault()
  dragDepth += 1
  dragOver.value = true
}

function onDragOver(event) {
  if (!hasFiles(event)) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
}

function onDragLeave() {
  if (!dragOver.value) return
  dragDepth = Math.max(0, dragDepth - 1)
  if (dragDepth === 0) dragOver.value = false
}

function onDrop(event) {
  dragDepth = 0
  dragOver.value = false
  const files = event.dataTransfer?.files
  if (files && files.length) {
    loadFile(files[0])
    return
  }
  const text = event.dataTransfer?.getData('text/plain') || ''
  if (text.trim()) {
    input.value = text
    fileName.value = ''
    runFormat()
  }
}

/* ---------- 复制 / 下载 ---------- */

async function copyText(text) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      /* 回退到 execCommand */
    }
  }
  try {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.setAttribute('readonly', '')
    ta.style.position = 'fixed'
    ta.style.left = '-9999px'
    ta.style.top = '0'
    document.body.appendChild(ta)
    ta.select()
    const ok = document.execCommand('copy')
    ta.remove()
    return ok
  } catch {
    return false
  }
}

async function copyOutput() {
  const text = result.value?.text
  if (!text) return
  const ok = await copyText(text)
  if (ok) showToast('已复制格式化结果', 'success')
  else showToast('复制失败，请手动全选结果复制', 'error')
}

function downloadOutput() {
  const res = result.value
  if (!res?.text) return
  const blob = new Blob([res.text], { type: 'application/json;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const base = fileName.value ? fileName.value.replace(/\.[^.]+$/, '') : 'formatted'
  const link = document.createElement('a')
  link.href = url
  link.download = `${base}.${res.compact ? 'min' : 'formatted'}.json`
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
  showToast('已开始下载 .json 文件', 'info')
}

/* ---------- 视图尺寸观测 ---------- */

function measureViews() {
  if (inputEl.value) inViewH.value = inputEl.value.clientHeight || 400
  if (outBody.value) outViewH.value = outBody.value.clientHeight || 360
}

function onWindowKeydown(event) {
  if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && (event.key === 'f' || event.key === 'F')) {
    if (!result.value) return
    event.preventDefault()
    searchInput.value?.focus()
    searchInput.value?.select()
  }
}

watch(
  input,
  () => {
    scheduleFormat()
    scheduleSave()
  }
)

watch([indent, compact, sortKeys, decodeUnicode, lenient], () => {
  runFormat()
  scheduleSave()
})

watch(result, () => {
  tokenCache.clear()
  outScrollTop.value = 0
  flashLine.value = -1
  if (outBody.value) outBody.value.scrollTop = 0
  runSearch()
})

watch(query, () => {
  clearTimeout(searchTimer)
  searchTimer = setTimeout(() => {
    searchTimer = null
    runSearch()
  }, 160)
})

watch(outBody, (el, prev) => {
  if (prev && resizeObserver) resizeObserver.unobserve(prev)
  if (el) {
    if (resizeObserver) resizeObserver.observe(el)
    outViewH.value = el.clientHeight || 360
    outScrollTop.value = el.scrollTop
  }
})

onMounted(() => {
  resizeObserver = new ResizeObserver(measureViews)
  if (inputEl.value) resizeObserver.observe(inputEl.value)
  if (outBody.value) resizeObserver.observe(outBody.value)
  window.addEventListener('keydown', onWindowKeydown)
  measureViews()
  runFormat()
  updateCursor()
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onWindowKeydown)
  clearTimeout(formatTimer)
  clearTimeout(searchTimer)
  clearTimeout(saveTimer)
  clearTimeout(toastTimer)
  clearTimeout(flashTimer)
  if (rafId) cancelAnimationFrame(rafId)
  resizeObserver?.disconnect()
  resizeObserver = null
  tokenCache.clear()
})
</script>

<template>
  <section
    class="json-tool"
    @dragenter.prevent="onDragEnter"
    @dragover.prevent="onDragOver"
    @dragleave="onDragLeave"
    @drop.prevent="onDrop"
  >
    <header class="diff-head json-head">
      <div class="diff-head__copy">
        <span class="eyebrow">JSON Studio</span>
        <h1 class="diff-head__title">JSON 格式化</h1>
        <p class="diff-head__lede">
          粘贴或拖入 JSON，实时美化、压缩与语法高亮：大数字原样保留、重复键提醒、错误精确到行列，兼容注释与尾逗号等宽松写法。
        </p>
      </div>
      <div class="diff-head__trust">
        <UiIcon name="shield" :size="15" />
        <span><b>本地处理</b> · 数据不会上传服务器</span>
      </div>
    </header>

    <div class="json-shell">
      <div class="diff-command json-command">
        <div class="diff-command__status">
          <template v-if="parseError">
            <span class="json-status json-status--error">
              <UiIcon name="alert" :size="14" />解析失败
            </span>
            <span class="json-status__detail">第 {{ parseError.line }} 行 · 第 {{ parseError.column }} 列</span>
            <span class="json-status__msg">{{ parseError.message }}</span>
          </template>
          <template v-else-if="result">
            <span class="json-status json-status--ok">
              <UiIcon name="check" :size="14" />JSON 合法
            </span>
            <span class="json-chip">{{ formatBytes(outputBytes) }}</span>
            <span class="json-chip">{{ formattedLineCount }} 行</span>
            <span class="json-chip">{{ result.stats.keys }} 个键</span>
            <span class="json-chip">最大深度 {{ result.stats.maxDepth }}</span>
            <span class="json-chip">{{ formatMs }} ms</span>
            <button
              v-if="result.warnings.length"
              class="json-warnbtn"
              :class="{ 'is-open': warningsOpen }"
              type="button"
              :aria-expanded="warningsOpen"
              @click="warningsOpen = !warningsOpen"
            >
              <UiIcon name="alert" :size="13" />
              {{ result.warnings.length }} 个重复键{{ result.warningsTruncated ? '+' : '' }}
            </button>
          </template>
          <template v-else>
            <span class="diff-command__hint">粘贴 JSON 或拖入文件，右侧会实时显示格式化结果</span>
          </template>
        </div>

        <div class="diff-command__actions">
          <button class="diff-btn" type="button" @click="loadSample">
            <UiIcon name="sample" :size="14" />填入示例
          </button>
          <button class="diff-btn" type="button" @click="pickFile">
            <UiIcon name="upload" :size="14" />导入文件
          </button>
          <input
            ref="fileInput"
            class="json-file-input"
            type="file"
            accept=".json,.jsonc,.txt,application/json,text/plain"
            tabindex="-1"
            aria-hidden="true"
            @change="onFileChange"
          />
          <button class="diff-btn" type="button" :disabled="!input" @click="clearAll">
            <UiIcon name="trash" :size="14" />清空
          </button>
          <button class="diff-btn" type="button" :disabled="!result" @click="copyOutput">
            <UiIcon name="copy" :size="14" />复制结果
          </button>
          <button class="diff-btn json-primary" type="button" :disabled="!result" @click="downloadOutput">
            <UiIcon name="download" :size="14" />下载 .json
          </button>
        </div>
      </div>

      <div class="diff-options json-options">
        <div class="diff-options__group">
          <span class="diff-options__label">输出</span>
          <div class="diff-segment" role="group" aria-label="输出形态">
            <button :class="{ 'is-active': !compact }" type="button" @click="compact = false">美化</button>
            <button :class="{ 'is-active': compact }" type="button" @click="compact = true">压缩</button>
          </div>
          <span class="diff-options__label">缩进</span>
          <div class="diff-segment" role="group" aria-label="缩进方式">
            <button
              v-for="opt in indentOptions"
              :key="opt.value"
              :class="{ 'is-active': indent === opt.value }"
              type="button"
              :disabled="compact"
              @click="indent = opt.value"
            >
              {{ opt.label }}
            </button>
          </div>
          <button
            class="diff-pill"
            :class="{ 'is-on': sortKeys }"
            type="button"
            :aria-pressed="sortKeys"
            @click="sortKeys = !sortKeys"
          >
            键名排序
          </button>
          <button
            class="diff-pill"
            :class="{ 'is-on': decodeUnicode }"
            type="button"
            :aria-pressed="decodeUnicode"
            @click="decodeUnicode = !decodeUnicode"
          >
            解码 \uXXXX
          </button>
          <button
            class="diff-pill"
            :class="{ 'is-on': lenient }"
            type="button"
            :aria-pressed="lenient"
            @click="lenient = !lenient"
          >
            宽松模式
          </button>
        </div>
        <div class="diff-options__tip">
          <span><kbd>Ctrl</kbd> / <kbd>⌘</kbd> + <kbd>Enter</kbd> 立即格式化</span>
          <span><kbd>Ctrl</kbd> / <kbd>⌘</kbd> + <kbd>F</kbd> 查找结果</span>
        </div>
      </div>

      <div class="json-board">
        <section class="json-pane">
          <header class="json-pane__head">
            <span class="diff-pane__badge">原</span>
            <div class="json-pane__title">
              <strong>原始 JSON</strong>
              <span class="json-pane__sub">{{ inputMeta }}</span>
            </div>
            <span class="json-cursor">行 {{ cursorPos.line }} · 列 {{ cursorPos.col }}</span>
          </header>
          <div class="json-editor">
            <div class="json-gutter" aria-hidden="true">
              <div class="json-gutter__window" :style="inputGutterStyle">
                <span v-for="n in visibleInputLines" :key="n">{{ n }}</span>
              </div>
            </div>
            <textarea
              ref="inputEl"
              v-model="input"
              class="json-editor__area"
              wrap="off"
              spellcheck="false"
              autocomplete="off"
              autocapitalize="off"
              placeholder="在此粘贴 JSON…"
              aria-label="原始 JSON 输入"
              @scroll="onInputScroll"
              @keydown="onInputKeydown"
              @click="updateCursor"
              @keyup="updateCursor"
              @focus="updateCursor"
            />
          </div>
        </section>

        <section class="json-pane json-pane--out">
          <header class="json-pane__head">
            <span class="diff-pane__badge">果</span>
            <div class="json-pane__title">
              <strong>格式化结果</strong>
              <span class="json-pane__sub">{{ outputMeta }}</span>
            </div>
            <div v-if="result" class="json-search">
              <svg
                class="json-search__icon"
                viewBox="0 0 24 24"
                width="13"
                height="13"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                aria-hidden="true"
              >
                <circle cx="11" cy="11" r="7" />
                <path d="m20 20-3.5-3.5" />
              </svg>
              <input
                ref="searchInput"
                v-model="query"
                class="json-search__input"
                type="text"
                placeholder="查找…"
                spellcheck="false"
                autocomplete="off"
                aria-label="在结果中查找"
                @keydown.enter.prevent="onSearchEnter"
                @keydown.esc.prevent="clearSearch"
              />
              <span v-if="query" class="json-search__count">{{ searchLabel }}</span>
              <button
                v-if="query"
                class="json-search__btn"
                type="button"
                title="上一个（Shift + Enter）"
                :disabled="!matches.length"
                @click="stepMatch(-1)"
              >
                <UiIcon name="arrowUp" :size="13" />
              </button>
              <button
                v-if="query"
                class="json-search__btn"
                type="button"
                title="下一个（Enter）"
                :disabled="!matches.length"
                @click="stepMatch(1)"
              >
                <UiIcon name="arrowDown" :size="13" />
              </button>
              <button v-if="query" class="json-search__btn" type="button" title="清除查找" @click="clearSearch">
                <UiIcon name="close" :size="13" />
              </button>
            </div>
            <div class="json-pane__tools">
              <button class="diff-iconbtn" type="button" title="复制结果" :disabled="!result" @click="copyOutput">
                <UiIcon name="copy" :size="15" />
              </button>
              <button class="diff-iconbtn" type="button" title="下载 .json" :disabled="!result" @click="downloadOutput">
                <UiIcon name="download" :size="15" />
              </button>
            </div>
          </header>

          <div v-if="parseError" class="json-state json-state--error">
            <div class="json-err" role="alert">
              <span class="json-err__icon"><UiIcon name="alert" :size="18" /></span>
              <div class="json-err__body">
                <p class="json-err__title">{{ parseError.message }}</p>
                <p class="json-err__loc">第 {{ parseError.line }} 行 · 第 {{ parseError.column }} 列</p>
                <pre v-if="parseError.snippet" class="json-err__snippet"><span>{{ parseError.snippet }}</span>&#10;<span class="json-err__caret">{{ errorCaret }}</span></pre>
                <p v-if="parseError.hint" class="json-err__hint"><b>提示</b>{{ parseError.hint }}</p>
                <button class="diff-btn json-err__jump" type="button" @click="jumpToError">
                  定位到原文
                </button>
              </div>
            </div>
          </div>

          <template v-else-if="result">
            <div v-if="warningsOpen && result.warnings.length" class="json-warnings">
              <div class="json-warnings__head">
                <strong>发现 {{ result.warnings.length }} 个重复键{{ result.warningsTruncated ? '+' : '' }}</strong>
                <span>后面的值会覆盖前面的值，点击条目定位</span>
                <button class="diff-iconbtn" type="button" aria-label="收起重复键列表" @click="warningsOpen = false">
                  <UiIcon name="close" :size="13" />
                </button>
              </div>
              <ul class="json-warnings__list">
                <li v-for="(w, wi) in result.warnings" :key="wi">
                  <button class="json-warnrow" type="button" @click="jumpToWarning(w)">
                    <code>{{ w.path }}</code>
                    <span>第 {{ w.inputLine }} 行 · 首次出现于第 {{ w.firstLine }} 行</span>
                  </button>
                </li>
              </ul>
              <p v-if="result.warningsTruncated" class="json-warnings__more">
                仅列出前 {{ result.warnings.length }} 条重复键
              </p>
            </div>
            <div class="json-out">
              <div class="json-gutter json-gutter--out" aria-hidden="true">
                <span
                  v-for="g in visibleGutter"
                  :key="g.n"
                  :class="{ 'is-dup': g.dup }"
                  :style="{ transform: `translateY(${PAD_Y + g.row * LINE_H - outScrollTop}px)` }"
                >
                  {{ g.n }}
                </span>
              </div>
              <div ref="outBody" class="json-code" @scroll.passive="onOutputScroll">
                <div class="json-code__canvas" :style="{ height: `${canvasHeight}px` }">
                  <div
                    v-for="r in visibleRows"
                    :key="r.row"
                    class="json-row"
                    :class="{ 'is-cont': r.cont, 'is-dup': r.dup, 'is-flash': r.flash }"
                    :style="{ transform: `translateY(${PAD_Y + r.row * LINE_H}px)` }"
                  >
                    <span class="json-row__text"><template v-for="(p, pi) in r.pieces" :key="pi"><mark v-if="p.mark" class="json-mark" :class="{ 'is-current': p.cur }">{{ p.v }}</mark><span v-else :class="`json-tok--${p.t}`">{{ p.v }}</span></template></span>
                  </div>
                </div>
              </div>
            </div>
          </template>

          <div v-else class="json-state json-state--empty">
            <span class="json-empty__mark" aria-hidden="true">{ }</span>
            <strong>右侧会实时显示格式化、高亮后的 JSON</strong>
            <p>大数字原样保留、重复键提醒、错误精确到行列、注释与尾逗号宽松模式、超大文件流畅滚动。</p>
            <button v-if="!input" class="diff-btn" type="button" @click="loadSample">
              <UiIcon name="sample" :size="14" />填入一段示例试试
            </button>
          </div>
        </section>

        <div v-if="dragOver" class="diff-dropmask">
          <strong>松开以读取 JSON 文件</strong>
          <span>自动识别 UTF-8 / GBK / UTF-16 编码，最大 20 MB</span>
        </div>
      </div>
    </div>

    <Transition name="diff-toast">
      <div v-if="toast.show" class="diff-toast" :class="{ 'diff-toast--error': toast.kind === 'error' }" role="status">
        <span class="diff-toast__dot" aria-hidden="true" />
        <span class="diff-toast__text">{{ toast.text }}</span>
      </div>
    </Transition>
  </section>
</template>
