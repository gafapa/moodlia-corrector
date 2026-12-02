// Benchmark fictional text corrections through the packaged extension and local Ollama.
// Usage: node scripts/benchmark-ai.mjs [installed-model]
import assert from 'node:assert/strict';
import path from 'node:path';
import { chromium } from 'playwright';

const model = process.argv[2] || 'qwen3:1.7b';
const baseUrl = 'http://127.0.0.1:11434';
const running = await (await fetch(`${baseUrl}/api/ps`)).json();
assert.ok(running.models?.every(entry => entry.name === model), 'Run only when Ollama has no other models loaded.');
const context = await chromium.launchPersistentContext('', {
  channel: 'chromium', headless: true,
  args: [`--disable-extensions-except=${path.resolve('extension')}`, `--load-extension=${path.resolve('extension')}`],
});
try {
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const extensionId = worker.url().split('/')[2];
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/src/options/options.html`);
  await page.evaluate(config => chrome.runtime.sendMessage({ type: 'mca.setAiRuntimeConfig', config }), { provider: 'ollama', baseUrl, model });
  const results = [];
  for (let index = 0; index < 2; index++) {
    const result = await page.evaluate(async index => {
      const requestId = `fictional-benchmark-${index}`;
      const timer = setTimeout(() => { void chrome.runtime.sendMessage({ type: 'mca.cancelCorrection', requestId }); }, 120000);
      try {
        return await MoodliaCorrectorRuntime.send({ type: 'mca.correctAssignment', requestId, assignmentData: {
          page: { language: 'en' }, assignmentTitle: 'Fictional arithmetic',
          assignmentPrompt: 'Award 10 points if 2 + 2 is correctly calculated, otherwise 0. Give one sentence of feedback.',
          submissionText: '2 + 2 = 4.', maxScore: 10, gradingControls: { grade: true }, rubric: [],
        } });
      } finally { clearTimeout(timer); }
    }, index);
    assert.equal(result.ok, true, result.error);
    assert.ok(Number.isFinite(result.correction.parsed.score) && result.correction.parsed.score >= 0 && result.correction.parsed.score <= 10);
    const loaded = await (await fetch(`${baseUrl}/api/ps`)).json();
    const diagnostics = await page.evaluate(() => chrome.runtime.sendMessage({ type: 'mca.getDiagnostics' }));
    results.push({ run: index + 1, score: result.correction.parsed.score, expectedScore: 10, loadedContext: loaded.models?.find(entry => entry.name === model)?.context_length,
      requests: diagnostics.diagnostics.filter(entry => entry.stage === 'directAi.request.done').map(entry => entry.detail) });
  }
  console.log(JSON.stringify({ date: new Date().toISOString(), model, fictionalDataOnly: true, results }, null, 2));
} finally { await context.close(); }
