import { describe, expect, it } from 'vitest'
import {
  TerminalHighlighter,
  detectVendorFromImage,
  normalizeHighlightMode,
  stripAnsi
} from '@shared/term-highlight'

function feedInChunks(chunks: string[], opts: Parameters<typeof TerminalHighlighter>[0] = {}): string {
  const hl = new TerminalHighlighter(opts)
  let out = ''
  for (const chunk of chunks) out += hl.push(chunk)
  out += hl.flush()
  return out
}

describe('terminal highlighter', () => {
  it('normalizes modes and detects vendors from image names', () => {
    expect(normalizeHighlightMode('off')).toBe('off')
    expect(normalizeHighlightMode('huawei')).toBe('huawei')
    expect(normalizeHighlightMode('weird')).toBe('auto')
    expect(detectVendorFromImage('L3-ADVENTERPRISEK9-M-15.4-2T.bin', 'iol')).toBe('cisco')
    expect(detectVendorFromImage('huaweice12800.bin')).toBe('huawei')
    expect(detectVendorFromImage('h3c-simware.bin')).toBe('h3c')
    expect(detectVendorFromImage('vsrx-3.0.qcow2')).toBe('juniper')
    expect(detectVendorFromImage('Ruijie-RGOS.bin')).toBe('ruijie')
    expect(detectVendorFromImage('vpcs', 'vpcs')).toBeNull()
  })

  it('keeps plain text unchanged and preserves ANSI escapes', () => {
    const input = 'R1(config)#show run\r\n\u001b[?2004hinterface Gi0/0\r\n ip address 192.168.1.1 255.255.255.0\r\n\u001b[0m'
    const out = feedInChunks([input])
    expect(stripAnsi(out)).toBe(input.replace(/\x1b\[0m/g, ''))
    expect(out).toContain('\x1b[?2004h')
    expect(out).toContain('\x1b[0m')
  })

  it('returns raw text when mode is off', () => {
    const hl = new TerminalHighlighter({ mode: 'off' })
    const input = 'R1#show run\r\ninterface GigabitEthernet0/0\r\n'
    expect(hl.push(input)).toBe(input)
    expect(hl.flush()).toBe('')
  })

  it('auto-detects Cisco and highlights prompt, keywords, interface, IP, MAC and comments', () => {
    const hl = new TerminalHighlighter({ mode: 'auto' })
    const out = hl.push(
      [
        'R51(config)#show running-config',
        'Building configuration...',
        '!',
        'interface GigabitEthernet0/0/1',
        ' description uplink to core',
        ' ip address 10.0.0.1 255.255.255.252',
        ' mac-address aabb.ccdd.eeff',
        ' no shutdown',
        ''
      ].join('\r\n')
    )
    expect(hl.currentVendor).toBe('cisco')
    expect(stripAnsi(out)).toContain('interface GigabitEthernet0/0/1')
    // prompt host / keyword / interface / ip / mac / comment / description all styled
    expect(out).toMatch(/\x1b\[1;96mR51\x1b\[39;22m/)
    expect(out).toMatch(/\x1b\[94minterface\x1b\[39;22m/)
    expect(out).toContain('\x1b[93mGigabitEthernet0/0/1\x1b[39;22m')
    expect(out).toContain('\x1b[92m10.0.0.1\x1b[39;22m')
    expect(out).toContain('\x1b[95maabb.ccdd.eeff\x1b[39;22m')
    expect(out).toContain('\x1b[90m!\x1b[39;22m')
    expect(out).toContain('\x1b[37m uplink to core\x1b[39;22m')
    expect(out).toMatch(/\x1b\[91mno\x1b\[39;22m/)
  })

  it('auto-detects Huawei and highlights bracket prompts and keywords', () => {
    const hl = new TerminalHighlighter({ mode: 'auto' })
    const out = hl.push(
      [
        '<Huawei>display current-configuration',
        '#',
        'sysname SW1',
        'interface GigabitEthernet0/0/1',
        ' port link-type trunk',
        ' port trunk allow-pass vlan 10 20',
        ''
      ].join('\n')
    )
    expect(hl.currentVendor).toBe('huawei')
    expect(out).toContain('\x1b[1;96m<Huawei>\x1b[39;22m')
    expect(out).toContain('\x1b[94mdisplay\x1b[39;22m')
    expect(out).toContain('\x1b[93mGigabitEthernet0/0/1\x1b[39;22m')
    expect(out).toContain('\x1b[33m10\x1b[39;22m')
    expect(out).toContain('\x1b[1;96mSW1\x1b[39;22m')
  })

  it('auto-detects H3C and highlights its interface naming', () => {
    const hl = new TerminalHighlighter({ mode: 'auto' })
    const out = hl.push(
      ['<H3C>display current-configuration', 'sysname H3C-Core', 'interface Vlan-interface10', ' ip address 192.168.10.1 24', ''].join('\n')
    )
    expect(hl.currentVendor).toBe('h3c')
    expect(out).toContain('\x1b[93mVlan-interface10\x1b[39;22m')
    expect(out).toContain('\x1b[92m192.168.10.1\x1b[39;22m')
  })

  it('auto-detects Juniper and Ruijie', () => {
    const jhl = new TerminalHighlighter({ mode: 'auto' })
    const jout = jhl.push(
      ['{master:0}', 'root@R1# show configuration', '[edit interfaces]', 'ge-0/0/0 {', '    unit 0 {', '        family inet {', '            address 10.1.1.1/30;', ''].join('\n')
    )
    expect(jhl.currentVendor).toBe('juniper')
    expect(jout).toContain('\x1b[93mge-0/0/0\x1b[39;22m')
    expect(jout).toContain('\x1b[92m10.1.1.1/30\x1b[39;22m')
    expect(jout).toMatch(/\x1b\[1;96mroot@R1#\s*\x1b\[39;22m/)

    const rhl = new TerminalHighlighter({ mode: 'auto' })
    const rout = rhl.push(['Ruijie#show running-config', 'Building configuration...', 'interface GigabitEthernet 0/0', ' switchport mode trunk', ''].join('\n'))
    expect(rhl.currentVendor).toBe('ruijie')
    expect(rout).toContain('\x1b[1;96mRuijie\x1b[39;22m')
    expect(rout).toContain('\x1b[93mGigabitEthernet 0/0\x1b[39;22m')
  })

  it('handles streaming chunks and prompt splitting via flush', () => {
    const hl = new TerminalHighlighter({ mode: 'cisco' })
    let out = hl.push('R51(config)#sho')
    expect(out).toBe('')
    out += hl.flush()
    expect(stripAnsi(out)).toBe('R51(config)#sho')
    expect(out).toContain('\x1b[1;96mR51\x1b[39;22m')
    out = hl.push('w run\r\ninterface Lo0\r\n')
    expect(stripAnsi(out)).toBe('w run\r\ninterface Lo0\r\n')
    expect(out).toContain('\x1b[93mLo0\x1b[39;22m')
  })


  it('preserves OSC / CSI escape sequences split across chunks', () => {
    const hl = new TerminalHighlighter({ mode: 'auto' })
    let out = hl.push('\x1b]0;R1')
    out += hl.push('\x07')
    out += hl.push('R1#sh')
    out += hl.flush()
    out += hl.push('\x1b')
    out += hl.push('[?25h')
    expect(out).toContain('\x1b]0;R1\x07')
    expect(out).toContain('\x1b[?25h')
    expect(out).not.toContain('\x1b]\x1b[')
    expect(out).toContain('\x1b[1;96mR1\x1b[39;22m')
    expect(out).toContain('\x1b[1;96m#\x1b[39;22m')
  })

  it('supports manual vendor override and does not highlight config output as errors', () => {
    const hl = new TerminalHighlighter({ mode: 'huawei' })
    const out = hl.push('R1# display ip interface brief\nLoopBack0  10.0.0.1  up  up\n')
    expect(hl.currentVendor).toBe('huawei')
    expect(out).toContain('\x1b[92mup\x1b[39;22m')
    expect(out).not.toContain('\x1b[91m%')
  })

  it('prefers strong text evidence over a wrong image hint', () => {
    const hl = new TerminalHighlighter({ mode: 'auto', hint: 'cisco' })
    const out = hl.push('[Huawei]display current-configuration\ninterface GigabitEthernet0/0/1\n')
    expect(hl.currentVendor).toBe('huawei')
    expect(out).toContain('\x1b[1;96m[Huawei]\x1b[39;22m')
  })
})
