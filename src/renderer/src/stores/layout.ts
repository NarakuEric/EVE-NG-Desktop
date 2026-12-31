import { defineStore } from 'pinia'

/** topology = 拓扑（拖动节点/网络直接写回 EVE）；pictures = 逻辑拓扑图片（本地导入） */
export type ViewMode = 'topology' | 'pictures'

const MODE_KEY = 'eve-desktop.viewMode'
/** 旧版本的本地布局缓存键：拖动改为写回 EVE 后不再使用，启动时顺手清理 */
const LEGACY_LAYOUT_KEY = 'eve-desktop.layouts.v1'

interface LayoutState {
  mode: ViewMode
}

export const useLayoutStore = defineStore('layout', {
  state: (): LayoutState => {
    let mode: ViewMode = 'topology'
    try {
      // 旧版本保存过 physical / local / logical，统一迁移到合并后的拓扑视图
      if (localStorage.getItem(MODE_KEY) === 'pictures') mode = 'pictures'
      localStorage.removeItem(LEGACY_LAYOUT_KEY)
    } catch {
      mode = 'topology'
    }
    return { mode }
  },
  actions: {
    setMode(mode: ViewMode): void {
      this.mode = mode
      try {
        localStorage.setItem(MODE_KEY, mode)
      } catch {
        /* 忽略 */
      }
    }
  }
})
