const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const page = path.join(__dirname, '../pages/assistant')
const markup = fs.readFileSync(path.join(page, 'index.wxml'), 'utf8')
const css = fs.readFileSync(path.join(page, 'index.wxss'), 'utf8')
const rule = (name) => new RegExp('(?:^|\\n)\\.' + name + '\\s*\\{([^}]*)\\}').exec(css)?.[1] || ''

test('六类流程卡共用居中列，普通聊天行不使用流程卡布局', () => {
  const views = markup.match(/<view\b(?:[^>"']|"[^"]*"|'[^']*')*>/g)
  for (const marker of ['vehicle-card', 'manual-card', 'id="plan-card"', 'id="quote-result"',
    'id="confirmation-card"', 'completed-card']) {
    const card = views.find((v) => v.includes(marker))
    assert.ok(card && /class="[^"]*\bflow-card\b/.test(card), marker)
  }
  for (const row of views.filter((v) => v.includes('chat-row'))) assert.doesNotMatch(row, /flow-card/)
  assert.match(rule('user-message'), /justify-content:\s*flex-end/)
})

test('移动端左右边距自动等分，表单本身保持左对齐且不会挤出屏幕', () => {
  const card = rule('flow-card')
  assert.match(card, /margin:\s*[\d.]+rpx\s+auto\s*;/)
  assert.match(card, /box-sizing:\s*border-box/)
  assert.match(card, /(?:^|;)\s*width:\s*100%\s*;/)
  assert.doesNotMatch(card, /text-align:\s*center/)
  // A variant must not reintroduce the old one-sided avatar gutter.
  for (const name of ['flow-card', 'quote-card', 'vehicle-card', 'manual-card', 'completed-card']) {
    assert.doesNotMatch(rule(name), /margin-(?:left|right):\s*(?!auto)[\d.]+r?px/)
    assert.doesNotMatch(rule(name), /margin:\s*[^;\s]+\s+[^;\s]+\s+[^;\s]+\s+[^;\s]+\s*;/)
  }
})
