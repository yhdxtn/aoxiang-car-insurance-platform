const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { crc32, inflateSync } = require('node:zlib')

const root = path.resolve(__dirname, '..')
const app = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8'))
const routes = ['pages/home/index', 'pages/orders/index', 'pages/me/index']
const side = 81
const budget = 40 * 1024 // Per-asset budget; never unpack a large file to inspect it.

function paeth(a, b, c) {
  const p = a + b - c
  const x = Math.abs(p - a), y = Math.abs(p - b), z = Math.abs(p - c)
  return x <= y && x <= z ? a : y <= z ? b : c
}

// Decode our static non-interlaced PNGs with Node built-ins. Looking at IHDR or comparing
// file hashes alone would accept blank images and "states" differing only in metadata.
function readIcon(ref) {
  assert.match(ref, /^(?!\/)(?!.*(?:^|\/)\.{1,2}\/)[\w./-]+\.png$/)
  const file = path.join(root, ref)
  assert.ok(fs.statSync(file).size <= budget, ref + ': over 40 KiB')
  const png = fs.readFileSync(file)
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', ref)
  const chunks = {}, parts = []
  for (let off = 8; off < png.length;) {
    assert.ok(off + 12 <= png.length, ref + ': truncated chunk')
    const end = off + 8 + png.readUInt32BE(off)
    assert.ok(end + 4 <= png.length, ref + ': invalid chunk length')
    assert.equal(crc32(png.subarray(off + 4, end)), png.readUInt32BE(end), ref + ': invalid CRC')
    const tag = png.toString('ascii', off + 4, off + 8), data = png.subarray(off + 8, end)
    if (tag === 'IDAT') parts.push(data)
    else chunks[tag] = data
    off = end + 4
  }
  const h = chunks.IHDR
  assert.equal(h?.length, 13, ref + ': missing header')
  assert.equal(chunks.IEND?.length, 0, ref + ': missing end')
  assert.deepEqual([h.readUInt32BE(0), h.readUInt32BE(4)], [side, side], ref + ': expected 81×81')
  const depth = h[8], type = h[9], channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type]
  assert.ok(channels && (depth === 8 || (type === 3 && [1, 2, 4].includes(depth))), ref + ': unsupported sample format')
  assert.deepEqual([...h.subarray(10)], [0, 0, 0], ref + ': expected static non-interlaced PNG encoding')
  const stride = Math.ceil(side * channels * depth / 8), bpp = Math.ceil(channels * depth / 8)
  const size = side * (stride + 1), raw = inflateSync(Buffer.concat(parts), { maxOutputLength: size })
  assert.equal(raw.length, size, ref + ': incomplete scanlines')
  const pixels = [], key = chunks.tRNS
  for (let y = 0; y < side; y++) {
    const filter = raw[y * (stride + 1)], start = y * (stride + 1) + 1
    assert.ok(filter <= 4, ref + ': invalid row filter')
    for (let i = 0; i < stride; i++) {
      const pos = start + i, a = i >= bpp ? raw[pos - bpp] : 0
      const b = y ? raw[pos - stride - 1] : 0, c = y && i >= bpp ? raw[pos - stride - 1 - bpp] : 0
      raw[pos] += [0, a, b, (a + b) >> 1, paeth(a, b, c)][filter]
    }
    for (let x = 0; x < side; x++) {
      const i = start + Math.floor(x * channels * depth / 8)
      let r = raw[i], g = r, b = r, alpha = 255
      if (type === 3) {
        const idx = (r >> (8 - depth - (x * depth % 8))) & ((1 << depth) - 1)
        assert.ok(chunks.PLTE?.length >= idx * 3 + 3, ref + ': missing palette entry')
        ;[r, g, b] = chunks.PLTE.subarray(3 * idx, 3 * idx + 3)
        alpha = key?.[idx] ?? 255
      } else if (type === 2 || type === 6) {
        g = raw[i + 1]; b = raw[i + 2]
        if (type === 6) alpha = raw[i + 3]
        else if (key && [r, g, b].every((v, j) => v === key.readUInt16BE(j * 2))) alpha = 0
      } else if (type === 4) alpha = raw[i + 1]
      else if (key && r === key.readUInt16BE(0)) alpha = 0
      pixels.push([r * alpha / 255, g * alpha / 255, b * alpha / 255, alpha])
    }
  }
  return pixels
}

test('三个原生 tab 的六张本地 PNG 均可解码、清晰透明，切换状态时不跳动', () => {
  const tabs = app.tabBar.list
  assert.deepEqual(tabs.map(tab => tab.pagePath).sort(), [...routes].sort())
  const seen = new Map(), extents = []
  for (const { pagePath, iconPath, selectedIconPath } of tabs) {
    assert.ok(app.pages.includes(pagePath), pagePath + ': route not registered')
    const boxes = [iconPath, selectedIconPath].map(ref => {
      assert.ok(!seen.has(ref), ref + ': reused asset path')
      const px = readIcon(ref), alpha = px.map(p => p[3])
      assert.ok(alpha.filter(a => a === 0).length >= side * side / 5, ref + ': missing transparent background')
      assert.ok(alpha.filter(a => a >= 192).length >= side * side / 32, ref + ': empty or faint artwork')
      const visible = alpha.flatMap((a, i) => a >= 32 ? [i] : [])
      const xs = visible.map(i => i % side), ys = visible.map(i => Math.floor(i / side))
      const box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
      const w = box[2] - box[0] + 1, h = box[3] - box[1] + 1
      assert.ok(box[0] >= 1 && box[1] >= 1 && box[2] < side - 1 && box[3] < side - 1, ref + ': artwork touches canvas edge')
      assert.ok(Math.min(w, h) >= side * 0.40, ref + ': artwork too small at tab size')
      extents.push(Math.max(w, h))
      for (const [other, prev] of seen) {
        const different = px.filter((p, i) => p.some((v, c) => Math.abs(v - prev[i][c]) >= 12)).length
        assert.ok(different >= side * side / 100, ref + ': visually indistinguishable from ' + other)
      }
      seen.set(ref, px)
      return box
    })
    assert.ok(boxes[0].every((v, i) => Math.abs(v - boxes[1][i]) <= 8), pagePath + ': selected artwork shifted or rescaled')
  }
  assert.ok(Math.max(...extents) - Math.min(...extents) <= side * 0.20, 'three icons should have comparable visual scale')
})
