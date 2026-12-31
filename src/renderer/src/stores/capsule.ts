import { defineStore } from 'pinia'

export interface CapsuleItem {
  id: 'capture' | 'console'
  label: string
  hint: string
}

interface CapsuleState {
  items: CapsuleItem[]
}

/** 右下角胶囊：收纳最小化的抓包与控制台窗口，点击即可还原 */
export const useCapsuleStore = defineStore('capsule', {
  state: (): CapsuleState => ({ items: [] }),
  getters: {
    has: (state) => (id: CapsuleItem['id']): boolean => state.items.some((item) => item.id === id)
  },
  actions: {
    upsert(item: CapsuleItem): void {
      const hit = this.items.find((x) => x.id === item.id)
      if (hit) {
        hit.label = item.label
        hit.hint = item.hint
      } else {
        this.items.push({ ...item })
      }
    },
    remove(id: CapsuleItem['id']): void {
      this.items = this.items.filter((item) => item.id !== id)
    },
    clear(): void {
      this.items = []
    }
  }
})
