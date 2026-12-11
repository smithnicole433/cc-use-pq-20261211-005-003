import assert from 'node:assert/strict';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { application } from '../server/http.js';
import { Store } from '../editions/store.js';
import { seed } from '../editions/demo.js';
import { build } from './build.js';
import { browserProcess, handset, sample } from './device.js';

async function openTab(page, title) {
  await page.getByRole('button', { name: title, exact: true }).click();
  await page.getByRole('heading', { name: title, exact: true }).first().waitFor();
}

async function sign(page, section) {
  const label = section + '意见';
  await page.getByLabel(label).fill('已核对当前依据');
  await page.getByRole('button', { name: '签署' + section }).click();
  await page.getByText('已保存', { exact: true }).waitFor();
}

function requested(profile, path) {
  return profile.resources.some(entry => entry.path === path);
}

function CLS(profile) {
  return profile.cls;
}

async function scenario(browser, mode) {
  const store = new Store(':memory:', () => new Date('2026-12-11T00:00:00Z'));
  seed(store, 47);
  const server = application(store, resolve('dist'));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const { page, context } = await handset(browser, origin);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto(origin + '/' + mode + '/');
    await page.getByRole('button', { name: /^PILOT-01/ }).waitFor();
    const initial = await sample(page, 'directory-ready');
    assert.equal(initial.scripts.requests, 1);
    assert.equal(initial.data.requests, 1);
    assert.ok(requested(initial, '/api/plans'));
    assert.ok(initial.data.body < 1900);

    await page.getByRole('button', { name: /^PILOT-01/ }).click();
    await page.getByRole('heading', { name: /PILOT-01 · 智能制造/ }).waitFor();
    const overview = await sample(page, 'plan-open');
    assert.equal(overview.scripts.requests, 1);
    assert.equal(overview.data.requests, 2);
    await openTab(page, '培养安排');
    await page.getByText('基础覆盖 14 学分', { exact: false }).waitFor();
    const curriculum = await sample(page, 'curriculum-open');
    assert.ok(requested(curriculum, '/api/plans/PILOT-01/curriculum'));
    assert.ok(!requested(curriculum, '/api/plans/PILOT-01/allocation'));
    if (mode === 'split') {
      assert.ok(curriculum.resources.some(item => /\/curriculum-.*\.js$/.test(item.path)));
      assert.ok(!curriculum.resources.some(item => /\/(allocation|review|history)-.*\.js$/.test(item.path)));
    }

    await page.getByText('修改候选方案').click();
    await page.getByLabel('招生人数', { exact: true }).fill('35');
    await page.getByRole('button', { name: '保存候选' }).click();
    await page.getByText('当前候选 v3 · 35 人').waitFor();
    await openTab(page, '资源占用');
    await page.getByText('存在资源超额').waitFor();
    await page.getByLabel('核对学期').selectOption('4');
    await page.getByText(/综合实验室 .*剩余 -4h/).waitFor();
    const over = await sample(page, 'capacity-failed');

    await openTab(page, '培养安排');
    await page.getByText('修改候选方案').click();
    await page.getByLabel('招生人数', { exact: true }).fill('25');
    await page.getByRole('button', { name: '保存候选' }).click();
    await page.getByText('当前候选 v4 · 25 人').waitFor();
    await openTab(page, '签署发布');
    await sign(page, '培养审阅');
    await openTab(page, '签署发布');
    await sign(page, '资源审阅');
    await openTab(page, '签署发布');
    await page.getByLabel('发布说明').fill('批准核定培养容量');
    await page.getByRole('button', { name: '发布版本' }).click();
    await page.getByText('已发布版本 2', { exact: true }).waitFor();
    await openTab(page, '发布历史');
    await page.getByRole('button', { name: '比较版本' }).click();
    await page.getByRole('heading', { name: '比较版本 1 → 2' }).waitFor();
    await page.getByText('招生 20 → 25 人', { exact: true }).waitFor();
    await page.getByRole('button', { name: '版本 1', exact: true }).click();
    await page.getByRole('heading', { name: '版本 1 · 智能制造试点', exact: true }).waitFor();
    await page.getByText('招生 20 人', { exact: true }).waitFor();
    await page.getByRole('button', { name: '读取候选操作' }).click();
    await page.getByText(/候选 v5.*发布版 2/).waitFor();
    const final = await sample(page, 'edition-comparison');
    assert.ok(requested(final, '/api/plans/PILOT-01/compare'));
    assert.ok(requested(final, '/api/plans/PILOT-01/editions/1'));
    assert.ok(!requested(final, '/api/portfolio'));
    await openTab(page, '生效供给');
    await page.getByLabel('资源类别').selectOption('lab');
    await page.getByLabel('学期').selectOption('4');
    await page.getByText('· 已用 16h · 保留 10h · 余量 4h', { exact: false }).waitFor();
    const supply = await sample(page, 'supply-summary');
    assert.ok(!requested(supply, '/api/portfolio/pool'));
    await page.getByRole('button', { name: '综合实验室', exact: true }).click();
    await page.getByText(/智能制造实验 · 2 个班 · 16h · PILOT-01 25 人/).waitFor();
    const pool = await sample(page, 'supply-attribution');
    assert.ok(requested(pool, '/api/portfolio/pool'));

    // Register a second staggered cohort on the same plan and edit it in place.
    await page.getByRole('button', { name: /^PILOT-01/ }).click();
    await page.getByRole('heading', { name: /PILOT-01 · 智能制造/ }).waitFor();
    await openTab(page, '培养安排');
    await page.getByText('修改候选方案').click();
    await page.getByLabel('登记多批次错峰入学').check();
    await page.getByLabel('批次标识').nth(0).fill('FALL');
    await page.getByLabel('确定人数').first().fill('20');
    await page.getByRole('button', { name: '添加批次' }).click();
    await page.getByLabel('批次标识').nth(1).fill('SPRING');
    await page.getByLabel('批次状态').nth(1).selectOption('pending');
    await page.getByLabel('保底人数').last().fill('2');
    await page.getByLabel('拟招上限').last().fill('4');
    await page.getByLabel('入学偏移').nth(1).fill('2');
    await page.getByRole('button', { name: '保存候选' }).click();
    await page.getByText('当前候选 v6 · 24 人').waitFor();
    await openTab(page, '培养安排');
    await page.getByText('批次 SPRING · 待核定 2–4 人 · 偏移 2 学期').waitFor();
    const cohortCurriculum = await sample(page, 'cohort-curriculum');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

    await openTab(page, '资源占用');
    await page.getByLabel('核对学期').selectOption('6');
    await page.getByText(/PILOT-01\/SPRING 4 人/).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

    await openTab(page, '签署发布');
    await sign(page, '培养审阅');
    await openTab(page, '签署发布');
    await sign(page, '资源审阅');
    await openTab(page, '签署发布');
    await page.getByLabel('发布说明').fill('批准错峰批次');
    await page.getByRole('button', { name: '发布版本' }).click();
    await page.getByText('已发布版本 3', { exact: true }).waitFor();

    // Spring headcount confirmation settles the pending cohort into its interval.
    await openTab(page, '签署发布');
    await page.getByLabel(/实到人数/).fill('3');
    await page.getByLabel('核定说明').fill('春季报到实到 3 人');
    await page.getByRole('button', { name: '核定批次 SPRING' }).click();
    await page.getByText('已发布版本 4', { exact: true }).waitFor();
    await openTab(page, '发布历史');
    await page.getByRole('button', { name: '版本 4', exact: true }).click();
    await page.getByText(/实到核定 SPRING · 3 人/).waitFor();
    await page.getByRole('button', { name: '比较版本' }).click();
    await page.getByText(/批次 SPRING · 2–4 → 3 人/).waitFor();
    const settled = await sample(page, 'cohort-settled');
    assert.ok(CLS(settled) <= 0.05);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.deepEqual(errors, []);
    return {
      profile: [initial, overview, curriculum, over, final, supply, pool, cohortCurriculum, settled],
      editions: store.history('PILOT-01'),
      difference: store.difference('PILOT-01', 1, 2),
      frozen: store.edition('PILOT-01', 1),
      cohorts: {
        curriculum: store.curriculum('PILOT-01'),
        allocation: store.allocation('PILOT-01'),
        history: store.history('PILOT-01'),
        confirmation: store.edition('PILOT-01', 4),
        pending: store.edition('PILOT-01', 3),
        termSix: store.publishedTerm(6, 'all')
      }
    };
  } finally {
    await context.close();
    const closed = once(server, 'close');
    server.close();
    await closed;
    store.close();
  }
}

await build();
const browser = await browserProcess();
try {
  const split = await scenario(browser, 'split');
  const single = await scenario(browser, 'single');
  assert.ok(split.profile[0].scripts.body <= 9500);
  assert.ok(split.profile[0].scripts.body * 1.45 < single.profile[0].scripts.body);
  assert.deepEqual(split.editions, single.editions);
  assert.deepEqual(split.difference, single.difference);
  assert.deepEqual(split.frozen, single.frozen);
  assert.deepEqual(split.cohorts, single.cohorts);
  assert.equal(split.cohorts.confirmation.confirmation.entrants, 3);
  assert.equal(split.cohorts.pending.plan.batches.find(batch => batch.id === 'SPRING').status, 'pending');
  assert.equal(split.cohorts.confirmation.plan.batches.find(batch => batch.id === 'SPRING').status, 'confirmed');
  assert.equal(split.cohorts.termSix.pledges.length, 0);
  console.log(JSON.stringify({
    chromium: browser.version(),
    sameOutcomes: true,
    editions: split.editions,
    profile: { split: split.profile, single: single.profile }
  }, null, 2));
} finally {
  await browser.close();
}
