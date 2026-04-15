#!/usr/bin/env node
'use strict'

// glm-tps.js — Claude Code Statusline Plugin
// Real-time Token output speed display
// Zero dependencies, pure Node.js

const fs = require('fs')
const path = require('path')
const os = require('os')
const https = require('https')
const http = require('http')

// ===== ANSI 256-color helpers =====
const ESC = '\x1B['
const RESET = ESC + '0m'
const BOLD = ESC + '1m'
const DIM = ESC + '2m'

function fg256(n) { return ESC + '38;5;' + n + 'm' }
function bg256(n) { return ESC + '48;5;' + n + 'm' }
function rgbFg(r, g, b) { return ESC + '38;2;' + r + ';' + g + ';' + b + 'm' }
function rgbBg(r, g, b) { return ESC + '48;2;' + r + ';' + g + ';' + b + 'm' }

// Catppuccin Mocha palette (ANSI 256 approximations)
const C = {
  text:       fg256(254),   // #cdd6f4
  subtext:    fg256(246),   // #a6adc8
  overlay:    fg256(240),   // #6c7086
  blue:       fg256(110),   // #89b4fa
  green:      fg256(114),   // #a6e3a1
  yellow:     fg256(179),   // #f9e2af
  red:        fg256(210),   // #f38ba8
  mauve:      fg256(183),   // #cba6f7
  peach:      fg256(215),   // #fab387
  teal:       fg256(108),   // #94e2d5
  surface0:   bg256(236),   // #313244
  surface1:   bg256(238),   // #45475a
  base:       bg256(234),   // #1e1e2e
  mantle:     bg256(233),   // #181825
}

// ===== Quota cache (file-based, 3 min TTL) =====
const CACHE_FILE = path.join(os.tmpdir(), 'glm-tps-quota-cache.json')
const CACHE_TTL = 3 * 60 * 1000

function readCache() {
  try {
    const raw = fs.readFileSync(CACHE_FILE, 'utf-8')
    const data = JSON.parse(raw)
    if (Date.now() - data.ts < CACHE_TTL) return data.payload
  } catch { /* ignore */ }
  return null
}

function writeCache(payload) {
  try {
    fs.writeFileSync(CACHE_FILE, JSON.stringify({ ts: Date.now(), payload }), 'utf-8')
  } catch { /* ignore */ }
}

// ===== 通用 JSON 文件缓存 =====
function readJsonCache(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf-8')
    return JSON.parse(raw)
  } catch { return null }
}

function writeJsonCache(filePath, data) {
  try {
    fs.writeFileSync(filePath, JSON.stringify(data), 'utf-8')
  } catch { /* ignore */ }
}

const SPEED_MAX_GAP = 30000 // 超过30秒间隔不做平滑，直接取瞬时值

// ===== HTTP request helper =====
function httpGet(url, timeout = 8000) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith('https') ? https : http
    const req = mod.get(url, { timeout }, (res) => {
      let body = ''
      res.on('data', (c) => body += c)
      res.on('end', () => {
        try { resolve(JSON.parse(body)) }
        catch { reject(new Error('Invalid JSON')) }
      })
    })
    req.on('error', reject)
    req.on('timeout', () => { req.destroy(); reject(new Error('timeout')) })
  })
}

// ===== Fetch ZhiPu GLM quota =====
async function fetchGLMQuota() {
  const apiKey = process.env.ZHIPU_API_KEY || process.env.GLM_API_KEY
  if (!apiKey) return null

  const cached = readCache()
  if (cached) return cached

  try {
    // ZhiPu GLM usage API (5-hour rolling window)
    const now = new Date()
    const fiveHoursAgo = new Date(now.getTime() - 5 * 3600 * 1000)
    const url = `https://open.bigmodel.cn/api/paas/v4/usage?start_time=${fiveHoursAgo.toISOString().slice(0, 16)}&end_time=${now.toISOString().slice(0, 16)}`
    const data = await httpGet(url)
    writeCache(data)
    return data
  } catch {
    return null
  }
}

// ===== Progress bar helper =====
function progressBar(ratio, width = 10) {
  const filled = Math.round(ratio * width)
  const empty = width - filled
  const bar = C.green + '█'.repeat(filled) + C.overlay + '░'.repeat(empty) + RESET
  return bar
}

// ===== Parse model display name with version =====
function modelDisplayName(model) {
  if (!model) return 'Unknown'

  // Strip common prefixes
  const clean = model.replace(/^(models\/|anthropic\/)/, '')
  const lower = clean.toLowerCase()

  // Extract version suffix like "-4-6", "-5-1", ".1", etc.
  const verMatch = lower.match(/[-.](\d+)[-._](\d+)/)

  // GLM models
  if (lower.includes('glm-5')) {
    const sub = lower.match(/glm-5[.-]?(\d+)?/)
    return sub && sub[1] ? 'GLM-5.' + sub[1] : 'GLM-5'
  }
  if (lower.includes('glm-4')) {
    const sub = lower.match(/glm-4[.-]?(\w+)?/)
    return sub && sub[1] ? 'GLM-4-' + sub[1].toUpperCase() : 'GLM-4'
  }

  // Claude models: claude-opus-4-6 → Opus 4.6, claude-sonnet-4-6 → Sonnet 4.6
  if (lower.includes('opus')) {
    if (verMatch) return 'Opus ' + verMatch[1] + '.' + verMatch[2]
    return 'Opus'
  }
  if (lower.includes('sonnet')) {
    if (verMatch) return 'Sonnet ' + verMatch[1] + '.' + verMatch[2]
    return 'Sonnet'
  }
  if (lower.includes('haiku')) {
    if (verMatch) return 'Haiku ' + verMatch[1] + '.' + verMatch[2]
    return 'Haiku'
  }

  // GPT models
  if (lower.includes('gpt-4o')) return 'GPT-4o'
  if (lower.includes('gpt-4')) {
    const sub = lower.match(/gpt-4[.-]?(\d+)?/)
    return sub && sub[1] ? 'GPT-4.' + sub[1] : 'GPT-4'
  }
  if (lower.includes('gpt-3')) return 'GPT-3.5'

  // Fallback: show cleaned name (max 16 chars)
  return clean.slice(0, 16)
}

// ===== Get project info =====
function getProjectInfo() {
  const cwd = process.cwd()
  const dir = path.basename(cwd)

  // Try to get git branch
  let branch = ''
  try {
    const head = fs.readFileSync(path.join(cwd, '.git', 'HEAD'), 'utf-8').trim()
    if (head.startsWith('ref: refs/heads/')) {
      branch = head.slice(16)
    } else {
      branch = head.slice(0, 7)
    }
  } catch { /* not a git repo */ }

  return { dir, branch }
}

// ===== Main =====
async function main() {
  // Read statusline JSON from stdin
  let input = ''
  process.stdin.setEncoding('utf-8')
  process.stdin.on('data', (chunk) => input += chunk)

  // Wait for stdin to close with a reasonable timeout
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(), 5000) // 5 second timeout
    process.stdin.on('end', () => {
      clearTimeout(timer)
      resolve()
    })
    process.stdin.on('error', reject)
  })

  let data
  try {
    data = input ? JSON.parse(input) : {}
  } catch {
    data = {}
  }

  // Extract fields from Claude Code statusline data
  const model = data.model?.id || data.model_name || data.model || ''
  const contextTokens = data.context_window?.context_window_size || data.context_window_tokens || data.max_tokens || 0
  const usedTokens = data.context_window?.total_input_tokens || data.context_tokens_used || data.tokens_used || 0
  const currentUsage = data.context_window?.current_usage
  const inputTokens = currentUsage?.input_tokens || data.input_tokens || 0
  const outputTokens = currentUsage?.output_tokens || data.output_tokens || 0
  // 总量 token 用于实时速度计算
  const totalInputTokens = data.context_window?.total_input_tokens || 0
  const totalOutputTokens = data.context_window?.total_output_tokens || data.total_output_tokens || outputTokens
  const cost = data.cost?.total_cost_usd || data.total_cost || data.cost || 0
  const plan = data.plan || ''
  const outputStyle = data.output_style?.name || ''

  // Session ID 用于构建独立的缓存文件，避免多窗口冲突
  const sessionId = data.session_id || ''
  const sessionTag = sessionId ? sessionId.slice(0, 8) : 'default'
  const speedCachePath = path.join(os.tmpdir(), `glm-tps-speed-${sessionTag}.json`)
  const promptCachePath = path.join(os.tmpdir(), `glm-tps-prompt-${sessionTag}.json`)

  // 实时速度：基于相邻两次调用的 token 增量 / 时间差
  let inputTps = 0
  let outputTps = 0
  const now = Date.now()
  const prev = readJsonCache(speedCachePath)
  if (prev && prev.totalInput <= totalInputTokens && prev.totalOutput <= totalOutputTokens) {
    const deltaMs = now - prev.ts
    if (deltaMs > 100) {
      // 至少100ms间隔，避免除零或抖动
      const deltaSec = deltaMs / 1000
      const deltaIn = totalInputTokens - prev.totalInput
      const deltaOut = totalOutputTokens - prev.totalOutput
      const instantIn = deltaIn > 0 ? deltaIn / deltaSec : 0
      const instantOut = deltaOut > 0 ? deltaOut / deltaSec : 0
      // EMA 平滑：间隔超30秒直接取瞬时值，不做平滑
      const alpha = deltaMs < SPEED_MAX_GAP ? 0.5 : 1
      inputTps = alpha * instantIn + (1 - alpha) * (prev.inputTps || 0)
      outputTps = alpha * instantOut + (1 - alpha) * (prev.outputTps || 0)
    } else {
      // 间隔太短（<100ms），沿用上次平滑值
      inputTps = prev.inputTps || 0
      outputTps = prev.outputTps || 0
    }
  }
  writeJsonCache(speedCachePath, { ts: now, totalInput: totalInputTokens, totalOutput: totalOutputTokens, inputTps, outputTps })

  // 统计当前会话的 prompt 数量（total_input_tokens 增加 = 新 API 调用）
  let promptCount = 0
  const prevPrompt = readJsonCache(promptCachePath)
  if (prevPrompt && prevPrompt.sessionId === sessionId) {
    promptCount = prevPrompt.count
    // total_input_tokens 增加说明发起了新的 API 调用
    if (totalInputTokens > prevPrompt.totalInput) {
      promptCount++
      writeJsonCache(promptCachePath, { sessionId, count: promptCount, totalInput: totalInputTokens })
    }
  } else {
    // 新会话，从 0 开始
    if (totalInputTokens > 0) promptCount = 1
    writeJsonCache(promptCachePath, { sessionId, count: promptCount, totalInput: totalInputTokens })
  }

  // Context usage percentage (use pre-calculated if available)
  let ctxPct = 0
  if (data.context_window?.used_percentage !== undefined) {
    ctxPct = Math.round(data.context_window.used_percentage)
  } else if (contextTokens > 0 && usedTokens > 0) {
    ctxPct = Math.round((usedTokens / contextTokens) * 100)
  }

  // Context bar color based on usage
  function ctxColor(pct) {
    if (pct > 90) return C.red
    if (pct > 70) return C.yellow
    return C.green
  }

  // TPS color based on speed
  function tpsColor(speed) {
    if (speed >= 80) return C.green
    if (speed >= 40) return C.blue
    if (speed >= 15) return C.yellow
    if (speed > 0) return C.red
    return C.overlay
  }

  // Model name display
  const modelName = modelDisplayName(model)

  // Build output parts
  const parts = []

  // 1. Model badge
  parts.push(C.mantle + C.mauve + BOLD + ' ' + modelName + ' ' + RESET)

  // 1.5. Output style
  if (outputStyle) {
    const styleLabel = outputStyle.slice(0, 4).toUpperCase()
    parts.push(C.surface0 + C.teal + ' ' + styleLabel + ' ' + RESET)
  }

  // 2. Context usage
  if (ctxPct > 0) {
    const bar = progressBar(ctxPct / 100, 6)
    parts.push(ctxColor(ctxPct) + bar + C.subtext + ' ' + ctxPct + '%' + RESET)
  }

  // 3. 分别显示输出/输入速度
  // 输出速度（↓ 模型生成）
  const outStr = outputTps > 0 ? outputTps.toFixed(1) : '--'
  parts.push(C.mantle + tpsColor(outputTps) + BOLD + ' ↓' + outStr + ' ' + RESET)
  // 输入速度（↑ 上下文+思考+文件读取）
  const inSpeedStr = inputTps > 0 ? inputTps.toFixed(1) : '--'
  parts.push(C.surface1 + tpsColor(inputTps) + ' ↑' + inSpeedStr + ' t/s ' + RESET)

  // 4. Token counts (compact)
  if (inputTokens > 0 || outputTokens > 0) {
    const inStr = inputTokens > 1000 ? (inputTokens / 1000).toFixed(1) + 'k' : String(inputTokens)
    const outStr = outputTokens > 1000 ? (outputTokens / 1000).toFixed(1) + 'k' : String(outputTokens)
    parts.push(C.surface0 + C.subtext + ' ↑' + inStr + ' ↓' + outStr + ' ' + RESET)
  }

  // 5. Plan level
  if (plan) {
    const planLabel = plan === 'max' ? 'MAX' : plan.slice(0, 3).toUpperCase()
    parts.push(C.mantle + C.peach + ' ' + planLabel + ' ' + RESET)
  }

  // 6. Cost
  if (cost > 0) {
    parts.push(C.surface0 + C.green + ' $' + cost.toFixed(3) + ' ' + RESET)
  }

  // 6.5. Prompt count (当前会话的 API 调用次数)
  if (sessionId) {
    parts.push(C.surface0 + C.peach + ' P:' + promptCount + ' ' + RESET)
  }

  // 7. GLM quota (async, uses cache)
  try {
    const quota = await fetchGLMQuota()
    if (quota) {
      // Show 5h rolling window usage
      const used5h = quota.total_tokens || quota.used || 0
      const limit5h = quota.total_limit || quota.limit || 0
      if (limit5h > 0) {
        const ratio = Math.min(used5h / limit5h, 1)
        const pct = Math.round(ratio * 100)
        const quotaBar = progressBar(ratio, 5)
        const quotaColor = ratio > 0.9 ? C.red : ratio > 0.7 ? C.yellow : C.teal
        parts.push(C.surface0 + quotaColor + ' 5h:' + quotaBar + quotaColor + pct + '% ' + RESET)
      }
      // MCP monthly quota
      const mcpUsed = quota.mcp_tokens_used || quota.mcp_used || 0
      const mcpLimit = quota.mcp_tokens_limit || quota.mcp_limit || 0
      if (mcpLimit > 0) {
        const mcpRatio = Math.min(mcpUsed / mcpLimit, 1)
        const mcpPct = Math.round(mcpRatio * 100)
        const mcpColor = mcpRatio > 0.9 ? C.red : mcpRatio > 0.7 ? C.yellow : C.blue
        parts.push(C.mantle + mcpColor + ' MCP:' + mcpPct + '% ' + RESET)
      }
    }
  } catch { /* quota fetch failed, skip */ }

  // 8. Project + branch
  const proj = getProjectInfo()
  if (proj.dir) {
    let projStr = C.surface0 + C.subtext + ' ' + proj.dir
    if (proj.branch) {
      projStr += C.overlay + ' @ ' + C.blue + proj.branch
    }
    projStr += ' ' + RESET
    parts.push(projStr)
  }

  process.stdout.write(parts.join(''))
}

main().catch((err) => {
  // Silent error handling - output empty string on any error
  process.stdout.write('')
})
