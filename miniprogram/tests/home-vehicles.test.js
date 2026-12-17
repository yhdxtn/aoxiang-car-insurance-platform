const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const root = path.resolve(__dirname, '..')
const markup = fs.readFileSync(path.join(root, 'pages/home/index.wxml'), 'utf8')

test('three accessible vehicle entries open distinct quote flows using lightweight bundled art', () => {
  const entries = [...markup.matchAll(/<view\b([^>]*\bdata-type="([^"]+)"[^>]*)>/g)]
  assert.deepEqual(entries.map(e => e[2]), ['CAR', 'TRUCK', 'MOTORCYCLE'])
  for (const [, attrs] of entries) {
    assert.match(attrs, /bindtap="start"/)
    assert.match(attrs, /aria-label="[^"]+"/)
  }
  const assets = [...markup.matchAll(/<image\b[^>]*src="(\/assets\/vehicle\/[^"]+\.svg)"/g)].map(m => m[1])
  assert.equal(new Set(assets).size, 3)
  for (const src of assets) {
    const svg = fs.readFileSync(path.join(root, src), 'utf8')
    assert.match(svg, /<svg\s[^>]*viewBox="/)
    assert.doesNotMatch(svg, /<script|<foreignObject|(?:href|src)="(?:data:|https?:|\/\/)/i)
    assert.ok(Buffer.byteLength(svg) < 8192)
  }
})
