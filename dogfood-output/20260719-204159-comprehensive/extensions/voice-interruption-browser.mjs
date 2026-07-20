import { chromium } from '@playwright/test';
import fs from 'node:fs/promises';

const outDir = 'dogfood-output/20260719-204159-comprehensive/extensions';
const baseUrl = 'http://127.0.0.1:4178';
const apiBase = 'http://127.0.0.1:4184/api';
const token = 'dogfood-comprehensive-token';
const results = {};
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await context.newPage();
await page.addInitScript(({ apiBase, token }) => {
  localStorage.setItem('junban.remoteApiUrl', apiBase);
  localStorage.setItem('junban.remoteApiToken', token);
  class ControllableSpeechRecognition {
    constructor() { window.__dogfoodRecognition = this; }
    start() {}
    stop() { window.__dogfoodRecognitionStopCalls = (window.__dogfoodRecognitionStopCalls ?? 0) + 1; }
    emit(text) {
      this.onresult?.({ results: [[{ transcript: text }]] });
    }
  }
  Object.defineProperty(window, 'SpeechRecognition', { configurable: true, value: ControllableSpeechRecognition });
  Object.defineProperty(window, 'webkitSpeechRecognition', { configurable: true, value: ControllableSpeechRecognition });
}, { apiBase, token });
try {
  await page.goto(baseUrl, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'AI Chat', exact: true }).click();
  const input = page.getByPlaceholder('Ask anything...');
  const voice = page.getByTitle('Voice input (push to talk)');
  await voice.click();
  results.enteredListeningState = await page.getByTitle('Stop listening').isVisible();
  await page.getByTitle('Stop listening').click();
  results.returnedToIdle = await page.getByTitle('Voice input (push to talk)').isVisible();
  results.stopCalled = (await page.evaluate(() => window.__dogfoodRecognitionStopCalls ?? 0)) > 0;
  await page.evaluate(() => window.__dogfoodRecognition.emit('transcript after explicit stop'));
  await page.waitForTimeout(500);
  results.inputAfterStop = await input.inputValue();
  results.lateTranscriptInserted = results.inputAfterStop.includes('transcript after explicit stop');
  results.lateTranscriptSent = (await page.getByText('transcript after explicit stop', { exact: true }).count()) > 0;
  results.stopCallsAfterLateResult = await page.evaluate(() => window.__dogfoodRecognitionStopCalls ?? 0);
  results.interruptionBroken = results.enteredListeningState && results.returnedToIdle && !results.stopCalled && (results.lateTranscriptInserted || results.lateTranscriptSent);
  await page.screenshot({ path: `${outDir}/voice-interruption-late-transcript.png`, fullPage: true });
  results.passed = results.interruptionBroken;
} catch (error) {
  results.error = error instanceof Error ? error.stack : String(error);
  results.passed = false;
} finally {
  await fs.writeFile(`${outDir}/voice-interruption-results.json`, JSON.stringify(results, null, 2) + '\n');
  await browser.close();
}
if (!results.passed) process.exitCode = 1;
