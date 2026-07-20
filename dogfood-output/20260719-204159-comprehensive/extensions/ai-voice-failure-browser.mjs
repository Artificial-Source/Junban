import { chromium } from '@playwright/test';
import fs from 'node:fs/promises';
const outDir = 'dogfood-output/20260719-204159-comprehensive/extensions';
const baseUrl = 'http://127.0.0.1:4178';
const apiBase = 'http://127.0.0.1:4184/api';
const token = 'dogfood-comprehensive-token';
const results = { consoleErrors: [], pageErrors: [] };
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, permissions: [] });
const page = await context.newPage();
page.on('console', (m) => { if (m.type() === 'error') results.consoleErrors.push(m.text()); });
page.on('pageerror', (e) => results.pageErrors.push(e.message));
await page.addInitScript(({ apiBase, token }) => {
  localStorage.setItem('junban.remoteApiUrl', apiBase);
  localStorage.setItem('junban.remoteApiToken', token);
  if (navigator.mediaDevices) {
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      configurable: true,
      value: async () => { throw new DOMException('Permission denied by dogfood harness', 'NotAllowedError'); },
    });
  }
  class DeniedSpeechRecognition {
    start() { queueMicrotask(() => this.onerror?.({ error: 'not-allowed' })); }
    stop() {}
  }
  Object.defineProperty(window, 'SpeechRecognition', { configurable: true, value: DeniedSpeechRecognition });
  Object.defineProperty(window, 'webkitSpeechRecognition', { configurable: true, value: DeniedSpeechRecognition });
}, { apiBase, token });
try {
  await page.goto(baseUrl, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'AI Chat', exact: true }).click();
  const input = page.getByPlaceholder('Ask anything...');
  await input.fill('Reply with an outage check');
  await page.getByRole('button', { name: 'Send message' }).click();
  await page.getByText('Connection error.', { exact: true }).waitFor({ timeout: 30000 });
  results.aiOutageShowsConnectionError = true;
  results.aiOutageOffersRetry = await page.getByRole('button', { name: 'Retry' }).isVisible();

  const beforeTasks = await page.request.get(`${apiBase}/tasks`, { headers: { Authorization: `Bearer ${token}` } });
  results.aiToolTaskCountAfterOutage = (await beforeTasks.json()).filter((t) => t.title === 'Dogfood AI tool task').length;
  results.aiOutageCreatedNoDuplicate = results.aiToolTaskCountAfterOutage <= 1;

  const voiceButton = page.getByTitle('Voice input (push to talk)');
  results.voiceControlInitiallyVisible = await voiceButton.isVisible();
  await voiceButton.click();
  await page.waitForTimeout(2000);
  results.voiceControlRecoveredIdle = await page.getByTitle('Voice input (push to talk)').isVisible();
  const alerts = await page.locator('[role="alert"]').allTextContents();
  results.voiceFailureFeedback = alerts.filter((text) => !text.includes('Connection error'));
  results.voiceDeniedPermissionIsSilent = results.voiceControlRecoveredIdle && results.voiceFailureFeedback.length === 0;
  await page.screenshot({ path: `${outDir}/ai-outage-voice-denied.png`, fullPage: true });
  results.passed = results.aiOutageShowsConnectionError && results.aiOutageOffersRetry && results.aiOutageCreatedNoDuplicate && results.voiceDeniedPermissionIsSilent;
} catch (error) {
  results.failure = error instanceof Error ? error.stack : String(error);
  await page.screenshot({ path: `${outDir}/ai-outage-voice-failure.png`, fullPage: true }).catch(() => {});
  results.passed = false;
} finally {
  await fs.writeFile(`${outDir}/ai-voice-failure-results.json`, JSON.stringify(results, null, 2) + '\n');
  await browser.close();
}
if (!results.passed) process.exitCode = 1;
