import { readFileSync } from 'node:fs'
import { build, normalizePath } from 'vite'

process.env.VITE_STORAGE_API_BASE = '/api/v1'
const icons = [[192, 'android/mipmap-xxxhdpi/ic_launcher.png'], [512, 'icon.png']]
await build({ plugins: [{
  name: 'sync-web-app',
  enforce: 'pre',
  transform(source, id) {
    // HttpStorageAdapter calls this.request(...). Browser fetch requires its Window receiver.
    if (normalizePath(id).endsWith('/src/storage/http.ts')) {
      return 'const fetch = globalThis.fetch.bind(globalThis);\n' + source
    }
  },
  transformIndexHtml: () => [
    { tag: 'base', attrs: { href: '/' }, injectTo: 'head-prepend' },
    { tag: 'meta', attrs: { name: 'storage-api-base', content: '/api/v1' } },
    { tag: 'link', attrs: { rel: 'manifest', href: '/sync.webmanifest', crossorigin: 'use-credentials' } },
  ],
  generateBundle() {
    const entries = icons.map(([size, file]) => {
      const src = 'sync-icon-' + size + '.png'
      this.emitFile({ type: 'asset', fileName: src, source: readFileSync(new URL('../src-tauri/icons/' + file, import.meta.url)) })
      return { src, sizes: size + 'x' + size, type: 'image/png' }
    })
    this.emitFile({ type: 'asset', fileName: 'sync.webmanifest', source: JSON.stringify({
      id: '/', name: '送货单发票识别助手', short_name: '票据助手', lang: 'zh-CN', start_url: '/', scope: '/',
      display: 'standalone', background_color: '#ffffff', theme_color: '#166861', icons: entries,
    }) })
  },
}] })
