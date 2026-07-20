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
}, { apiBase, token });

try {
  await page.goto(baseUrl, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Extensions' }).click();
  await page.getByRole('heading', { name: 'Built-in Extensions' }).waitFor();

  const calendarCard = page.getByRole('heading', { name: 'Calendar' }).locator('xpath=ancestor::div[contains(@class,"border")][1]');
  const calendarToggle = calendarCard.getByRole('checkbox', { name: 'Calendar' });
  const calendarToggleLabel = calendarCard.locator(
    `label[for="${await calendarToggle.getAttribute('id')}"]`,
  );
  results.calendarInitiallyEnabled = await calendarToggle.isChecked();
  if (!results.calendarInitiallyEnabled) {
    await calendarToggleLabel.click();
    const perm = page.getByRole('dialog', { name: 'Plugin Permissions' });
    await perm.getByRole('button', { name: 'Approve' }).click();
  }
  await page.getByRole('button', { name: 'Close settings' }).click();
  await page.getByRole('button', { name: 'Calendar', exact: true }).waitFor({ state: 'visible' });
  results.calendarEnabledAndVisible = true;

  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Extensions', exact: true }).click();
  const refreshedCalendarCard = page
    .getByRole('heading', { name: 'Calendar' })
    .locator('xpath=ancestor::div[contains(@class,"border")][1]');
  const refreshedToggle = refreshedCalendarCard.getByRole('checkbox', { name: 'Calendar' });
  await refreshedCalendarCard
    .locator(`label[for="${await refreshedToggle.getAttribute('id')}"]`)
    .click();
  await page.getByRole('button', { name: 'Close settings' }).click();
  await page.getByRole('button', { name: 'Calendar', exact: true }).waitFor({ state: 'hidden' });
  results.calendarDisabledAndRemoved = true;

  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Extensions', exact: true }).click();
  const turnOffRestrictedMode = page.getByRole('button', { name: 'Turn off Restricted Mode' });
  if (await turnOffRestrictedMode.isVisible()) {
    await turnOffRestrictedMode.click();
    const safety = page.getByRole('dialog', { name: 'Enable community plugins?' });
    await safety.getByRole('button', { name: 'I understand, enable' }).click();
  }
  await page.getByRole('heading', { name: 'Community Plugins' }).waitFor();
  await page.waitForFunction(() => !document.body.textContent?.includes('Enable community plugins first'));
  results.communityModeEnabled = true;

  await page.getByRole('button', { name: 'Expand Dogfood Failure Plugin' }).click();
  await page.getByRole('button', { name: 'Approve Permissions' }).click();
  const failurePerm = page.getByRole('dialog', { name: 'Plugin Permissions' });
  await failurePerm.getByRole('button', { name: 'Approve' }).click();
  const alert = page.getByRole('alert');
  await alert.waitFor({ state: 'visible' });
  results.failureAlert = (await alert.innerText()).trim();
  results.failureContained = /failed|error|onUnload|must have/i.test(results.failureAlert);

  const pluginList = await page.evaluate(async ({ apiBase, token }) => {
    const r = await fetch(`${apiBase}/plugins`, { headers: { Authorization: `Bearer ${token}` } });
    return r.json();
  }, { apiBase, token });
  const commands = await page.evaluate(async ({ apiBase, token }) => {
    const r = await fetch(`${apiBase}/plugins/commands`, { headers: { Authorization: `Bearer ${token}` } });
    return r.json();
  }, { apiBase, token });
  const failed = pluginList.find((p) => p.id === 'dogfood-failure');
  results.failedPluginEnabled = failed?.enabled ?? null;
  results.failedRegistrationCleaned = !commands.some((c) => c.id.includes('must-be-cleaned'));
  results.passed = results.calendarEnabledAndVisible && results.calendarDisabledAndRemoved && results.communityModeEnabled && results.failureContained && results.failedPluginEnabled === false && results.failedRegistrationCleaned;

  await page.screenshot({ path: `${outDir}/plugin-failure-contained.png`, fullPage: true });
} catch (error) {
  results.passed = false;
  results.error = error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error);
  await page.screenshot({ path: `${outDir}/plugin-script-failure.png`, fullPage: true }).catch(() => {});
} finally {
  await fs.writeFile(`${outDir}/plugin-browser-results.json`, JSON.stringify(results, null, 2) + '\n');
  await browser.close();
}

if (!results.passed) process.exitCode = 1;
