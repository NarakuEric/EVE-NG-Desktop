/**
 * 解析 EVE 逻辑拓扑图片的映射 HTML。
 * 实测 /pictures/{id} 返回的 map 形如：
 *   <area shape='circle' alt='img' coords='513,1483,30' href='telnet://{{IP}}:{{NODE20}}'>
 * coords 使用图片原始像素坐标；href 里的 {{NODE<id>}} 指向节点 id。
 */
export interface PictureArea {
  shape: 'circle' | 'rect' | 'poly'
  coords: number[]
  nodeId: number | null
  href: string
}

const AREA_RE = /<area\b([^>]*)>/gi
const ATTR_RE = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g

export function parsePictureAreas(mapHtml: string): PictureArea[] {
  const areas: PictureArea[] = []
  if (!mapHtml) return areas
  AREA_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = AREA_RE.exec(mapHtml)) !== null) {
    const attrs: Record<string, string> = {}
    const attrText = match[1]
    ATTR_RE.lastIndex = 0
    let attr: RegExpExecArray | null
    while ((attr = ATTR_RE.exec(attrText)) !== null) {
      attrs[attr[1].toLowerCase()] = attr[2] ?? attr[3] ?? attr[4] ?? ''
    }
    const shapeRaw = (attrs.shape || '').toLowerCase()
    const nums = (attrs.coords || '')
      .split(',')
      .map((part) => Number(part.trim()))
      .filter((value) => Number.isFinite(value))
    const href = attrs.href || ''
    const nodeMatch = /\{\{NODE(\d+)\}\}/i.exec(href)

    let shape: PictureArea['shape'] | null = null
    if (shapeRaw === 'circle' && nums.length >= 3) shape = 'circle'
    else if (shapeRaw === 'rect' && nums.length >= 4) shape = 'rect'
    else if ((shapeRaw === 'poly' || shapeRaw === 'polygon') && nums.length >= 6) shape = 'poly'
    if (!shape) continue

    areas.push({
      shape,
      coords: nums,
      nodeId: nodeMatch ? Number(nodeMatch[1]) : null,
      href
    })
  }
  return areas
}
