import { resolve } from 'path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// Workspace packages ship TypeScript sources; bundle them into the app
// instead of externalizing (external resolution would fail at runtime).
const WORKSPACE_PACKAGES = [
  '@agent-switch/adapter-antigravity',
  '@agent-switch/adapter-claude-code',
  '@agent-switch/adapter-codex',
  '@agent-switch/adapter-common',
  '@agent-switch/adapter-deepseek-harness',
  '@agent-switch/adapter-kimi-code',
  '@agent-switch/adapter-zcode',
  '@agent-switch/conversation',
  '@agent-switch/core',
  '@agent-switch/database',
  '@agent-switch/file-monitor',
  '@agent-switch/git-service',
  '@agent-switch/shared'
]

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin({ exclude: WORKSPACE_PACKAGES })]
  },
  preload: {
    // sandboxed preloads cannot require external packages at runtime —
    // bundle everything the preload imports
    plugins: [
      externalizeDepsPlugin({ exclude: [...WORKSPACE_PACKAGES, '@electron-toolkit/preload'] })
    ]
  },
  renderer: {
    resolve: {
      alias: {
        '@renderer': resolve('src/renderer/src')
      }
    },
    plugins: [react(), tailwindcss()]
  }
})
