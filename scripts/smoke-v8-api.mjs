import assert from 'node:assert/strict'
import axios from 'axios'
import https from 'node:https'

const http = axios.create({
  baseURL: `${process.env.EVE_URL}/api`,
  proxy: false,
  httpsAgent: new https.Agent({ rejectUnauthorized: false }),
  validateStatus: () => true,
  timeout: 15000
})
const log = (...a) => console.log('[api]', ...a)
const enc = (p) => p.split('/').filter(Boolean).map(encodeURIComponent).join('/')

const lr = await http.post('/auth/login', {
  username: process.env.EVE_USER,
  password: process.env.EVE_PASS,
  html5: '0'
})
assert.equal(lr.data.status, 'success')
http.defaults.headers.Cookie = (lr.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ')
const lab = '/EVE-NG_Lab_Desktop/smoke-v8-tmp.unl'
const path = enc(lab)

try {
  assert.equal((await http.post('/labs', { path: '/EVE-NG_Lab_Desktop', name: 'smoke-v8-tmp' })).data.status, 'success')
  // 启动配置 CRUD
  const cs = await http.post(`/labs/${path}/configsets`, { name: 'golden' })
  assert.equal(cs.data.status, 'success')
  const csid = Number(cs.data.id)
  assert(csid >= 2)
  assert.equal((await http.put(`/labs/${path}/configsets/${csid}`, { name: 'golden2' })).data.status, 'success')
  const list = await http.get(`/labs/${path}/configsets`)
  assert(list.data.data[csid]?.name === 'golden2')
  log('configsets CRUD ok:', csid, list.data.data[csid].name)

  // 添加两个 VPCS 节点验证 configs CRUD 与 apply
  const templates = await http.get('/templates')
  const vpcs = Object.values(templates.data.data || {}).find((t) => /vpcs/i.test(t.template || ''))
  log('vpcs template:', vpcs?.template)
  if (vpcs) {
    for (const name of ['PC1', 'PC2']) {
      const r = await http.post(`/labs/${path}/nodes`, {
        type: 'vpcs',
        template: vpcs.template,
        name,
        left: '30%',
        top: '30%',
        console: 'telnet'
      })
      log('node', name, r.status, r.data.message)
    }
    const cfg = await http.post(`/labs/${path}/configs/1`, { cfsid: 'default' })
    log('config text:', cfg.status, JSON.stringify(cfg.data).slice(0, 160))
    if (cfg.data.status === 'success') {
      const put = await http.put(`/labs/${path}/configs/1`, {
        id: 1,
        data: cfg.data.data?.data || '',
        cfsid: csid
      })
      log('put config:', put.status, put.data.message)
    }
    const apply = await http.put(`/labs/${path}/configs/apply`, { config: String(csid) })
    log('apply configset:', apply.status, apply.data.message)
    const nodes = await http.get(`/labs/${path}/nodes`)
    log('node configs:', Object.values(nodes.data.data || {}).map((n) => `${n.name}=${n.config}`).join(','))
  }

  // 流量过滤规则 CRUD + activate
  const fa = await http.post(`/labs/${path}/filter`, {
    filter_expr: 'icmp',
    title: 'probe-icmp',
    color: '#38bdf8',
    enabled: 1,
    timeout: 5000
  })
  assert.equal(fa.data.status, 'success')
  const uuid = fa.data.data.filter_uuid
  const fl = await http.get(`/labs/${path}/filter`)
  assert(fl.data.data.some((f) => f.filter_uuid === uuid && f.filter_expr === 'icmp'))
  assert.equal(
    (await http.put(`/labs/${path}/filter/${uuid}`, { filter_expr: 'arp', title: 'probe-arp', color: '#f59e0b', enabled: 1, timeout: 5000 })).data.status,
    'success'
  )
  assert.equal((await http.post(`/labs/${path}/filter/activate`, {})).data.status, 'success')
  assert.equal((await http.delete(`/labs/${path}/filter/${uuid}`)).data.status, 'success')
  log('filters CRUD + activate ok')
  assert.equal((await http.delete(`/labs/${path}/configsets/${csid}`)).data.status, 'success')
  log('ALL API OK')
} finally {
  await http.delete(`/labs/${path}`).catch(() => undefined)
  await http.get('/auth/logout').catch(() => undefined)
}
