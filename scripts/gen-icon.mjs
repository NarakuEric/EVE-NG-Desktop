/**
 * 生成 EVE-NG Desktop 应用图标（build/icon.ico + build/icon.png）。
 * 纯 Node 实现（zlib + 手写 PNG/ICO），不依赖 ImageMagick / Pillow。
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
function mix(a, b, t) {
  return a + (b - a) * t
}
function mixColor(a, b, t) {
  return [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)]
}
function over(dst, src) {
  // dst/src: [r,g,b,a] 0..255 / 0..1；returns composited [r,g,b,a]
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

// 多边形有符号距离（inside < 0）
function polygonSdf(px, py, pts) {
  let d = Infinity
  let sign = 1
  for (let i = 0; i < pts.length; i += 1) {
    const a = pts[i]
    const b = pts[(i + 1) % pts.length]
    const ex = b[0] - a[0]
    const ey = b[1] - a[1]
    const wx = px - a[0]
    const wy = py - a[1]
    const t = clamp((wx * ex + wy * ey) / (ex * ex + ey * ey || 1))
    const bx = wx - ex * t
    const by = wy - ey * t
    d = Math.min(d, bx * bx + by * by)
    const c1 = py >= a[1]
    const c2 = py < b[1]
    const c3 = ex * wy > ey * wx
    if ((c1 && c2 && c3) || (!c1 && !c2 && !c3)) sign = -sign
  }
  return sign * Math.sqrt(d)
}

// 在 512 画布上绘制，返回 RGBA buffer
function renderIcon(SIZE = 512) {
  const buf = new Float64Array(SIZE * SIZE * 4)
  const hexPointsUnit = [
    [0.5, 0.085],
    [0.865, 0.292],
    [0.865, 0.708],
    [0.5, 0.915],
    [0.135, 0.708],
    [0.135, 0.292]
  ]
  const hexPoints = hexPointsUnit.map(([x, y]) => [x * SIZE, y * SIZE])
  const nodes = [
    { x: 0.5 * SIZE, y: 0.335 * SIZE, r: 0.062 * SIZE, color: [94, 234, 212] },
    { x: 0.322 * SIZE, y: 0.655 * SIZE, r: 0.062 * SIZE, color: [125, 211, 252] },
    { x: 0.678 * SIZE, y: 0.655 * SIZE, r: 0.062 * SIZE, color: [125, 211, 252] }
  ]
  const links = [
    [nodes[0], nodes[1]],
    [nodes[0], nodes[2]],
    [nodes[1], nodes[2]]
  ]
  const strokeHalf = 0.023 * SIZE
  const linkHalf = 0.019 * SIZE

  for (let y = 0; y < SIZE; y += 1) {
    for (let x = 0; x < SIZE; x += 1) {
      const px = x + 0.5
      const py = y + 0.5
      let color = [0, 0, 0, 0]

      // 圆角方形底
      const sdf = roundedRectSdf(px, py, SIZE / 2, SIZE / 2, SIZE * 0.47, SIZE * 0.47, SIZE * 0.215)
      const bgMask = 1 - smoothstep(-0.8, 1.2, sdf)
      if (bgMask > 0) {
        const t = clamp((px + py) / (2 * SIZE))
        let base = mixColor([10, 22, 42], [8, 48, 62], t)
        // 右上蓝光
        const d1 = Math.hypot(px - SIZE * 0.82, py - SIZE * 0.15) / (SIZE * 0.72)
        const g1 = Math.pow(clamp(1 - d1), 2.1) * 0.62
        base = mixColor(base, [59, 108, 246], g1)
        // 左下青光
        const d2 = Math.hypot(px - SIZE * 0.13, py - SIZE * 0.9) / (SIZE * 0.65)
        const g2 = Math.pow(clamp(1 - d2), 2.0) * 0.48
        base = mixColor(base, [20, 184, 166], g2)
        // 内描边
        const border = (1 - smoothstep(0, 2.2, Math.abs(sdf + SIZE * 0.012))) * 0.42
        base = mixColor(base, [148, 197, 255], border)
        color = over(color, [base[0], base[1], base[2], bgMask])
      }

      if (bgMask > 0.01) {
        // 六边形轮廓
        const hexSdf = polygonSdf(px, py, hexPoints)
        const hexAlpha = 1 - smoothstep(strokeHalf - 1.1, strokeHalf + 1.1, Math.abs(hexSdf))
        if (hexAlpha > 0) {
          color = over(color, [94, 234, 212, hexAlpha * 0.92])
        }
        // 内部连线
        for (const [a, b] of links) {
          const dist = segDist(px, py, a.x, a.y, b.x, b.y)
          const alpha = 1 - smoothstep(linkHalf - 1.0, linkHalf + 1.0, dist)
          if (alpha > 0) color = over(color, [125, 211, 252, alpha * 0.85])
        }
        // 节点（带柔和光晕）
        for (const n of nodes) {
          const dist = Math.hypot(px - n.x, py - n.y)
          const glow = (1 - smoothstep(n.r * 0.8, n.r * 2.4, dist)) * 0.28
          if (glow > 0) color = over(color, [n.color[0], n.color[1], n.color[2], glow])
          const core = 1 - smoothstep(n.r - 1.0, n.r + 1.0, dist)
          if (core > 0) color = over(color, [n.color[0], n.color[1], n.color[2], core])
          // 高光
          const shine = 1 - smoothstep(0, n.r * 0.55, Math.hypot(px - (n.x - n.r * 0.3), py - (n.y - n.r * 0.35)))
          if (shine > 0) color = over(color, [255, 255, 255, shine * 0.45 * core])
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
  const rgba = size === 256 ? downsample(base, 512, 256) : downsample(base, 512, size)
  return { size, png: encodePng(rgba, size) }
})

writeFileSync(join(buildDir, 'icon.ico'), encodeIco(pngs))
writeFileSync(join(buildDir, 'icon.png'), pngs[0].png)
writeFileSync(join(root, 'src', 'renderer', 'public', 'favicon.png'), pngs[0].png)
console.log(`[icon] generated build/icon.ico (${sizes.join('/')}) and build/icon.png`)
