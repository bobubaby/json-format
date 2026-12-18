/**
 * JSON 格式化核心：手写解析器 + 原样数字保留 + 宽松模式 + 重复键提醒 + 精确报错。
 * 纯函数、无 DOM 依赖，可在 Node 中直接测试。
 *
 * formatJson(source, options) 返回：
 *  - 失败：{ ok: false, error: { message, hint, index, line, column, snippet, caret } }
 *  - 成功：{ ok: true, text, lines, stats, warnings, warningsTruncated, options }
 */

const MAX_DEPTH = 512
const MAX_WARNINGS = 200
const NUMBER_RE = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y
const WORD_RE = /[A-Za-z_$][\w$]*/y
const IDENT_RE = /^[A-Za-z_$][\w$]*$/
const HEX_RE = /^[0-9a-fA-F]{4}$/

function buildLineStarts(src) {
  const starts = [0]
  let idx = src.indexOf('\n')
  while (idx !== -1) {
    starts.push(idx + 1)
    idx = src.indexOf('\n', idx + 1)
  }
  return starts
}

function locAt(starts, index) {
  let lo = 0
  let hi = starts.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (starts[mid] <= index) lo = mid
    else hi = mid - 1
  }
  return { line: lo + 1, column: index - starts[lo] + 1 }
}

function lineTextAt(src, starts, line) {
  const start = starts[line - 1]
  const newline = src.indexOf('\n', start)
  let end = newline === -1 ? src.length : newline
  if (end > start && src.charCodeAt(end - 1) === 13) end -= 1
  return src.slice(start, end)
}

function expandTabsUpTo(text, count) {
  let out = ''
  for (let i = 0; i < count && i < text.length; i += 1) {
    out += text.charCodeAt(i) === 9 ? '  ' : text[i]
  }
  return out
}

function buildError(src, starts, message, index, hint = '') {
  const pos = locAt(starts, Math.max(0, Math.min(index, src.length)))
  const rawLine = lineTextAt(src, starts, pos.line)
  const expanded = rawLine.replace(/\t/g, '  ')
  const caretPos = expandTabsUpTo(rawLine, pos.column - 1).length
  let snippet = expanded
  let caret = caretPos
  if (expanded.length > 120) {
    const from = Math.max(0, caretPos - 52)
    const to = Math.min(expanded.length, from + 104)
    snippet = (from > 0 ? '…' : '') + expanded.slice(from, to) + (to < expanded.length ? '…' : '')
    caret = caretPos - from + (from > 0 ? 1 : 0)
  }
  return {
    message,
    hint,
    index: Math.max(0, Math.min(index, src.length)),
    line: pos.line,
    column: pos.column,
    snippet,
    caret
  }
}

function decodeStringContent(inner, single = false) {
  if (inner.indexOf('\\') === -1) return inner
  let out = ''
  let start = 0
  let i = 0
  const n = inner.length
  while (i < n) {
    const bs = inner.indexOf('\\', i)
    if (bs === -1) break
    out += inner.slice(start, bs)
    const next = inner[bs + 1]
    if (next === 'u') {
      out += String.fromCharCode(parseInt(inner.slice(bs + 2, bs + 6), 16))
      i = bs + 6
      start = i
      continue
    }
    switch (next) {
      case '"':
        out += '"'
        break
      case '\\':
        out += '\\'
        break
      case '/':
        out += '/'
        break
      case 'b':
        out += '\b'
        break
      case 'f':
        out += '\f'
        break
      case 'n':
        out += '\n'
        break
      case 'r':
        out += '\r'
        break
      case 't':
        out += '\t'
        break
      case "'":
        out += single ? "'" : "\\'"
        break
      default:
        out += next === undefined ? '' : next
    }
    i = bs + 2
    start = i
  }
  out += inner.slice(start)
  return out
}

function keySegment(key) {
  return IDENT_RE.test(key) ? `.${key}` : `[${JSON.stringify(key)}]`
}

function parseSource(src, lenient) {
  const lineStarts = buildLineStarts(src)
  const n = src.length
  let i = 0
  const warnings = []
  let warningsTruncated = false
  const pathStack = []

  function fail(message, index = i, hint = '') {
    const error = new Error(message)
    error.jsonError = buildError(src, lineStarts, message, index, hint)
    throw error
  }

  function currentPath() {
    return `$${pathStack.join('')}`
  }

  function skipWs() {
    while (i < n) {
      const code = src.charCodeAt(i)
      if (code === 32 || code === 9 || code === 10 || code === 13) {
        i += 1
        continue
      }
      if (code === 47) {
        if (lenient) {
          const next = src.charCodeAt(i + 1)
          if (next === 47) {
            i += 2
            while (i < n) {
              const d = src.charCodeAt(i)
              if (d === 10 || d === 13) break
              i += 1
            }
            continue
          }
          if (next === 42) {
            const end = src.indexOf('*/', i + 2)
            if (end === -1) fail('块注释没有闭合：缺少 */', i, '/* 开始注释后需要用 */ 结束')
            i = end + 2
            continue
          }
        }
        fail(
          'JSON 标准不支持注释',
          i,
          lenient ? '' : '开启「宽松模式」后可以自动忽略 // 行注释和 /* */ 块注释'
        )
      }
      break
    }
  }

  function isDelimiterAfterValue(index) {
    if (index >= n) return true
    const c = src.charCodeAt(index)
    if (c === 32 || c === 9 || c === 10 || c === 13 || c === 44 || c === 93 || c === 125) return true
    if (lenient && c === 47) return true
    return false
  }

  function parseString(quote) {
    const start = i
    i += 1
    while (i < n) {
      const code = src.charCodeAt(i)
      if ((quote === '"' && code === 34) || (quote === "'" && code === 39)) {
        const raw = src.slice(start, i + 1)
        i += 1
        if (quote === '"') return { type: 'string', raw }
        return { type: 'string', raw: null, value: decodeStringContent(raw.slice(1, -1), true) }
      }
      if (code === 92) {
        const escIndex = i
        const next = src[i + 1]
        if (next === undefined) {
          fail('字符串没有结束：缺少闭合引号 ' + quote, start)
        }
        if (next === 'u') {
          if (!HEX_RE.test(src.slice(i + 2, i + 6))) {
            fail(
              '无效的 Unicode 转义：\\u 后面必须紧跟 4 位十六进制数字（0-9、a-f）',
              escIndex
            )
          }
          i += 6
          continue
        }
        if ('"\\/bfnrt'.includes(next) || (quote === "'" && next === "'")) {
          i += 2
          continue
        }
        fail(`无效的转义序列 \\${next}`, escIndex, 'JSON 字符串里可用的转义：\\" \\\\ \\/ \\b \\f \\n \\r \\t \\uXXXX')
      }
      if (code === 10 || code === 13) {
        fail(
          '字符串没有结束：这一行结尾前缺少闭合引号',
          i,
          '字符串里不能直接换行，请写成 \\n'
        )
      }
      if (code < 0x20) {
        const label = code === 9 ? '制表符' : `控制字符 U+${code.toString(16).toUpperCase().padStart(4, '0')}`
        fail(`字符串里不能直接包含${label}，请写成转义形式（如 \\t）`, i)
      }
      i += 1
    }
    fail('字符串没有结束：缺少闭合引号 ' + quote, start)
  }

  function parseNumber() {
    const start = i
    NUMBER_RE.lastIndex = i
    const match = NUMBER_RE.exec(src)
    if (!match) {
      fail('数字格式不正确', start, 'JSON 数字示例：0、-12、3.14、6.02e23')
    }
    const raw = match[0]
    const end = i + raw.length
    if (!isDelimiterAfterValue(end)) {
      const next = src[end]
      let hint = 'JSON 数字不允许前导 0、前导 +、末尾小数点或多余字符'
      if (/^-?0\d/.test(src.slice(start, start + raw.length + 1))) {
        hint = '数字不能以 0 开头（小于 1 的小数请写成 0.x）'
      } else if (next === '.') {
        hint = '小数点只能出现一次'
      } else if (next === 'e' || next === 'E') {
        hint = '科学计数法的 e 后面需要跟整数指数，例如 1e10、2.5e-3'
      } else if (/[xXoObBn]/.test(next)) {
        hint = 'JSON 只支持十进制数字，不支持十六进制、八进制或 BigInt 的 n 后缀'
      }
      fail(
        `数字格式不正确：${JSON.stringify(src.slice(start, Math.min(end + 1, start + 24)))}`,
        start,
        hint
      )
    }
    i = end
    return { type: 'number', raw }
  }

  function parseLiteral() {
    const start = i
    WORD_RE.lastIndex = i
    const match = WORD_RE.exec(src)
    const word = match ? match[0] : ''
    if (word === 'true' || word === 'false' || word === 'null') {
      const end = i + word.length
      if (!isDelimiterAfterValue(end)) {
        const tail = /^[A-Za-z0-9_$]+/.exec(src.slice(start, start + 32))?.[0] || word + src[end]
        fail(`无法识别的值 "${tail}"`, start, 'JSON 只支持双引号字符串、数字、true、false、null')
      }
      i = end
      return { type: 'literal', raw: word }
    }
    const head = word || src[start]
    if (word === 'True' || word === 'False') {
      fail(`JSON 区分大小写：布尔值应写成小写的 ${word.toLowerCase()}`, start)
    }
    if (word === 'None' || word === 'Null' || word === 'NULL' || word === 'nil') {
      fail(`JSON 的空值应写成小写的 null，而不是 ${word}`, start)
    }
    if (word === 'undefined') {
      fail('JSON 不支持 undefined，空值请使用 null', start)
    }
    if (word === 'NaN' || word === 'Infinity') {
      fail(`JSON 不支持 ${word}，请改用字符串或 null`, start)
    }
    fail(
      `无法识别的值 "${head}"`,
      start,
      'JSON 只支持双引号字符串、数字、true、false、null'
    )
  }

  function failUnclosed(openIndex, openChar, closeChar, what) {
    const loc = locAt(lineStarts, openIndex)
    fail(`JSON 意外结束：第 ${loc.line} 行的 ${openChar} 没有闭合，缺少对应的 ${closeChar}`, openIndex)
  }

  function parseObject(depth) {
    const openIndex = i
    i += 1
    const entries = []
    const seen = new Map()
    skipWs()
    if (i < n && src[i] === '}') {
      i += 1
      return { type: 'object', entries }
    }
    while (true) {
      skipWs()
      if (i >= n) failUnclosed(openIndex, '{', '}', 'object')
      const keyIndex = i
      const ch = src[i]
      let key
      let keyRaw = null
      if (ch === '"' || (ch === "'" && lenient)) {
        const keyNode = parseString(ch)
        if (keyNode.raw) {
          keyRaw = keyNode.raw
          key = decodeStringContent(keyNode.raw.slice(1, -1))
        } else {
          key = keyNode.value
        }
      } else if (lenient && /[A-Za-z_$]/.test(ch)) {
        WORD_RE.lastIndex = i
        const word = WORD_RE.exec(src)[0]
        key = word
        i += word.length
      } else if (ch === '}' || ch === ']') {
        fail(`意外的 ${ch}：这里需要对象的键名`, i, '可能是多写了一个逗号或括号不匹配')
      } else if (ch === ',') {
        fail('意外的逗号 ,：这里需要对象的键名', i, '可能有连续逗号或开头多了逗号')
      } else {
        fail(
          '对象的键必须用双引号 " 包裹起来',
          i,
          lenient
            ? '宽松模式下可以省略键名引号，但不能包含空格、横线等特殊字符'
            : '例如 {"name": "值"}；开启「宽松模式」可兼容单引号与不带引号的键名'
        )
      }
      skipWs()
      if (i >= n) failUnclosed(openIndex, '{', '}', 'object')
      if (src[i] !== ':') {
        if (src[i] === '：') {
          fail('冒号写成了中文全角「：」，请改成英文半角冒号 :', i)
        }
        fail(`键 ${JSON.stringify(key)} 后面缺少冒号 :`, i, '键名与值之间需要用英文冒号分隔，如 "name": "value"')
      }
      i += 1
      const seg = keySegment(key)
      pathStack.push(seg)
      const value = parseValue(depth + 1)
      pathStack.pop()

      const firstPos = seen.get(key)
      let dupIndex = null
      if (firstPos !== undefined) {
        if (warnings.length < MAX_WARNINGS) {
          const keyLoc = locAt(lineStarts, keyIndex)
          const firstLoc = locAt(lineStarts, firstPos)
          const shortKey = key.length > 40 ? `${key.slice(0, 40)}…` : key
          dupIndex = warnings.length
          warnings.push({
            type: 'duplicate',
            key,
            path: currentPath() + seg,
            inputLine: keyLoc.line,
            inputColumn: keyLoc.column,
            firstLine: firstLoc.line,
            outLine: -1,
            message: `重复的键 "${shortKey}"：首次出现在第 ${firstLoc.line} 行，后面的值会覆盖前面的值`
          })
        } else {
          warningsTruncated = true
        }
      } else {
        seen.set(key, keyIndex)
      }
      entries.push({ key, keyRaw, value, dupIndex })

      skipWs()
      if (i >= n) failUnclosed(openIndex, '{', '}', 'object')
      const after = src[i]
      if (after === '}') {
        i += 1
        return { type: 'object', entries }
      }
      if (after === ',') {
        const commaIndex = i
        i += 1
        skipWs()
        if (i < n && src[i] === '}') {
          if (lenient) {
            i += 1
            return { type: 'object', entries }
          }
          fail('对象最后一项后面多了一个逗号 ,', commaIndex, '标准 JSON 不允许尾逗号；开启「宽松模式」后会自动忽略')
        }
        continue
      }
      if (after === '"' || (lenient && (after === "'" || /[A-Za-z_$]/.test(after)))) {
        fail('缺少逗号：两个键之间需要用英文逗号 , 分隔', i)
      }
      fail(`意外的字符 ${JSON.stringify(after)}：这里应该是逗号 , 或右花括号 }`, i)
    }
  }

  function parseArray(depth) {
    const openIndex = i
    i += 1
    const items = []
    skipWs()
    if (i < n && src[i] === ']') {
      i += 1
      return { type: 'array', items }
    }
    let index = 0
    while (true) {
      skipWs()
      if (i >= n) failUnclosed(openIndex, '[', ']', 'array')
      pathStack.push(`[${index}]`)
      const item = parseValue(depth + 1)
      pathStack.pop()
      items.push(item)
      index += 1
      skipWs()
      if (i >= n) failUnclosed(openIndex, '[', ']', 'array')
      const after = src[i]
      if (after === ']') {
        i += 1
        return { type: 'array', items }
      }
      if (after === ',') {
        const commaIndex = i
        i += 1
        skipWs()
        if (i < n && src[i] === ']') {
          if (lenient) {
            i += 1
            return { type: 'array', items }
          }
          fail('数组最后一项后面多了一个逗号 ,', commaIndex, '标准 JSON 不允许尾逗号；开启「宽松模式」后会自动忽略')
        }
        continue
      }
      if (
        after === '"' ||
        after === '[' ||
        after === '{' ||
        after === '-' ||
        (after >= '0' && after <= '9') ||
        (lenient && after === "'")
      ) {
        fail('缺少逗号：数组元素之间需要用英文逗号 , 分隔', i)
      }
      fail(`意外的字符 ${JSON.stringify(after)}：这里应该是逗号 , 或右方括号 ]`, i)
    }
  }

  function parseValue(depth) {
    if (depth > MAX_DEPTH) {
      fail(`嵌套层级过深（超过 ${MAX_DEPTH} 层），无法继续解析`, i, '请检查是否有多余的括号嵌套')
    }
    skipWs()
    if (i >= n) fail('JSON 内容不完整：这里还需要一个值', i)
    const ch = src[i]
    if (ch === '{') return parseObject(depth)
    if (ch === '[') return parseArray(depth)
    if (ch === '"') return parseString('"')
    if (ch === "'") {
      if (!lenient) {
        fail('JSON 的字符串必须使用双引号 "，不能使用单引号 \'', i, '开启「宽松模式」后可以兼容单引号和注释')
      }
      return parseString("'")
    }
    if (ch === '-' || (ch >= '0' && ch <= '9')) return parseNumber()
    if (ch >= 'a' && ch <= 'z' || ch >= 'A' && ch <= 'Z' || ch === '_' || ch === '$') {
      return parseLiteral()
    }
    if (ch === '+' || ch === '.') {
      fail('数字格式不正确：JSON 数字不能以 + 或小数点开头', i, '请写成 1.5 或 -1.5 这样的形式')
    }
    if (ch === ',' || ch === '}' || ch === ']') {
      const label = ch === ',' ? '逗号 ,' : ch === '}' ? '右花括号 }' : '右方括号 ]'
      fail(`意外的 ${label}：这里还需要一个值`, i, ch === ',' ? '可能有连续逗号或开头多了逗号' : '可能是多写了一个逗号或括号不匹配')
    }
    fail(`意外的字符 ${JSON.stringify(ch)}，这里需要是一个 JSON 值`, i)
  }

  function parseRoot() {
    skipWs()
    if (i >= n) fail('没有找到可解析的 JSON 内容', i)
    const root = parseValue(0)
    skipWs()
    if (i < n) {
      const ch = src[i]
      if (ch === '{' || ch === '[' || ch === '"') {
        fail('JSON 结束后还有多余内容：一份 JSON 只能有一个顶层值', i, '如果是多个对象，请用数组 [ ... ] 包起来')
      }
      fail('JSON 结束后还有多余内容', i, '一份 JSON 只能有一个顶层值，请检查是否多写了内容')
    }
    return { root, warnings, warningsTruncated }
  }

  return parseRoot()
}

function stringLiteral(node, decodeUnicode) {
  if (!decodeUnicode && node.raw) return node.raw
  if (node.value === undefined) node.value = decodeStringContent(node.raw.slice(1, -1))
  return JSON.stringify(node.value)
}

function keyLiteral(entry, decodeUnicode) {
  if (!decodeUnicode && entry.keyRaw) return entry.keyRaw
  return JSON.stringify(entry.key)
}

function makeIndent(indent) {
  const unit = indent === 'tab' ? '\t' : indent === 4 ? '    ' : '  '
  const cache = ['']
  return (depth) => {
    while (cache.length <= depth) cache.push(cache[cache.length - 1] + unit)
    return cache[depth]
  }
}

function compareKeys(a, b) {
  if (a.key < b.key) return -1
  if (a.key > b.key) return 1
  return 0
}

function countStats(root) {
  const stats = { keys: 0, objects: 0, arrays: 0, values: 0, leaves: 0, maxDepth: 0 }
  function walk(node, depth) {
    stats.values += 1
    if (depth > stats.maxDepth) stats.maxDepth = depth
    if (node.type === 'array') {
      stats.arrays += 1
      if (!node.items.length) stats.leaves += 1
      for (const item of node.items) walk(item, depth + 1)
      return
    }
    if (node.type === 'object') {
      stats.objects += 1
      stats.keys += node.entries.length
      if (!node.entries.length) stats.leaves += 1
      for (const entry of node.entries) walk(entry.value, depth + 1)
      return
    }
    stats.leaves += 1
  }
  walk(root, 1)
  return stats
}

function serializePretty(root, options, warnings) {
  const { sortKeys, decodeUnicode } = options
  const ind = makeIndent(options.indent)
  const lines = []

  function emit(node, depth, firstLinePrefix) {
    if (node.type === 'string') {
      lines.push(firstLinePrefix + stringLiteral(node, decodeUnicode))
      return
    }
    if (node.type === 'number' || node.type === 'literal') {
      lines.push(firstLinePrefix + node.raw)
      return
    }
    if (node.type === 'array') {
      if (!node.items.length) {
        lines.push(firstLinePrefix + '[]')
        return
      }
      lines.push(firstLinePrefix + '[')
      const len = node.items.length
      for (let idx = 0; idx < len; idx += 1) {
        emit(node.items[idx], depth + 1, ind(depth + 1))
        if (idx < len - 1) lines[lines.length - 1] += ','
      }
      lines.push(ind(depth) + ']')
      return
    }

    const entries = node.entries
    if (!entries.length) {
      lines.push(firstLinePrefix + '{}')
      return
    }
    if (!sortKeys) {
      lines.push(firstLinePrefix + '{')
      for (let idx = 0; idx < entries.length; idx += 1) {
        const entry = entries[idx]
        const lineIndex = lines.length
        emit(entry.value, depth + 1, ind(depth + 1) + keyLiteral(entry, decodeUnicode) + ': ')
        if (entry.dupIndex != null && warnings[entry.dupIndex]) warnings[entry.dupIndex].outLine = lineIndex
        if (idx < entries.length - 1) lines[lines.length - 1] += ','
      }
      lines.push(ind(depth) + '}')
      return
    }

    // 排序时先把成员行暂存，再按 key 重新排列并修正内部重复键警告的行号
    const blockStart = lines.length
    const ranges = []
    for (const entry of entries) {
      const start = lines.length
      emit(entry.value, depth + 1, ind(depth + 1) + keyLiteral(entry, decodeUnicode) + ': ')
      ranges.push({ entry, start, end: lines.length, newStart: 0 })
    }
    const block = lines.splice(blockStart)
    const sorted = ranges.slice().sort((a, b) => compareKeys(a.entry, b.entry))
    lines.push(firstLinePrefix + '{')
    for (let idx = 0; idx < sorted.length; idx += 1) {
      const range = sorted[idx]
      range.newStart = lines.length
      for (let k = range.start; k < range.end; k += 1) lines.push(block[k - blockStart])
      if (idx < sorted.length - 1) lines[lines.length - 1] += ','
    }
    if (warnings.length) {
      for (const warning of warnings) {
        if (warning.outLine < 0) continue
        for (const range of sorted) {
          if (warning.outLine >= range.start && warning.outLine < range.end) {
            warning.outLine += range.newStart - range.start
            break
          }
        }
      }
    }
    for (const range of sorted) {
      const dupIndex = range.entry.dupIndex
      if (dupIndex != null && warnings[dupIndex]) warnings[dupIndex].outLine = range.newStart
    }
    lines.push(ind(depth) + '}')
  }

  emit(root, 0, '')
  return lines
}

function serializeCompact(root, options, warnings) {
  const { sortKeys, decodeUnicode } = options
  function build(node) {
    if (node.type === 'string') return stringLiteral(node, decodeUnicode)
    if (node.type === 'number' || node.type === 'literal') return node.raw
    if (node.type === 'array') {
      if (!node.items.length) return '[]'
      const parts = new Array(node.items.length)
      for (let idx = 0; idx < node.items.length; idx += 1) parts[idx] = build(node.items[idx])
      return `[${parts.join(',')}]`
    }
    const entries = node.entries
    if (!entries.length) return '{}'
    const list = sortKeys ? entries.slice().sort(compareKeys) : entries
    const parts = new Array(list.length)
    for (let idx = 0; idx < list.length; idx += 1) {
      const entry = list[idx]
      parts[idx] = `${keyLiteral(entry, decodeUnicode)}:${build(entry.value)}`
    }
    return `{${parts.join(',')}}`
  }
  const text = build(root)
  for (const warning of warnings) warning.outLine = 0
  return [text]
}

export function formatJson(source, options = {}) {
  const raw = String(source ?? '')
  const src = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw
  const opts = {
    indent: options.indent === 4 || options.indent === 'tab' ? options.indent : 2,
    compact: Boolean(options.compact),
    sortKeys: Boolean(options.sortKeys),
    decodeUnicode: Boolean(options.decodeUnicode),
    lenient: Boolean(options.lenient)
  }
  let parsed
  try {
    parsed = parseSource(src, opts.lenient)
  } catch (error) {
    if (error?.jsonError) return { ok: false, error: error.jsonError }
    return {
      ok: false,
      error: {
        message: error?.message || '解析失败',
        hint: '',
        index: 0,
        line: 1,
        column: 1,
        snippet: '',
        caret: 0
      }
    }
  }
  const { root, warnings, warningsTruncated } = parsed
  const stats = countStats(root)
  const lines = opts.compact ? serializeCompact(root, opts, warnings) : serializePretty(root, opts, warnings)
  return {
    ok: true,
    text: lines.join('\n'),
    lines,
    compact: opts.compact,
    stats,
    warnings,
    warningsTruncated,
    options: opts
  }
}

/**
 * 对「格式化后的单行 JSON」做词法着色。逐行扫描，行内状态简单：
 * 字符串向前看是否紧跟冒号来区分键名与字符串值。
 * 返回 [{ t, v }]，t ∈ key | str | num | lit | brace | punct | ws | plain
 */
export function tokenizeJsonLine(line) {
  const tokens = []
  const n = line.length
  let i = 0
  const push = (t, v) => {
    if (v) tokens.push({ t, v })
  }
  while (i < n) {
    const ch = line[i]
    if (ch === ' ' || ch === '\t' || ch === '\r') {
      let j = i + 1
      while (j < n && (line[j] === ' ' || line[j] === '\t' || line[j] === '\r')) j += 1
      push('ws', line.slice(i, j))
      i = j
      continue
    }
    if (ch === '"') {
      let j = i + 1
      let closed = false
      while (j < n) {
        const c = line[j]
        if (c === '\\') {
          j += 2
          continue
        }
        if (c === '"') {
          j += 1
          closed = true
          break
        }
        j += 1
      }
      if (!closed) j = n
      let k = j
      while (k < n && (line[k] === ' ' || line[k] === '\t')) k += 1
      push(line[k] === ':' ? 'key' : 'str', line.slice(i, j))
      i = j
      continue
    }
    if (ch === '-' || (ch >= '0' && ch <= '9')) {
      let j = i + 1
      while (j < n && /[0-9eE+\-.]/.test(line[j])) j += 1
      push('num', line.slice(i, j))
      i = j
      continue
    }
    if (ch >= 'a' && ch <= 'z') {
      let j = i + 1
      while (j < n && line[j] >= 'a' && line[j] <= 'z') j += 1
      push('lit', line.slice(i, j))
      i = j
      continue
    }
    if (ch === '{' || ch === '}' || ch === '[' || ch === ']') {
      push('brace', ch)
      i += 1
      continue
    }
    if (ch === ',' || ch === ':') {
      push('punct', ch)
      i += 1
      continue
    }
    let j = i + 1
    while (j < n && !/["\-0-9a-z{}\[\],: \t\r]/.test(line[j])) j += 1
    push('plain', line.slice(i, j))
    i = j
  }
  return tokens
}
