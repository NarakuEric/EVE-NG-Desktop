/**
 * 生成 EVE-NG Desktop 应用图标（build/icon.ico + build/icon.png）。
 * 纯 Node 实现（zlib + 手写 PNG/ICO），不依赖 ImageMagick / Pillow。
 *
 * 设计：简约扁平风——白色圆角方块 + 蓝色「控制台窗口」图形（窗口框 / 标题栏分隔线 / `>`），
 * 提示符光标 `_` 用浅蓝色点缀；纯色、无渐变 / 光晕 / 阴影。
 *
 *   node scripts/gen-icon.mjs
 */
import { deflateSync } from 'node:zlib'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const buildDir = join(root, 'build')
mkdirSync(buildDir, { recursive: true })

// ---------- 几何辅助 ----------
function clamp(v, lo = 0, hi = 1) {
  return Math.max(lo, Math.min(hi, v))
}
function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0))
  return t * t * (3 - 2 * t)
}
function over(dst, src) {
  // dst/src: [r,g,b,a] 0..255 / 0..1；返回合成后的 [r,g,b,a]
  const sa = src[3]
  const da = dst[3]
  const outA = sa + da * (1 - sa)
  if (outA <= 0) return [0, 0, 0, 0]
  const out = [0, 0, 0, 0]
  for (let i = 0; i < 3; i += 1) {
    out[i] = (src[i] * sa + dst[i] * da * (1 - sa)) / outA
  }
  out[3] = outA
  return out
}

// 圆角矩形 SDF（负值在内部）
function roundedRectSdf(x, y, cx, cy, hw, hh, r) {
  const dx = Math.abs(x - cx) - (hw - r)
  const dy = Math.abs(y - cy) - (hh - r)
  const ax = Math.max(dx, 0)
  const ay = Math.max(dy, 0)
  return Math.hypot(ax, ay) + Math.min(Math.max(dx, dy), 0) - r
}

// 线段距离
function segDist(px, py, ax, ay, bx, by) {
  const vx = bx - ax
  const vy = by - ay
  const wx = px - ax
  const wy = py - ay
  const len2 = vx * vx + vy * vy || 1
  const t = clamp((wx * vx + wy * vy) / len2)
  return Math.hypot(px - (ax + vx * t), py - (ay + vy * t))
}

function mix(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
}

// 在 512 画布上绘制，返回 RGBA buffer
function renderIcon(SIZE = 512) {
  const buf = new Float64Array(SIZE * SIZE * 4)
  const U = (v) => v * SIZE

  const TILE = [255, 255, 255] // #FFFFFF 白底
  const EDGE = [199, 219, 255] // #C7DBFF 浅蓝描边
  const INK = [37, 99, 235] // #2563EB 蓝色（窗口框 / 标题栏 / >）
  const CURSOR = [96, 165, 250] // #60A5FA 浅蓝 _ 光标

  // 控制台窗口（单位坐标 0..1）
  const strokeHalf = U(0.03)
  const barHalf = U(0.02)
  const glyphHalf = U(0.032)
  const frame = { cx: U(0.5), cy: U(0.5), hw: U(0.33), hh: U(0.27), r: U(0.1) }
  // 直线笔画：[x1, y1, x2, y2, 半宽, 颜色]
  const strokes = [
    [U(0.205), U(0.355), U(0.795), U(0.355), barHalf, INK], // 标题栏分隔线
    [U(0.3), U(0.475), U(0.42), U(0.558), glyphHalf, INK], // > 上半笔
    [U(0.42), U(0.558), U(0.3), U(0.641), glyphHalf, INK], // > 下半笔
    [U(0.505), U(0.641), U(0.69), U(0.641), glyphHalf, CURSOR] // _ 光标
  ]
  // 圆头端点
  const caps = [
    [U(0.3), U(0.475), INK],
    [U(0.42), U(0.558), INK],
    [U(0.3), U(0.641), INK],
    [U(0.505), U(0.641), CURSOR],
    [U(0.69), U(0.641), CURSOR]
  ]

  const edge0 = -0.9
  const edge1 = 0.9
  const tileHw = U(0.455)
  const tileR = U(0.205)
  const borderW = U(0.018)

  for (let y = 0; y < SIZE; y += 1) {
    for (let x = 0; x < SIZE; x += 1) {
      const px = x + 0.5
      const py = y + 0.5
      let color = [0, 0, 0, 0]

      // 白色圆角方块底（纯色，无渐变）
      const sdf = roundedRectSdf(px, py, U(0.5), U(0.5), tileHw, tileHw, tileR)
      const tileMask = 1 - smoothstep(edge0, edge1, sdf)
      if (tileMask > 0) {
        // 内描边：仅一圈纯色浅蓝，保证在白底上仍有轮廓
        const ring = 1 - smoothstep(edge0, edge1, Math.abs(sdf + borderW))
        const base = ring > 0 ? mix(TILE, EDGE, ring * 0.95) : TILE
        color = over(color, [base[0], base[1], base[2], tileMask])
      }

      if (tileMask > 0.01) {
        // 窗口框（圆角矩形描边）
        const frameSdf = roundedRectSdf(px, py, frame.cx, frame.cy, frame.hw, frame.hh, frame.r)
        const frameAlpha = 1 - smoothstep(strokeHalf - 0.8, strokeHalf + 0.8, Math.abs(frameSdf))
        if (frameAlpha > 0) color = over(color, [INK[0], INK[1], INK[2], frameAlpha])
        // 标题栏分隔线与 >_ 提示符
        for (const [x1, y1, x2, y2, half, col] of strokes) {
          const dist = segDist(px, py, x1, y1, x2, y2)
          const alpha = 1 - smoothstep(half - 0.8, half + 0.8, dist)
          if (alpha > 0) color = over(color, [col[0], col[1], col[2], alpha])
        }
        for (const [cx, cy, col] of caps) {
          const core = 1 - smoothstep(glyphHalf - 0.8, glyphHalf + 0.8, Math.hypot(px - cx, py - cy))
          if (core > 0) color = over(color, [col[0], col[1], col[2], core])
        }
      }

      const i = (y * SIZE + x) * 4
      buf[i] = clamp(color[0], 0, 255)
      buf[i + 1] = clamp(color[1], 0, 255)
      buf[i + 2] = clamp(color[2], 0, 255)
      buf[i + 3] = clamp(color[3], 0, 1) * 255
    }
  }
  return buf
}

function downsample(src, srcSize, dstSize) {
  const out = new Uint8Array(dstSize * dstSize * 4)
  const ratio = srcSize / dstSize
  for (let y = 0; y < dstSize; y += 1) {
    for (let x = 0; x < dstSize; x += 1) {
      const x0 = Math.floor(x * ratio)
      const y0 = Math.floor(y * ratio)
      const x1 = Math.min(srcSize, Math.max(x0 + 1, Math.floor((x + 1) * ratio)))
      const y1 = Math.min(srcSize, Math.max(y0 + 1, Math.floor((y + 1) * ratio)))
      let r = 0
      let g = 0
      let b = 0
      let a = 0
      let n = 0
      for (let sy = y0; sy < y1; sy += 1) {
        for (let sx = x0; sx < x1; sx += 1) {
          const i = (sy * srcSize + sx) * 4
          const alpha = src[i + 3]
          r += src[i] * alpha
          g += src[i + 1] * alpha
          b += src[i + 2] * alpha
          a += alpha
          n += 1
        }
      }
      const o = (y * dstSize + x) * 4
      if (a > 0) {
        out[o] = Math.round(r / a)
        out[o + 1] = Math.round(g / a)
        out[o + 2] = Math.round(b / a)
      }
      out[o + 3] = Math.round(a / n)
    }
  }
  return out
}

// ---------- PNG 编码 ----------
const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const typeBuf = Buffer.from(type, 'ascii')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0)
  return Buffer.concat([len, typeBuf, data, crc])
}

function encodePng(rgba, size) {
  const raw = Buffer.alloc((size * 4 + 1) * size)
  for (let y = 0; y < size; y += 1) {
    raw[y * (size * 4 + 1)] = 0
    for (let x = 0; x < size; x += 1) {
      const si = (y * size + x) * 4
      const di = y * (size * 4 + 1) + 1 + x * 4
      raw[di] = rgba[si]
      raw[di + 1] = rgba[si + 1]
      raw[di + 2] = rgba[si + 2]
      raw[di + 3] = rgba[si + 3]
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // RGBA
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ])
}

function encodeIco(pngEntries) {
  const count = pngEntries.length
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(count, 4)
  const entries = []
  let offset = 6 + count * 16
  for (const { size, png } of pngEntries) {
    const entry = Buffer.alloc(16)
    entry[0] = size >= 256 ? 0 : size
    entry[1] = size >= 256 ? 0 : size
    entry[2] = 0
    entry[3] = 0
    entry.writeUInt16LE(1, 4)
    entry.writeUInt16LE(32, 6)
    entry.writeUInt32LE(png.length, 8)
    entry.writeUInt32LE(offset, 12)
    offset += png.length
    entries.push(entry)
  }
  return Buffer.concat([header, ...entries, ...pngEntries.map((e) => e.png)])
}

const base = renderIcon(512)
const sizes = [256, 128, 64, 48, 32, 16]
const pngs = sizes.map((size) => {
  const rgba = downsample(base, 512, size)
  return { size, png: encodePng(rgba, size) }
})

writeFileSync(join(buildDir, 'icon.ico'), encodeIco(pngs))
writeFileSync(join(buildDir, 'icon.png'), pngs[0].png)
writeFileSync(join(root, 'src', 'renderer', 'public', 'favicon.png'), pngs[0].png)
console.log(`[icon] generated build/icon.ico (${sizes.join('/')}) and build/icon.png`)
