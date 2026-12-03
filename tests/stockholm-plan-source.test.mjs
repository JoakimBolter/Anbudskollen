import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import test from 'node:test';

registerHooks({ resolve(specifier, context, nextResolve) {
  try { return nextResolve(specifier, context); }
  catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND' && /^\.\.?\//.test(specifier) && !/\.[a-z]+$/i.test(specifier)) return nextResolve(`${specifier}.ts`, context);
    throw error;
  }
} });
const { STOCKHOLM_IT_PLAN_REFERENCE: file, stockholmWorkbookUrl, stockholmViewerUrl, stockholmOriginalLinks } = await import('../lib/data/stockholm-plan-links.ts');
const { stockholmPlanDocument, loadStockholmPlans } = await import('../lib/data/planning-sources.ts');
const { municipalRecordOpportunity } = await import('../lib/data/municipal-opportunities.ts');

test('the supplied Office link resolves only to the official Stockholm IT workbook', () => {
  const viewer = stockholmViewerUrl(file);
  assert.equal(new URL(viewer).searchParams.get('src'), file);
  assert.equal(stockholmWorkbookUrl(viewer), file);
  assert.equal(stockholmWorkbookUrl(file), file);
  assert.equal(stockholmOriginalLinks(file).length, 3);
  for (const bad of [
    'https://view.officeapps.live.com/op/view.aspx?src=https%3A%2F%2Fexample.com%2Fplan.xlsx',
    file.replace('https:', 'http:'), file.replace('upphandling.stockholm/', 'upphandling.stockholm.example/'),
    file.replace('--it-och-kommunikation', '--kommunikation'),
  ]) assert.throws(() => stockholmWorkbookUrl(bad));
});

test('discovery deduplicates direct and viewing links, follows the next linked edition and rejects ambiguity', () => {
  const viewer = stockholmViewerUrl(file).replaceAll('&', '&amp;');
  assert.equal(stockholmPlanDocument(`<a href="${file}">Excel</a><a href="${viewer}">Läs planen</a>`), file);
  const next = file.replace('2026--', '2027--');
  assert.equal(stockholmPlanDocument(`<a href="${stockholmViewerUrl(next)}">IT-plan</a>`), next);
  assert.throws(() => stockholmPlanDocument(`<a href="${file}">2026</a><a href="${next}">2027</a>`), /entydig/);
  assert.throws(() => stockholmPlanDocument('<p>Ingen plan är publicerad.</p>'), /entydig/);
});

test('the real linked workbook is imported live with readable provenance and unchanged source semantics', async () => {
  const bytes = await readFile(new URL('./fixtures/stockholm/it-plan-2026.xlsx', import.meta.url));
  const previous = globalThis.fetch, calls = [];
  try {
    globalThis.fetch = async url => {
      calls.push(String(url));
      if (String(url) === 'https://upphandling.stockholm/planerade-upphandlingar/') return new Response(`<a href="${stockholmViewerUrl(file)}">IT och kommunikation</a>`);
      assert.equal(String(url), file, 'The importer downloads from Stockholm, never through Office');
      return new Response(bytes, { headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' } });
    };
    const batch = await loadStockholmPlans();
    assert.equal(batch.source.status, 'ok', batch.source.message);
    assert.equal(batch.source.inspected, 19); assert.equal(batch.items.length, 5);
    assert.equal(calls.length, 2);
    for (const row of batch.items) {
      assert.equal(row.documentUrl, file); assert.equal(row.kind, 'planned');
      assert.equal(row.valueScope, 'estimated'); assert.equal(row.currency, 'SEK');
      assert.equal(row.deadline, undefined); assert.equal(row.buyerId, '');
      assert.equal(row.details.find(detail => detail.label === 'Planens omfattning').value, '2026–2028');
      assert.equal(new Set(row.originalLinks.map(link => link.url)).size, 3);
      assert.ok(row.originalLinks.some(link => link.url === stockholmViewerUrl(file)));
      assert.ok(row.details.some(detail => detail.label === 'Källrad'));
      assert.ok(municipalRecordOpportunity(row), 'The common opportunity guard retains every verified service row');
    }
    const consultants = batch.items.find(row => row.title === 'IT-konsulttjänster');
    assert.equal(consultants.value, 550000000); assert.equal(consultants.plannedAt, '2026-01-01');
    assert.equal(consultants.startsAt, '2027-06-08');
  } finally { globalThis.fetch = previous; }
});
