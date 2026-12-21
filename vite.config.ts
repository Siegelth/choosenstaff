import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import { defineConfig } from 'vite'

export default defineConfig({
  base: process.env.GITHUB_ACTIONS ? '/choosenstaff/' : '/',
  plugins: [
    react(),
    VitePWA({
      registerType: 'prompt',
      includeAssets: ['favicon.svg', 'staff.svg', 'staff-192.png', 'staff-512.png'],
      manifest: {
        name: '选定之杖 · THE CHOSEN STAFF',
        short_name: '选定之杖',
        lang: 'zh-CN',
        description: '以轮值持有者为中心的行动组织与统计系统。',
        theme_color: '#151718',
        background_color: '#151718',
        display: 'standalone',
        start_url: './',
        icons: [
          { src: 'staff-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'staff-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'staff.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,ico,json,woff,woff2,ttf,otf}'],
      },
    }),
  ],
})
