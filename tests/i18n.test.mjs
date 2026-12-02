import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
const messagesSource = await fs.readFile('extension/src/i18nMessages.js', 'utf8');
const runtimeSource = await fs.readFile('extension/src/i18n.js', 'utf8');
const createRuntime = (browserLanguage, preference) => {
  const sandbox = { chrome: { i18n: { getUILanguage: () => browserLanguage }, storage: { local: { get: async () => ({ 'mca.uiLanguage': preference }) } } } };
  vm.runInNewContext(messagesSource + '\n' + runtimeSource, sandbox);
  return { api: sandbox.MoodliaCorrectorI18n, data: sandbox.MoodliaCorrectorMessages };
};
test('all eight native Chrome catalogs have complete message and placeholder parity', async () => {
  const { data } = createRuntime('en');
  for (const locale of data.locales) {
    const native = JSON.parse(await fs.readFile(`extension/_locales/${locale}/messages.json`, 'utf8'));
    assert.deepEqual(Object.keys(native).sort(), Object.keys(data.catalogs.en).sort());
    for (const [key, entry] of Object.entries(native)) {
      assert.ok(entry.message.trim());
      assert.ok(native.extensionDescription.message.length <= 132);
      for (const match of entry.message.matchAll(/\$(value\d+)\$/g)) assert.ok(entry.placeholders[match[1]]);
      const raw = entry.message.replace(/\$(value\d+)\$/g, (_, placeholder) => entry.placeholders[placeholder].content);
      assert.equal(raw, data.catalogs[locale][key]);
    }
  }
});
test('browser language and saved override select an available interface locale', async () => {
  for (const [language, expected] of [['fr-CA', 'fr'], ['pt-PT', 'pt_BR'], ['pt-BR', 'pt_BR'], ['de-DE', 'de'], ['ca-ES', 'ca'], ['ja-JP', 'en']]) {
    const { api } = createRuntime(language);
    await api.init();
    assert.equal(api.locale, expected);
  }
  const { api } = createRuntime('en-US', 'gl');
  await api.init();
  assert.equal(api.locale, 'gl');
  assert.equal(api.t('Add site'), 'Engadir sitio');
});
test('translation interpolation preserves user text without recursive substitutions or markup processing', async () => {
  const { api } = createRuntime('de');
  await api.init();
  const untrusted = '<img src=x onerror=alert(1)> $2 Curso';
  assert.equal(api.t('Remove $1', [untrusted]), `${untrusted} entfernen`);
  assert.equal(api.message`Quitar ${untrusted}`, `${untrusted} entfernen`);
  assert.equal(api.t('UNRECOGNIZED_TECHNICAL_MESSAGE'), 'UNRECOGNIZED_TECHNICAL_MESSAGE');
});
test('each supported locale translates primary site, grading and provider controls', async () => {
  const { data } = createRuntime('en');
  for (const locale of data.locales) {
    const { api } = createRuntime('en', locale); await api.init();
    for (const source of ['Add site', 'Manage sites', 'Correct with AI', 'For the course', 'For the assignment', 'For this case', 'Advanced AI settings', 'Test connection', 'Interface language']) {
      assert.equal(api.t(source), data.catalogs[locale][data.aliases[source]]);
      if (locale !== 'en') assert.notEqual(api.t(source), source);
    }
  }
});

test('reinjecting the runtime preserves the chosen locale and initialized instance', async () => {
  const sandbox = { chrome: { i18n: { getUILanguage: () => 'en-US' }, storage: { local: { get: async () => ({ 'mca.uiLanguage': 'es' }) } } } };
  vm.runInNewContext(messagesSource + '\n' + runtimeSource, sandbox);
  const original = sandbox.MoodliaCorrectorI18n;
  await original.init();
  vm.runInNewContext(messagesSource + '\n' + runtimeSource, sandbox);
  assert.equal(sandbox.MoodliaCorrectorI18n, original);
  assert.equal(sandbox.MoodliaCorrectorI18n.locale, 'es');
  assert.equal(sandbox.MoodliaCorrectorI18n.t('Add site'), 'Añadir sitio');
});
test('counts use the language plural rules instead of "(s)" forms', async () => {
  const spanish = createRuntime('es');
  await spanish.api.init();
  assert.equal(spanish.api.plural(1, '$1 archivo', '$1 archivos'), '1 archivo');
  assert.equal(spanish.api.plural(13, '$1 incluido', '$1 incluidos'), '13 incluidos');
  const french = createRuntime('fr');
  await french.api.init();
  // French uses the singular for zero and one.
  assert.equal(french.api.plural(0, '$1 archivo', '$1 archivos'), '0 fichier');
  assert.equal(french.api.plural(2, '$1 archivo', '$1 archivos'), '2 fichiers');
  const english = createRuntime('en');
  await english.api.init();
  assert.equal(english.api.plural(1, '$1 página', '$1 páginas'), '1 page');
  assert.equal(english.api.plural(3, '$1 página', '$1 páginas'), '3 pages');
});
