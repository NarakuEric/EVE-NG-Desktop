import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import vue from '@vitejs/plugin-vue'
import { resolve } from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(__filename)
const { getBuildMeta, getUpdateSource, getIdentity } = require('./build-meta.cjs')

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    define: {
      __UPDATE_CONFIG__: JSON.stringify(getUpdateSource()),
      __BUILD_META__: JSON.stringify(getBuildMeta())
    },
    resolve: {
      alias: {
        '@shared': resolve(__dirname, 'src/shared')
      }
    },
    build: {
      rollupOptions: {
        input: resolve(__dirname, 'src/main/index.ts')
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: {
        '@shared': resolve(__dirname, 'src/shared')
      }
    },
    build: {
      rollupOptions: {
        input: resolve(__dirname, 'src/preload/index.ts')
      }
    }
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    resolve: {
      alias: {
        '@': resolve(__dirname, 'src/renderer/src'),
        '@shared': resolve(__dirname, 'src/shared')
      }
    },
    plugins: [vue()],
    define: {
      __BUILD_META__: JSON.stringify(getBuildMeta()),
      __AUTHOR_INFO__: JSON.stringify(getIdentity())
    },
    css: {
      preprocessorOptions: {
        scss: { api: 'modern-compiler' }
      }
    },
    build: {
      target: 'es2022',
      rollupOptions: {
        input: resolve(__dirname, 'src/renderer/index.html')
      }
    },
    server: {
      port: 5175
    }
  }
})
