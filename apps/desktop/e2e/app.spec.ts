/**
 * End-to-end flow over the real Electron app (guide §16.3, condensed):
 * launch → create project → edit context → create task → close →
 * relaunch → verify persistence.
 *
 * The app is launched with AGENT_SWITCH_E2E_DIR pointing at a throwaway userData
 * dir so tests never touch real data. The production bundle (out/) is used
 * (electron-vite build runs first via `pnpm e2e`).
 */

import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { _electron as electron } from 'playwright'
import { mkdtempSync, mkdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let app: ElectronApplication
let page: Page
let projectDir: string
let userDataDir: string

test.beforeAll(async () => {
  projectDir = mkdtempSync(join(tmpdir(), 'as-e2e-proj-'))
  mkdirSync(projectDir, { recursive: true })
  userDataDir = mkdtempSync(join(tmpdir(), 'as-e2e-user-'))
  app = await electron.launch({
    args: ['.'],
    env: { ...process.env, AGENT_SWITCH_E2E_DIR: userDataDir, NODE_ENV: 'production' }
  })
  page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
})

test.afterAll(async () => {
  await app?.close()
})

async function createProjectViaUi(): Promise<void> {
  await page.locator('aside').getByRole('button', { name: '项目笔记' }).click()
  await page.getByRole('button', { name: /文件夹管理/ }).click()
  await page.getByPlaceholder('项目名称').fill('E2E Demo')
  await page.getByPlaceholder('文件夹位置').fill(projectDir)
  await page.getByRole('button', { name: '添加文件夹', exact: true }).last().click()
  await expect(page.getByRole('heading', { name: '项目笔记' })).toBeVisible()
  await expect(page.locator('header select')).toBeVisible()
}

test('launches with the relay home view', async () => {
  await expect(page.getByText('Agent Switch')).toBeVisible()
  const sidebar = page.locator('aside')
  await expect(sidebar.getByRole('button', { name: '接力台' })).toBeVisible()
  await expect(sidebar.getByRole('button', { name: '项目笔记' })).toBeVisible()
  await expect(sidebar.getByRole('button', { name: '我的工具' })).toBeVisible()
  await expect(sidebar.getByRole('button', { name: '设置' })).toBeVisible()
  await expect(page.getByRole('button', { name: '全部聊天' })).toBeVisible()
  await expect(page.getByRole('button', { name: '换个 AI 接着聊' })).toBeVisible()
  const byProject = page.getByRole('button', { name: '按项目', exact: true })
  const byTime = page.getByRole('button', { name: '按时间', exact: true })
  await expect(byProject).toBeVisible()
  await expect(byTime).toBeVisible()
  await byTime.click()
  await byProject.click()

  // Search keeps 按项目 / 按时间 visible and allows live agent filter switching
  await page.getByPlaceholder('搜项目名、对话标题或聊天内容…').fill('demo')
  await page.getByRole('button', { name: '搜索', exact: true }).click()
  await expect(byProject).toBeVisible()
  await expect(byTime).toBeVisible()
  await page.getByRole('button', { name: 'Codex', exact: true }).click()
  await expect(byProject).toBeVisible()
  await page.getByRole('button', { name: '全部', exact: true }).click()
  await page.getByRole('button', { name: '清空搜索' }).click()
})

test('creates a project and scaffolds .agent-switch', async () => {
  await createProjectViaUi()
  const manifest = JSON.parse(
    readFileSync(join(projectDir, '.agent-switch', 'manifest.json'), 'utf8')
  )
  expect(manifest.schemaVersion).toBe(1)
  expect(manifest.projectName).toBe('E2E Demo')
})

test('edits and saves context through the UI', async () => {
  await page.getByRole('button', { name: '简介与进度', exact: true }).click()
  await page.getByRole('button', { name: '项目简介', exact: true }).click()
  const editor = page.locator('textarea')
  await editor.fill('# E2E Overview\n\nEdited by Playwright.')
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await expect(page.getByText('已保存', { exact: true })).toBeVisible()
  const onDisk = readFileSync(join(projectDir, '.agent-switch', 'context', 'overview.md'), 'utf8')
  expect(onDisk).toContain('Edited by Playwright.')
})

test('creates a task and flips its status', async () => {
  await page.getByRole('button', { name: '待办清单', exact: true }).click()
  await page.getByPlaceholder('写下接下来要做的事…').fill('e2e-task-1')
  await page.getByRole('button', { name: '添加', exact: true }).click()
  await expect(page.getByText('e2e-task-1')).toBeVisible()
  await page.locator('main select').selectOption('done')
  await expect(page.locator('main select')).toHaveValue('done')
})

test('persistence across restart', async () => {
  await app.close()
  app = await electron.launch({
    args: ['.'],
    env: { ...process.env, AGENT_SWITCH_E2E_DIR: userDataDir, NODE_ENV: 'production' }
  })
  page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')

  // relay home renders first after relaunch; navigate to 项目笔记
  await page.locator('aside').getByRole('button', { name: '项目笔记' }).click()
  await page.getByRole('button', { name: '待办清单', exact: true }).click()
  await expect(page.getByText('e2e-task-1')).toBeVisible()
  await page.getByRole('button', { name: '简介与进度', exact: true }).click()
  await page.getByRole('button', { name: '项目简介', exact: true }).click()
  await expect(page.locator('textarea')).toHaveValue(/Edited by Playwright/)
})
