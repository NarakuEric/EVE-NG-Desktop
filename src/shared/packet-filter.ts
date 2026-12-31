/**
 * Wireshark 风格显示过滤器（简化实现，纯 TypeScript）。
 * 支持：
 *  - 布尔组合：and / or / not、&& / || / !、括号
 *  - 比较运算：== != > < >= <= = ~ contains（~ 与 contains 为不区分大小写的包含匹配）
 *  - 协议关键字：tcp、udp、icmp、arp、ip、ipv6、dns、http、tls、dhcp、stp、vlan、ospf、bgp ...
 *  - 字段名：tcp.port、ip.addr、ip.src、dns.qry.name、http.host、tls.handshake.extensions_server_name ...
 *    字段表由解析器在解析报文时写入 ParsedPacket.fields
 */
import type { ParsedPacket } from './packet-core'

interface CmpNode {
  kind: 'cmp'
  field: string
  op: string
  value: string
}

interface KeywordNode {
  kind: 'keyword'
  word: string
}

interface NotNode {
  kind: 'not'
  child: Node
}

interface AndNode {
  kind: 'and'
  left: Node
  right: Node
}

interface OrNode {
  kind: 'or'
  left: Node
  right: Node
}

type Node = CmpNode | KeywordNode | NotNode | AndNode | OrNode

interface Token {
  type: 'lparen' | 'rparen' | 'op' | 'word' | 'eof'
  text: string
}

const OPS_2 = ['==', '!=', '>=', '<=', '&&', '||']
const OPS_1 = ['=', '>', '<', '~', '!']
const KEYWORD_PROTOCOLS: Record<string, string> = {
  ssl: 'tls',
  bootp: 'dhcp',
  rsvp: 'ip',
  ethernet: 'eth',
  rstp: 'stp',
  mstp: 'stp',
  pvst: 'stp',
  frame: '',
  ip4: 'ip',
  ip6: 'ipv6'
}

function tokenize(input: string): Token[] {
  const tokens: Token[] = []
  let i = 0
  const s = input
  while (i < s.length) {
    const ch = s[i]
    if (/\s/.test(ch)) {
      i += 1
      continue
    }
    if (ch === '(') {
      tokens.push({ type: 'lparen', text: '(' })
      i += 1
      continue
    }
    if (ch === ')') {
      tokens.push({ type: 'rparen', text: ')' })
      i += 1
      continue
    }
    if (ch === '"' || ch === "'") {
      const quote = ch
      i += 1
      let text = ''
      while (i < s.length && s[i] !== quote) {
        if (s[i] === '\\' && i + 1 < s.length) {
          i += 1
          text += s[i]
        } else {
          text += s[i]
        }
        i += 1
      }
      i += 1
      tokens.push({ type: 'word', text })
      continue
    }
    const two = s.slice(i, i + 2)
    if (OPS_2.includes(two)) {
      tokens.push({ type: 'op', text: two })
      i += 2
      continue
    }
    if (OPS_1.includes(ch)) {
      tokens.push({ type: 'op', text: ch })
      i += 1
      continue
    }
    let start = i
    while (i < s.length && !/[\s()=!<>&|~]/.test(s[i])) {
      i += 1
    }
    const text = s.slice(start, i)
    if (!text) {
      i += 1
      continue
    }
    tokens.push({ type: 'word', text })
  }
  tokens.push({ type: 'eof', text: '' })
  return tokens
}

class Parser {
  private pos = 0

  constructor(private readonly tokens: Token[]) {}

  private peek(): Token {
    return this.tokens[this.pos] ?? { type: 'eof', text: '' }
  }

  private next(): Token {
    return this.tokens[this.pos++] ?? { type: 'eof', text: '' }
  }

  private isWord(text: string): boolean {
    const t = this.peek()
    return t.type === 'word' && t.text.toLowerCase() === text
  }

  parse(): Node | null {
    if (this.peek().type === 'eof') return null
    try {
      const node = this.parseOr()
      return node
    } catch {
      return null
    }
  }

  private parseOr(): Node {
    let left = this.parseAnd()
    while (
      (this.peek().type === 'op' && this.peek().text === '||') ||
      this.isWord('or')
    ) {
      this.next()
      const right = this.parseAnd()
      left = { kind: 'or', left, right }
    }
    return left
  }

  private parseAnd(): Node {
    let left = this.parseNot()
    while (
      (this.peek().type === 'op' && this.peek().text === '&&') ||
      this.isWord('and')
    ) {
      this.next()
      const right = this.parseNot()
      left = { kind: 'and', left, right }
    }
    return left
  }

  private parseNot(): Node {
    if (this.peek().type === 'op' && this.peek().text === '!') {
      this.next()
      return { kind: 'not', child: this.parseNot() }
    }
    if (this.isWord('not')) {
      this.next()
      return { kind: 'not', child: this.parseNot() }
    }
    return this.parsePrimary()
  }

  private parsePrimary(): Node {
    const t = this.peek()
    if (t.type === 'lparen') {
      this.next()
      const inner = this.parseOr()
      if (this.peek().type === 'rparen') this.next()
      return inner
    }
    if (t.type === 'word') {
      this.next()
      const word = t.text
      // 比较运算
      const next = this.peek()
      if (next.type === 'op' && next.text !== '!' && next.text !== '&&' && next.text !== '||') {
        this.next()
        const valueTok = this.next()
        return { kind: 'cmp', field: word, op: next.text, value: valueTok.text }
      }
      if (next.type === 'word' && /^(contains|matches)$/i.test(next.text)) {
        this.next()
        const valueTok = this.next()
        return { kind: 'cmp', field: word, op: 'contains', value: valueTok.text }
      }
      return { kind: 'keyword', word }
    }
    // 异常符号：跳过
    this.next()
    return { kind: 'keyword', word: '\u0000never' }
  }
}

let cache = new Map<string, Node | null>()

function compile(expression: string): Node | null {
  const expr = expression.trim()
  if (cache.has(expr)) return cache.get(expr) ?? null
  const node = new Parser(tokenize(expr)).parse()
  if (cache.size > 80) cache = new Map()
  cache.set(expr, node)
  return node
}

function resolveField(packet: ParsedPacket, field: string): string[] | undefined {
  const key = field.toLowerCase()
  const fields = packet.fields
  switch (key) {
    case 'port': {
      const out = [...(fields['tcp.port'] ?? []), ...(fields['udp.port'] ?? [])]
      return out.length ? out : undefined
    }
    case 'len':
      return fields['frame.len'] ?? [String(packet.length)]
    case 'src':
      return [packet.src]
    case 'dst':
      return [packet.dst]
    case 'proto':
    case 'protocol':
      return [packet.protocol]
    case 'ip.addr':
    case 'ip.addr64':
      return fields['ip.addr']
    case 'ipv6.addr':
      return fields['ipv6.addr'] ?? fields['ip.addr']
    default: {
      const direct = fields[key]
      if (direct && direct.length) return direct
      // 允许 "ip" 作为 "ip.addr" 的别名（Wireshark 中 ip 是协议关键字，这里兼容旧写法）
      if (key === 'ip.port') return undefined
      return undefined
    }
  }
}

function asNumber(text: string): number | null {
  const t = text.trim()
  if (!t) return null
  if (/^0x[0-9a-f]+$/i.test(t)) return parseInt(t, 16)
  if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t)
  return null
}

function compare(node: CmpNode, packet: ParsedPacket): boolean {
  const values = resolveField(packet, node.field)
  if (!values || !values.length) return false
  const op = node.op
  const expected = node.value
  const expectedLower = expected.toLowerCase()
  const numExpected = asNumber(expected)

  if (op === '~' || op === 'contains' || op === 'matches') {
    const needle = expectedLower
    return values.some((v) => v.toLowerCase().includes(needle))
  }
  if (op === '!=') {
    return values.every((v) => v.toLowerCase() !== expectedLower)
  }
  if (op === '>' || op === '<' || op === '>=' || op === '<=') {
    if (numExpected === null) return false
    return values.some((v) => {
      const actual = asNumber(v)
      if (actual === null) return false
      switch (op) {
        case '>':
          return actual > numExpected
        case '<':
          return actual < numExpected
        case '>=':
          return actual >= numExpected
        default:
          return actual <= numExpected
      }
    })
  }
  // == / =
  return values.some((v) => {
    if (v.toLowerCase() === expectedLower) return true
    const a = asNumber(v)
    if (a !== null && numExpected !== null) return a === numExpected
    return false
  })
}

function evalKeyword(packet: ParsedPacket, rawWord: string): boolean {
  const word = rawWord.toLowerCase()
  if (!word) return true
  if (word === 'all' || word === 'any') return true
  if (word === 'frame') return true
  const mapped = KEYWORD_PROTOCOLS[word] ?? word
  if (mapped && packet.protocols.includes(mapped)) return true
  // 兼容旧的关键字包含匹配（裸 IP、端口号等）
  const haystack = `${packet.protocol} ${packet.src} ${packet.dst} ${packet.srcPort ?? ''} ${
    packet.dstPort ?? ''
  } ${packet.info} ${packet.appProtocol ?? ''}`.toLowerCase()
  return haystack.includes(word)
}

function evalNode(node: Node, packet: ParsedPacket): boolean {
  switch (node.kind) {
    case 'cmp':
      return compare(node, packet)
    case 'keyword':
      return evalKeyword(packet, node.word)
    case 'not':
      return !evalNode(node.child, packet)
    case 'and':
      return evalNode(node.left, packet) && evalNode(node.right, packet)
    case 'or':
      return evalNode(node.left, packet) || evalNode(node.right, packet)
    default:
      return false
  }
}

/** 编译显示过滤器表达式；返回 null 表示空表达式（匹配全部） */
export function compileDisplayFilter(expression: string): ((packet: ParsedPacket) => boolean) | null {
  const expr = String(expression ?? '').trim()
  if (!expr || /^all$/i.test(expr) || expr === '*') return null
  const ast = compile(expr)
  if (!ast) return () => false
  return (packet: ParsedPacket) => evalNode(ast, packet)
}

export function matchesDisplayFilter(packet: ParsedPacket, expression: string): boolean {
  const fn = compileDisplayFilter(expression)
  return fn ? fn(packet) : true
}

/** 校验显示过滤器语法（用于输入框提示） */
export function isValidDisplayFilter(expression: string): boolean {
  const expr = String(expression ?? '').trim()
  if (!expr) return true
  return compile(expr) !== null
}
