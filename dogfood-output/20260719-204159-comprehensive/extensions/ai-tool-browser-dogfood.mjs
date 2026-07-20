import { chromium } from '@playwright/test';
import fs from 'node:fs';

const baseUrl = 'http://127.0.0.1:4178';
const apiBase = 'http://127.0.0.1:4184/api';
const token = 'dogfood-comprehensive-token';
const outDir = 'dogfood-output/20260719-204159-comprehensive/extensions';
const results = { consoleErrors: [], pageErrors: [], failedResponses: [] };
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await context.newPage();
await page.addInitScript(({ apiBase, token }) => {
  localStorage.setItem('junban.remoteApiUrl', apiBase);
  localStorage.setItem('junban.remoteApiToken', token);
}, { apiBase, token });
page.on('console', (msg) => { if (msg.type() === 'error') results.consoleErrors.push(msg.text()); });
page.on('pageerror', (error) => results.pageErrors.push(error.message));
page.on('response', (response) => { if (response.status() >= 400) results.failedResponses.push({ status: response.status(), url: response.url() }); });

try {
  await page.goto(baseUrl, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'AI Chat', exact: true }).click();
  const input = page.getByPlaceholder('Ask anything...');
  await input.fill('Create exactly one task titled Dogfood AI tool task');
  await page.getByRole('button', { name: 'Send message' }).click();
  await page.getByText('Created task through configured AI tool calling.', { exact: true }).waitFor({ timeout: 30000 });
  results.assistantConfirmed = true;
  results.toolResultVisible = await page.getByText(/create_task|Task created/i).first().isVisible().catch(() => false);
  const taskResponse = await page.request.get(`${apiBase}/tasks`, { headers: { Authorization: `Bearer ${token}` } });
  const tasksPayload = await taskResponse.json();
  const tasks = Array.isArray(tasksPayload) ? tasksPayload : (tasksPayload.tasks ?? []);
  results.createdTaskMatches = tasks.filter((task) => task.title === 'Dogfood AI tool task').length;
  results.noUnexpectedBrowserErrors = results.consoleErrors.length === 0 && results.pageErrors.length === 0 && results.failedResponses.length === 0;
  results.passed = results.assistantConfirmed && results.createdTaskMatches === 1 && results.noUnexpectedBrowserErrors;
  await page.screenshot({ path: `${outDir}/ai-tool-success.png`, fullPage: true });
} catch (error) {
  results.passed = false;
  results.error = error instanceof Error ? error.stack : String(error);
  await page.screenshot({ path: `${outDir}/ai-tool-failure.png`, fullPage: true }).catch(() => {});
} finally {
  fs.writeFileSync(`${outDir}/ai-tool-browser-results.json`, JSON.stringify(results, null, 2));
  await browser.close();
}
if (!results.passed) process.exitCode = 1;
