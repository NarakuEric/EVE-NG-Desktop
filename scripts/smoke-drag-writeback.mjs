import { tmpdir } from 'node:os'
const __smokeProfile = join(tmpdir(), 'eve-desktop-smoke-smoke-drag-writeback')

/**
 * 拖动写回 EVE 验证（仅用于一次性临时实验，会修改节点/网络坐标）：
 *  1) 在拓扑视图拖动节点 → 提示“正在写回 EVE…”→“已写回 EVE（时间）”
 *  2) 点击「刷新」重新从 EVE 读取，节点仍在拖动后的坐标（证明已写入 EVE 而非本地缓存）
 *  3) 拖动可见网络 → 刷新后网络坐标同样保留
 * 用法：EVE_URL=... EVE_USER=... EVE_PASS=... node scripts/smoke-drag-writeback.mjs <临时实验路径>
 */
import { _electron as electron } from 'playwright-core'
import { mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import process from 'node:process'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = join(root, 'logs')
mkdirSync(outDir, { recursive: true })
const url = process.env.EVE_URL
const user = process.env.EVE_USER
const pass = process.env.EVE_PASS
const labPath = process.argv[2] || process.env.EVE_SMOKE_LAB || ''
if (!url || !user || !pass || !labPath) {
  console.error('缺少 EVE_URL / EVE_USER / EVE_PASS / 实验路径')
  process.exit(2)
}
const log = (...args) => console.log('[drag]', ...args)
const assert = (cond, message) => {
  if (!cond) throw new Error(message)
}

let app
let failed = false
try {
  app = await electron.launch({ args: ['.', `--user-data-dir=${__smokeProfile}`], cwd: root, env: { ...process.env } })
  const page = await app.firstWindow()
  page.on('pageerror', (err) => log('pageerror', err.message))
  await page.waitForSelector('.login', { timeout: 20000 })
  await page.locator('.login .el-select').first().click()
  await page.waitForSelector('.el-select-dropdown__item:visible', { timeout: 8000 })
  await page.locator('.el-select-dropdown__item:visible', { hasText: 'Direct Console' }).first().click()
  await page.locator('input[placeholder="https://192.168.1.100"]').fill(url)
  await page.locator('input[placeholder="EVE-NG 用户名"]').fill(user)
  await page.locator('input[placeholder="登录密码"]').fill(pass)
  const remember = page.locator('.login .el-checkbox').first()
  if (await remember.evaluate((el) => el.classList.contains('is-checked')).catch(() => false)) {
    await remember.click()
  }
  await page.getByRole('button', { name: '连接服务器' }).click()
  await page.waitForSelector('.shell', { timeout: 30000 })
  await page.waitForTimeout(700)

  const parts = labPath.split('/').filter(Boolean)
  await page.locator('.sidebar .crumb').first().click()
  await page.waitForTimeout(500)
  for (const part of parts.slice(0, -1)) {
    const folder = page.locator('.sidebar .sb-item.folder', { hasText: part }).first()
    await folder.waitFor({ timeout: 12000 })
    await folder.click()
    await page.waitForTimeout(500)
  }
  const title = parts[parts.length - 1].replace(/\.unl$/i, '')
  await page.locator('.sidebar .sb-item.lab', { hasText: title }).first().click()
  await page.waitForSelector('.lab-workspace', { timeout: 20000 })
  await page.waitForSelector('.view-switch', { timeout: 20000 })
  await page.waitForFunction(() => !document.querySelector('.canvas-mask'), null, { timeout: 45000 })
  await page.waitForTimeout(900)

  const frame = page.frames().find((f) => f.url().includes('topology-kernel'))
  assert(frame, '未找到拓扑内核 iframe')
  assert((await page.locator('.layout-banner').count()) === 0, '不应再显示拖动写回提示条')
  assert((await page.locator('.canvas-toolbar .lock-btn').count()) === 1, '缺少拓扑锁定按钮')
  log('画布：已移除写回提示条，存在锁定按钮')

  const readStyle = async (selector) => {
    const el = frame.locator(selector).first()
    return el.evaluate((node) => ({
      id: node.getAttribute('data-node-id') || node.getAttribute('data-net-id'),
      left: Math.round(parseFloat(node.style.left)),
      top: Math.round(parseFloat(node.style.top))
    }))
  }

  const waitStyle = async (selector, expectLeft, expectTop, timeout = 20000) => {
    const startedAt = Date.now()
    let last = null
    while (Date.now() - startedAt < timeout) {
      try {
        last = await readStyle(selector)
        if (Math.abs(last.left - expectLeft) <= 1 && Math.abs(last.top - expectTop) <= 1) return last
      } catch {
        /* 重载过程中节点可能暂未就绪 */
      }
      await page.waitForTimeout(250)
    }
    throw new Error(`等待坐标 ${expectLeft},${expectTop} 超时，最后读到 ${JSON.stringify(last)}`)
  }

  const waitServerNode = async (nodeId, expectLeft, expectTop, timeout = 15000) => {
    const startedAt = Date.now()
    let last = null
    while (Date.now() - startedAt < timeout) {
      const res = await page.evaluate(async (lab) => await window.eve.labNodes(lab), labPath)
      const node = res && res.ok ? res.data.find((item) => item.id === nodeId) : null
      if (node) {
        last = { left: Math.round(Number(node.left)), top: Math.round(Number(node.top)) }
        if (Math.abs(last.left - expectLeft) <= 1 && Math.abs(last.top - expectTop) <= 1) return last
      }
      await page.waitForTimeout(300)
    }
    throw new Error(`EVE 节点 ${nodeId} 坐标未写回 ${expectLeft},${expectTop}，最后读到 ${JSON.stringify(last)}`)
  }

  const waitServerNetwork = async (networkId, expectLeft, expectTop, timeout = 15000) => {
    const startedAt = Date.now()
    let last = null
    while (Date.now() - startedAt < timeout) {
      const res = await page.evaluate(async (lab) => await window.eve.labSnapshot(lab), labPath)
      const net = res && res.ok ? res.data.networks.find((item) => item.id === networkId) : null
      if (net) {
        last = { left: Math.round(Number(net.left)), top: Math.round(Number(net.top)) }
        if (Math.abs(last.left - expectLeft) <= 1 && Math.abs(last.top - expectTop) <= 1) return last
      }
      await page.waitForTimeout(300)
    }
    throw new Error(`EVE 网络 ${networkId} 坐标未写回 ${expectLeft},${expectTop}，最后读到 ${JSON.stringify(last)}`)
  }

  const reloadLab = async () => {
    await page.locator('.lab-actions .el-button', { hasText: '刷新' }).click()
    await page.waitForTimeout(400)
    await page.waitForFunction(() => !document.querySelector('.canvas-mask'), null, { timeout: 45000 })
    await page.waitForTimeout(700)
  }

  // 1) 拖动第一个节点
  const nodeSel = '.topology-node:not(.topology-network)'
  const nodeBefore = await readStyle(nodeSel)
  const nodeBox = await frame.locator(nodeSel).first().boundingBox()
  assert(nodeBox, '无法获取节点位置')
  await page.mouse.move(nodeBox.x + nodeBox.width / 2, nodeBox.y + nodeBox.height / 2)
  await page.mouse.down()
  await page.mouse.move(nodeBox.x + nodeBox.width / 2 + 80, nodeBox.y + nodeBox.height / 2 + 50, { steps: 10 })
  await page.mouse.up()
  await page.waitForFunction(
    (before) => {
      const el = document.querySelector('iframe.kernel-frame')
      const frameDoc = el?.contentDocument
      const node = frameDoc?.querySelector('.topology-node:not(.topology-network)')
      if (!node) return false
      const left = Math.round(parseFloat(node.style.left))
      const top = Math.round(parseFloat(node.style.top))
      return left !== before.left || top !== before.top
    },
    nodeBefore,
    { timeout: 10000 }
  )
  await page.waitForTimeout(300)
  const nodeAfter = await readStyle(nodeSel)
  assert(nodeAfter.left !== nodeBefore.left || nodeAfter.top !== nodeBefore.top, '节点没有移动')
  await waitServerNode(Number(nodeAfter.id), nodeAfter.left, nodeAfter.top)
  log('节点拖动并写回 EVE：', JSON.stringify(nodeBefore), '→', JSON.stringify(nodeAfter))
  await page.screenshot({ path: join(outDir, '55-drag-written.png') })

  // 2) 刷新（重新从 EVE 拉取实验）后坐标应保持
  await reloadLab()
  const nodeReloaded = await waitStyle(nodeSel, nodeAfter.left, nodeAfter.top)
  log('刷新后节点坐标：', JSON.stringify(nodeReloaded))
  assert(nodeReloaded.left === nodeAfter.left && nodeReloaded.top === nodeAfter.top, '刷新后节点坐标回退')

  // 3) 拖动可见网络并刷新验证
  const netSel = '.topology-node.topology-network'
  if ((await frame.locator(netSel).count()) > 0) {
    await page.waitForTimeout(1200)
    const netBefore = await readStyle(netSel)
    const netBox = await frame.locator(netSel).first().boundingBox()
    assert(netBox, '无法获取网络位置')
    await page.mouse.move(netBox.x + netBox.width / 2, netBox.y + netBox.height / 2)
    await page.mouse.down()
    await page.mouse.move(netBox.x + netBox.width / 2 + 64, netBox.y + netBox.height / 2 - 36, { steps: 10 })
    await page.mouse.up()
    await page.waitForTimeout(1200)
    const netAfter = await readStyle(netSel)
    log('网络拖动：', JSON.stringify(netBefore), '→', JSON.stringify(netAfter))
    assert(netAfter.left !== netBefore.left || netAfter.top !== netBefore.top, '网络没有移动')
    await waitServerNetwork(Number(netAfter.id), netAfter.left, netAfter.top)
    await reloadLab()
    const netReloaded = await waitStyle(netSel, netAfter.left, netAfter.top)
    log('刷新后网络坐标：', JSON.stringify(netReloaded))
    assert(netReloaded.left === netAfter.left && netReloaded.top === netAfter.top, '刷新后网络坐标回退')
    await page.screenshot({ path: join(outDir, '56-drag-network-written.png') })
  } else {
    log('临时实验没有可见网络，跳过网络拖动验证')
  }

  log('DRAG WRITEBACK OK')
} catch (err) {
  failed = true
  console.error('[drag] FAILED:', err instanceof Error ? err.stack || err.message : String(err))
  if (app) {
    try {
      const w = app.windows()[0]
      if (w) await w.screenshot({ path: join(outDir, '99-drag-failure.png') })
    } catch {
      /* 忽略 */
    }
  }
} finally {
  if (app) await app.close().catch(() => undefined)
  process.exit(failed ? 1 : 0)
}
