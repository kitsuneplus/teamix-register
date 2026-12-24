import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'
import pkg from './package.json' with { type: 'json' }

export default defineConfig({
  // GitHub Pagesのようなサブフォルダでも動くよう相対パスにする
  base: './',
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  plugins: [
    react(),
    VitePWA({
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.ts',
      // 営業中に勝手に切り替わらないよう、更新は設定画面から行う
      registerType: 'prompt',
      injectManifest: { globPatterns: ['**/*.{js,css,html,png}'] },
      manifest: {
        name: 'TeaMIX Register',
        short_name: 'TeaMIX',
        description: '同人誌即売会用レジ',
        lang: 'ja',
        display: 'standalone',
        start_url: './',
        scope: './',
        background_color: '#14213D',
        theme_color: '#14213D',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
    }),
  ],
})
