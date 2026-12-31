import { defineStore } from 'pinia'
import { normalizeHighlightMode, type TermHighlightMode } from '@shared/term-highlight'

export type ThemeId = 'light' | 'dark' | 'ocean' | 'warm'
export type UiFontId = 'system' | 'yahei' | 'noto' | 'dengxian' | 'song'
export type MonoFontId = 'jetbrains' | 'cascadia' | 'consolas' | 'fira' | 'courier'

export interface ThemeMeta {
  id: ThemeId
  label: string
  hint: string
  dark: boolean
  swatch: [string, string, string]
}

export const THEMES: ThemeMeta[] = [
  { id: 'light', label: '极简白', hint: '清爽浅色', dark: false, swatch: ['#f2f5fa', '#ffffff', '#3b6cf6'] },
  { id: 'dark', label: '深空黑', hint: '暗色护眼', dark: true, swatch: ['#0a1220', '#15223a', '#6a93ff'] },
  { id: 'ocean', label: '海盐', hint: '青绿浅色', dark: false, swatch: ['#eef4f6', '#ffffff', '#0f8b8d'] },
  { id: 'warm', label: '暖砂', hint: '暖棕浅色', dark: false, swatch: ['#f6f1e9', '#fffdf9', '#b45309'] }
]

export interface FontMeta<T extends string> {
  id: T
  label: string
  stack: string
}

export const UI_FONTS: FontMeta<UiFontId>[] = [
  {
    id: 'system',
    label: '系统默认（Segoe UI / 苹方 / 雅黑）',
    stack:
      "'Segoe UI Variable', 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans SC', system-ui, -apple-system, sans-serif"
  },
  {
    id: 'yahei',
    label: '微软雅黑 Microsoft YaHei',
    stack: "'Microsoft YaHei UI', 'Microsoft YaHei', 'PingFang SC', 'Noto Sans SC', sans-serif"
  },
  {
    id: 'noto',
    label: '思源黑体 Noto Sans SC',
    stack: "'Noto Sans SC', 'Source Han Sans SC', 'Microsoft YaHei', 'PingFang SC', sans-serif"
  },
  {
    id: 'dengxian',
    label: '等线 DengXian',
    stack: "'DengXian', 'Microsoft YaHei', 'PingFang SC', sans-serif"
  },
  {
    id: 'song',
    label: '宋体 SimSun',
    stack: "'SimSun', 'Songti SC', 'Noto Serif SC', serif"
  }
]

export const MONO_FONTS: FontMeta<MonoFontId>[] = [
  {
    id: 'jetbrains',
    label: 'JetBrains Mono',
    stack: "'JetBrains Mono', 'Cascadia Code', Consolas, 'Courier New', monospace"
  },
  {
    id: 'cascadia',
    label: 'Cascadia Code',
    stack: "'Cascadia Code', 'JetBrains Mono', Consolas, 'Courier New', monospace"
  },
  {
    id: 'consolas',
    label: 'Consolas',
    stack: "Consolas, 'Cascadia Mono', 'Courier New', monospace"
  },
  {
    id: 'fira',
    label: 'Fira Code',
    stack: "'Fira Code', 'JetBrains Mono', Consolas, monospace"
  },
  {
    id: 'courier',
    label: 'Courier New',
    stack: "'Courier New', Consolas, monospace"
  }
]

export const TERM_FONT_SIZES = [12, 13, 14, 15, 16, 18]

export const CONSOLE_MODE_OPTIONS = [
  { value: 'direct', label: 'Direct Console' },
  { value: 'h5-only', label: 'HTML5 Console' }
] as const

export interface AppearanceState {
  theme: ThemeId
  uiFont: UiFontId
  monoFont: MonoFontId
  termFontSize: number
  /** 控制台终端语法高亮：auto 自动识别厂商，off 关闭，或手动指定厂商 */
  termHighlight: TermHighlightMode
}

const STORAGE_KEY = 'eve-desktop.appearance.v1'

const TERMINAL_PALETTES: Record<ThemeId, Record<string, string>> = {
  light: {
    background: '#0b1526',
    foreground: '#d7e1ef',
    cursor: '#5eead4',
    cursorAccent: '#0b1526',
    selectionBackground: 'rgba(94, 234, 212, 0.24)',
    black: '#0b1526',
    red: '#f87171',
    green: '#4ade80',
    yellow: '#fbbf24',
    blue: '#60a5fa',
    magenta: '#c084fc',
    cyan: '#22d3ee',
    white: '#e2e8f0',
    brightBlack: '#64748b',
    brightRed: '#fca5a5',
    brightGreen: '#86efac',
    brightYellow: '#fde68a',
    brightBlue: '#93c5fd',
    brightMagenta: '#d8b4fe',
    brightCyan: '#67e8f9',
    brightWhite: '#f8fafc'
  },
  dark: {
    background: '#070f1c',
    foreground: '#dbe6f7',
    cursor: '#7dd3fc',
    cursorAccent: '#070f1c',
    selectionBackground: 'rgba(125, 211, 252, 0.24)',
    black: '#0b1526',
    red: '#f87171',
    green: '#4ade80',
    yellow: '#fbbf24',
    blue: '#60a5fa',
    magenta: '#c084fc',
    cyan: '#22d3ee',
    white: '#e2e8f0',
    brightBlack: '#64748b',
    brightRed: '#fca5a5',
    brightGreen: '#86efac',
    brightYellow: '#fde68a',
    brightBlue: '#93c5fd',
    brightMagenta: '#d8b4fe',
    brightCyan: '#67e8f9',
    brightWhite: '#f8fafc'
  },
  ocean: {
    background: '#06222a',
    foreground: '#d7ecec',
    cursor: '#67e8f9',
    cursorAccent: '#06222a',
    selectionBackground: 'rgba(103, 232, 249, 0.24)',
    black: '#06222a',
    red: '#fda4af',
    green: '#6ee7b7',
    yellow: '#fde68a',
    blue: '#7dd3fc',
    magenta: '#c4b5fd',
    cyan: '#67e8f9',
    white: '#e6f4f4',
    brightBlack: '#4f7c86',
    brightRed: '#fecdd3',
    brightGreen: '#a7f3d0',
    brightYellow: '#fef3c7',
    brightBlue: '#bae6fd',
    brightMagenta: '#ddd6fe',
    brightCyan: '#a5f3fc',
    brightWhite: '#f0fafa'
  },
  warm: {
    background: '#1c1610',
    foreground: '#efe4d2',
    cursor: '#fbbf24',
    cursorAccent: '#1c1610',
    selectionBackground: 'rgba(251, 191, 36, 0.24)',
    black: '#1c1610',
    red: '#fb923c',
    green: '#a3e635',
    yellow: '#fcd34d',
    blue: '#93c5fd',
    magenta: '#d8b4fe',
    cyan: '#67e8f9',
    white: '#f5ead8',
    brightBlack: '#7a6853',
    brightRed: '#fdba74',
    brightGreen: '#bef264',
    brightYellow: '#fde68a',
    brightBlue: '#bfdbfe',
    brightMagenta: '#e9d5ff',
    brightCyan: '#a5f3fc',
    brightWhite: '#fffaf0'
  }
}

export function terminalThemeFor(theme: ThemeId): Record<string, string> {
  return TERMINAL_PALETTES[theme] ?? TERMINAL_PALETTES.light
}

export function isThemeDark(theme: ThemeId): boolean {
  return theme === 'dark'
}

function normalizeTheme(value: unknown): ThemeId {
  return value === 'dark' || value === 'ocean' || value === 'warm' ? value : 'light'
}

function normalizeUiFont(value: unknown): UiFontId {
  return UI_FONTS.some((item) => item.id === value) ? (value as UiFontId) : 'system'
}

function normalizeMonoFont(value: unknown): MonoFontId {
  return MONO_FONTS.some((item) => item.id === value) ? (value as MonoFontId) : 'jetbrains'
}

function normalizeTermSize(value: unknown): number {
  const size = Number(value)
  return TERM_FONT_SIZES.includes(size) ? size : 13
}

export function readAppearance(): AppearanceState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) {
      return { theme: 'light', uiFont: 'system', monoFont: 'jetbrains', termFontSize: 13, termHighlight: 'auto' }
    }
    const parsed = JSON.parse(raw) as Partial<AppearanceState>
    return {
      theme: normalizeTheme(parsed.theme),
      uiFont: normalizeUiFont(parsed.uiFont),
      monoFont: normalizeMonoFont(parsed.monoFont),
      termFontSize: normalizeTermSize(parsed.termFontSize),
      termHighlight: normalizeHighlightMode(parsed.termHighlight)
    }
  } catch {
    return { theme: 'light', uiFont: 'system', monoFont: 'jetbrains', termFontSize: 13, termHighlight: 'auto' }
  }
}

export function uiFontStack(id: UiFontId): string {
  return (UI_FONTS.find((item) => item.id === id) ?? UI_FONTS[0]).stack
}

export function monoFontStack(id: MonoFontId): string {
  return (MONO_FONTS.find((item) => item.id === id) ?? MONO_FONTS[0]).stack
}

export function applyAppearance(state: AppearanceState): void {
  const root = document.documentElement
  root.dataset.theme = state.theme
  root.classList.toggle('dark', isThemeDark(state.theme))
  root.style.colorScheme = isThemeDark(state.theme) ? 'dark' : 'light'
  root.style.setProperty('--font-sans', uiFontStack(state.uiFont))
  root.style.setProperty('--font-mono', monoFontStack(state.monoFont))
  root.style.setProperty('--term-size', `${state.termFontSize}px`)
}

/** 在挂载 Vue 之前先套用一次外观，避免首屏闪烁 */
export function initAppearance(): void {
  applyAppearance(readAppearance())
}

interface StoreState extends AppearanceState {}

export const useAppearanceStore = defineStore('appearance', {
  state: (): StoreState => readAppearance(),
  getters: {
    isDark: (state): boolean => isThemeDark(state.theme),
    monoStack: (state): string => monoFontStack(state.monoFont),
    terminalTheme: (state): Record<string, string> => terminalThemeFor(state.theme)
  },
  actions: {
    persist(): void {
      const snapshot: AppearanceState = {
        theme: this.theme,
        uiFont: this.uiFont,
        monoFont: this.monoFont,
        termFontSize: this.termFontSize,
        termHighlight: this.termHighlight
      }
      applyAppearance(snapshot)
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot))
      } catch {
        /* 存储不可用时仅本次会话生效 */
      }
    },
    setTheme(theme: ThemeId): void {
      this.theme = normalizeTheme(theme)
      this.persist()
    },
    setUiFont(font: UiFontId): void {
      this.uiFont = normalizeUiFont(font)
      this.persist()
    },
    setMonoFont(font: MonoFontId): void {
      this.monoFont = normalizeMonoFont(font)
      this.persist()
    },
    setTermFontSize(size: number): void {
      this.termFontSize = normalizeTermSize(size)
      this.persist()
    },
    setTermHighlight(mode: TermHighlightMode): void {
      this.termHighlight = normalizeHighlightMode(mode)
      this.persist()
    }
  }
})
