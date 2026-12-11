import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildCatalog } from '../curriculum/catalog.js';
import { normalizeProgram, degreeAudit } from '../curriculum/program.js';
import { resourceAudit } from '../allocation/budget.js';
import { rejects, setup } from './scenario.js';

const schedule = [
  { course: 'MATH-A', term: 1 }, { course: 'PHY-A', term: 1 },
  { course: 'MATH-B', term: 2 }, { course: 'MATE-A', term: 2 },
  { course: 'SIGNAL-A', term: 3 }, { course: 'LAB-B', term: 4 }
];

function staggered(overrides = {}) {
  return {
    title: '错峰试点',
    offerings: schedule,
    batches: [
      { id: 'FALL', entrants: 10 },
      { id: 'SPRING', minEntrants: 4, maxEntrants: 6, offset: 1 }
    ],
    ...overrides
  };
}

function model(id, plan, catalog = buildCatalog()) {
  const normalized = normalizeProgram(plan, catalog);
  return { id, ...normalized };
}

test('single-cohort plans keep the original entrants and offerings contract', () => {
  const plan = normalizeProgram({
    title: '单批次', entrants: 20, offerings: schedule.map(row => ({ ...row }))
  }, buildCatalog());
  assert.equal(plan.entrants, 20);
  assert.equal(plan.batches, undefined);
  assert.equal(degreeAudit(plan, buildCatalog()).cohorts, undefined);
  assert.equal(degreeAudit({ ...plan, id: 'P' }, buildCatalog()).passed, true);
});

test('a staggered cohort may register a floor/maximum interval or a fixed size', () => {
  const catalog = buildCatalog();
  const plan = normalizeProgram(staggered(), catalog);
  assert.equal(plan.entrants, 16);
  assert.deepEqual(plan.batches.map(batch => [batch.id, batch.status]), [
    ['FALL', 'fixed'], ['SPRING', 'pending']
  ]);
  const single = normalizeProgram({
    title: '单批次', entrants: 25, offerings: schedule
  }, catalog);
  assert.equal(single.entrants, 25);
  assert.equal(degreeAudit({ ...single, id: 'P' }, catalog).passed, true);
});

test('each cohort satisfies prerequisites, the 1-6 window and its own term credit cap', () => {
  const catalog = buildCatalog();
  const plan = model('P', staggered());
  const audit = degreeAudit(plan, catalog);
  assert.equal(audit.passed, true);
  assert.deepEqual(audit.cohorts.map(cohort => cohort.semester.map(term => term.credits)), [
    [7, 7, 3, 5, 0, 0],
    [0, 7, 7, 3, 5, 0]
  ]);
  assert.ok(audit.cohorts.every(cohort => cohort.foundationCredits >= 10
    && cohort.practiceCredits >= 5));
});

test('one cohort failing any hard metric fails the whole plan', () => {
  const catalog = buildCatalog();
  const plan = model('P', staggered());
  const crowded = {
    ...plan,
    batches: plan.batches.map(batch => batch.id !== 'SPRING' ? batch : {
      ...batch, offerings: [
        { course: 'MATH-A', term: 1 }, { course: 'PHY-A', term: 1 },
        { course: 'MATH-B', term: 1 }, { course: 'MATE-A', term: 1 },
        { course: 'SIGNAL-A', term: 3 }, { course: 'LAB-B', term: 4 }
      ]
    })
  };
  const audit = degreeAudit(crowded, catalog);
  assert.equal(audit.passed, false);
  const codes = audit.evidence.filter(issue => issue.batch === 'SPRING').map(issue => issue.code);
  assert.equal(codes.includes('TERM_CREDITS'), true);
  assert.equal(codes.includes('PREREQUISITE_ORDER'), true);
  assert.equal(audit.evidence.every(issue => issue.batch === 'SPRING'), true);
});

test('out-of-window schedules are rejected and reported rather than crashing', () => {
  const catalog = buildCatalog();
  accepts();
  function accepts() {
    const plan = normalizeProgram(staggered(), catalog);
    const beyond = { ...plan, batches: plan.batches.map(batch => ({
      ...batch, offerings: [
        { course: 'MATH-A', term: 1 }, { course: 'PHY-A', term: 1 },
        { course: 'MATH-B', term: 2 }, { course: 'MATE-A', term: 2 },
        { course: 'SIGNAL-A', term: 3 }, { course: 'LAB-B', term: 7 }
      ]
    })) };
    const audit = degreeAudit({ ...beyond, id: 'P' }, catalog);
    assert.equal(audit.passed, false);
    assert.ok(audit.evidence.some(issue => issue.code === 'TERM_WINDOW'));
  }
  rejects(() => normalizeProgram({
    title: 'x', offerings: schedule,
    batches: [{ id: 'LATE', entrants: 5, offset: 9 }]
  }, catalog), 'NUMBER');
});

test('shared courses co-locate every cohort by calendar term while specialist labs split', () => {
  const catalog = buildCatalog();
  const presses = model('P', staggered());
  const audit = resourceAudit([{ id: 'P', ...presses }], catalog);
  const math = audit.offerings.filter(row => row.course === 'PHY-A');
  assert.deepEqual(math.map(row => [row.term, row.entries.length, row.entrants]), [[1, 1, 10], [2, 1, 6]]);
  const lab = audit.offerings.filter(row => row.course === 'LAB-B');
  assert.deepEqual(lab.map(row => [row.term, row.entrants, row.sections]), [[4, 10, 1], [5, 6, 1]]);
  assert.equal(audit.budgets.find(row => row.type === 'lab' && row.id === 'advanced' && row.term === 4).hours, 8);
  assert.equal(audit.budgets.find(row => row.type === 'lab' && row.id === 'advanced' && row.term === 5).hours, 8);
});

test('one program merges a dedicated lab only when two cohorts share a term', () => {
  const catalog = buildCatalog();
  const same = normalizeProgram({
    ...staggered(), batches: [
      { id: 'FALL', entrants: 10 },
      { id: 'SPRING', minEntrants: 4, maxEntrants: 6, offset: 0 }
    ]
  }, catalog);
  const audit = resourceAudit([{ id: 'P', ...same }], catalog);
  const lab = audit.offerings.filter(row => row.course === 'LAB-B');
  assert.equal(lab.length, 1);
  assert.deepEqual(lab[0].entries.map(entry => entry.batch), ['FALL', 'SPRING']);
  assert.equal(lab[0].entrants, 16);
  assert.equal(lab[0].sections, Math.ceil(16 / catalog.byId('LAB-B').seats));
  const split = resourceAudit([{ id: 'P', ...normalizeProgram(staggered(), catalog) }], catalog);
  assert.equal(split.offerings.filter(row => row.course === 'LAB-B').length, 2);
});

test('a pending cohort commits its floor and holds the remainder against parallel plans', () => {
  const catalog = buildCatalog();
  const plan = model('P', staggered());
  const audit = resourceAudit([plan], catalog);
  const math = audit.budgets.find(row => row.type === 'teacher' && row.id === 'math' && row.term === 2);
  assert.equal(math.held, undefined);
  assert.equal(math.hours, 13 + 6);
  const roomy = model('Q', {
    ...staggered(), batches: [
      { id: 'FALL', entrants: 10 },
      { id: 'SPRING', minEntrants: 4, maxEntrants: 26, offset: 1 }
    ]
  });
  const held = resourceAudit([roomy], buildCatalog()).budgets
    .find(row => row.type === 'teacher' && row.id === 'math' && row.term === 2);
  assert.ok(held.held > 0);
  assert.equal(held.remaining, held.limit - held.protectedHours - held.hours - held.held);
});

test('a revision of one cohort preserves every other cohort schedule', context => {
  const { store, create } = setup(context);
  create('SPLIT-01', staggered());
  const version = store.plan('SPLIT-01').version;
  store.execute({
    id: 'SPLIT-01', version, request: 'REVISE-1', action: 'revise', data: {
      title: '错峰试点', offerings: schedule,
      batches: [{ id: 'SPRING', minEntrants: 5, maxEntrants: 5 }]
    }
  });
  const batches = store.plan('SPLIT-01').batches;
  assert.deepEqual(batches.map(batch => [batch.id, batch.status, batch.entrants ?? batch.maxEntrants]), [
    ['FALL', 'fixed', 10], ['SPRING', 'pending', 5]
  ]);
  assert.equal(batches[0].offset, 0);
  assert.equal(batches[1].offset, 1);
  assert.equal(store.curriculum('SPLIT-01').cohorts.length, 2);
});

test('capacity is planned at the ceiling and reservation protects the guaranteed floor', context => {
  const { store, create, sign, publish } = setup(context);
  create('SPLIT-01', {
    ...staggered(), batches: [
      { id: 'FALL', entrants: 10 },
      { id: 'SPRING', minEntrants: 4, maxEntrants: 8, offset: 1 }
    ]
  });
  create('OTHER-01', { title: '并行方向', entrants: 12, offerings: schedule });
  const review = store.review('SPLIT-01');
  assert.equal(review.degree.passed, true);
  assert.equal(review.capacity.passed, true);
  sign('SPLIT-01', 'degree');
  sign('SPLIT-01', 'capacity');
  publish('SPLIT-01');
  const term = store.publishedTerm(2, 'all');
  const spring = term.portfolio.find(item => item.id === 'SPLIT-01');
  assert.deepEqual(spring.cohorts.map(item => [item.id, item.entrants]), [['FALL', 10], ['SPRING', 4]]);
  assert.deepEqual(term.pledges.map(item => [item.cohort, item.minimum, item.maximum]), [['SPRING', 4, 8]]);
});

test('spring confirmation freezes the real headcount and refreshes remaining supply', context => {
  const { store, create, sign, publish } = setup(context);
  create('SPLIT-01', staggered());
  sign('SPLIT-01', 'degree');
  sign('SPLIT-01', 'capacity');
  publish('SPLIT-01');
  const before = store.publishedTerm(2, 'all').budgets
    .find(row => row.id === 'math');
  const version = store.plan('SPLIT-01').version;
  const outcome = store.execute({
    id: 'SPLIT-01', version, request: 'CONFIRM-1', action: 'confirm',
    data: { batch: 'SPRING', entrants: 5, note: '春季报到核定' }
  });
  assert.equal(outcome.published, 2);
  assert.deepEqual(store.plan('SPLIT-01').batches.map(batch => [batch.id, batch.status, batch.entrants]), [
    ['FALL', 'fixed', 10], ['SPRING', 'confirmed', 5]
  ]);
  const edition = store.edition('SPLIT-01', 2);
  assert.deepEqual(edition.confirmation, { batch: 'SPRING', entrants: 5, minimum: 4, maximum: 6, note: '春季报到核定' });
  const after = store.publishedTerm(2, 'all').budgets.find(row => row.id === 'math');
  assert.equal(after.committed <= before.committed, true);
  assert.equal(store.publishedTerm(2, 'all').pledges.length, 0);
});

test('confirmation outside the approved interval or of a settled batch is rejected', context => {
  const { store, create, sign, publish, input } = setup(context);
  create('SPLIT-01', staggered());
  sign('SPLIT-01', 'degree');
  sign('SPLIT-01', 'capacity');
  publish('SPLIT-01');
  const current = store.plan('SPLIT-01').version;
  rejects(() => store.execute({
    ...input('SPLIT-01', 'confirm', { batch: 'SPRING', entrants: 9, note: '越界' }),
    version: current
  }), 'BATCH_RANGE', { batch: 'SPRING', minimum: 4, maximum: 6 });
  rejects(() => store.execute({
    ...input('SPLIT-01', 'confirm', { batch: 'FALL', entrants: 10, note: '已定' }),
    version: current
  }), 'BATCH_STATUS', { batch: 'FALL' });
  rejects(() => store.execute({
    ...input('SPLIT-01', 'confirm', { batch: 'MISSING', entrants: 5, note: '未知' }),
    version: current
  }), 'NOT_FOUND', { batch: 'MISSING' });
  assert.deepEqual(store.history('SPLIT-01').map(row => row.edition), [1]);
});

test('draft changes and stale signoffs must be re-reviewed before spring settlement', context => {
  const { store, create, sign, publish, input } = setup(context);
  create('SPLIT-01', staggered());
  sign('SPLIT-01', 'degree');
  sign('SPLIT-01', 'capacity');
  publish('SPLIT-01');
  const revised = store.execute({
    ...input('SPLIT-01', 'revise', {
      title: '错峰试点', offerings: schedule,
      batches: [{ id: 'FALL', entrants: 11 }]
    })
  });
  assert.equal(revised.plan.version, 3);
  rejects(() => store.execute({
    ...input('SPLIT-01', 'confirm', { batch: 'SPRING', entrants: 5, note: '早于发布' }),
    version: revised.plan.version
  }), 'STALE_PUBLICATION');
  assert.deepEqual(store.plan('SPLIT-01').batches.map(batch => [batch.id, batch.entrants ?? batch.maxEntrants]),
    [['FALL', 11], ['SPRING', 6]]);
  assert.equal(store.history('SPLIT-01').length, 1);
});

test('a new effective supply invalidates the old signing basis', context => {
  const { store, create, sign, publish, approve } = setup(context);
  create('SPLIT-01', staggered());
  sign('SPLIT-01', 'degree');
  sign('SPLIT-01', 'capacity');
  create('OTHER-01', { title: '并行方向', entrants: 5, offerings: schedule });
  // A private draft is not effective supply and leaves the signoffs intact.
  assert.equal(store.review('SPLIT-01').signatures.every(item => item.valid), true);
  approve('OTHER-01');
  const afterSupply = store.review('SPLIT-01');
  assert.equal(afterSupply.signatures.every(item => item.valid), false);
  rejects(() => publish('SPLIT-01'), 'SIGNATURE_REQUIRED');
  sign('SPLIT-01', 'degree');
  sign('SPLIT-01', 'capacity');
  publish('SPLIT-01');
  assert.equal(store.publishedTerm(1, 'teacher').portfolio.length, 2);
});

test('publication is checked at the approved ceiling, not only at the floor', context => {
  const { store, create, sign, publish } = setup(context);
  // Floor fits easily, but 40 arrives at the top of the interval and needs a
  // second section of the advanced lab beyond the signed availability.
  create('SPLIT-01', {
    ...staggered(), batches: [
      { id: 'FALL', entrants: 8 },
      { id: 'SPRING', minEntrants: 8, maxEntrants: 40, offset: 1 }
    ]
  });
  const review = store.review('SPLIT-01');
  assert.equal(review.degree.passed, true);
  assert.equal(review.capacity.passed, false);
  assert.ok(review.capacity.evidence.some(issue => issue.pool === 'advanced' && issue.term === 5));
  rejects(() => sign('SPLIT-01', 'capacity'), 'AUDIT_FAILED', { key: 'capacity' });
  rejects(() => publish('SPLIT-01'), 'AUDIT_FAILED');
  assert.deepEqual(store.history('SPLIT-01'), []);
});

test('the held band keeps parallel candidates out until spring settlement', context => {
  const catalog = buildCatalog();
  const wide = model('P', {
    ...staggered(), batches: [
      { id: 'FALL', entrants: 5 },
      { id: 'SPRING', minEntrants: 5, maxEntrants: 26, offset: 1 }
    ]
  });
  const held = resourceAudit([wide], catalog).budgets
    .find(row => row.type === 'teacher' && row.id === 'math' && row.term === 2);
  assert.ok(held.held > 0);
  assert.ok(held.remaining < 0);
  const floorOnly = resourceAudit([model('P', {
    ...staggered(), batches: [
      { id: 'FALL', entrants: 5 },
      { id: 'SPRING', minEntrants: 5, maxEntrants: 5, offset: 1 }
    ]
  })], catalog).budgets.find(row => row.type === 'teacher' && row.id === 'math' && row.term === 2);
  assert.equal(floorOnly.held, undefined);
  assert.ok(floorOnly.remaining > 0);
});

test('settling a cohort at its floor releases the unused hold to later plans', context => {
  const { store, create, sign, publish } = setup(context);
  create('SPLIT-01', {
    ...staggered(), batches: [
      { id: 'FALL', entrants: 5 },
      { id: 'SPRING', minEntrants: 5, maxEntrants: 20, offset: 1 }
    ]
  });
  assert.equal(store.review('SPLIT-01').capacity.passed, true);
  sign('SPLIT-01', 'degree');
  sign('SPLIT-01', 'capacity');
  publish('SPLIT-01');
  const before = store.publishedTerm(5, 'lab').budgets.find(row => row.id === 'advanced');
  assert.ok(before.held > 0);
  const version = store.plan('SPLIT-01').version;
  // Settling at the floor now fits: the draft records the actual headcount and
  // the confirmed edition releases the unused hold to later plans.
  store.execute({
    id: 'SPLIT-01', version, request: 'SETTLE-1', action: 'confirm',
    data: { batch: 'SPRING', entrants: 5, note: '只到保底' }
  });
  const after = store.publishedTerm(5, 'lab').budgets.find(row => row.id === 'advanced');
  assert.equal(after.held, undefined);
  assert.ok(after.remaining >= before.remaining + (before.held ?? 0));
  assert.equal(store.publishedTerm(5, 'lab').pledges.length, 0);
});

test('a settled cohort cannot be confirmed a second time', context => {
  const { store, create, sign, publish, input } = setup(context);
  create('SPLIT-01', staggered());
  sign('SPLIT-01', 'degree');
  sign('SPLIT-01', 'capacity');
  publish('SPLIT-01');
  store.execute({
    id: 'SPLIT-01', version: store.plan('SPLIT-01').version, request: 'SETTLE-1',
    action: 'confirm', data: { batch: 'SPRING', entrants: 5, note: '春季' }
  });
  rejects(() => store.execute(input('SPLIT-01', 'confirm',
    { batch: 'SPRING', entrants: 6, note: '再次' })), 'BATCH_STATUS', { batch: 'SPRING' });
  assert.equal(store.history('SPLIT-01').length, 2);
});

test('explicit removal of one cohort keeps its siblings and the plan total consistent', context => {
  const { store, create, input } = setup(context);
  create('SPLIT-01', { ...staggered(), batches: [
    { id: 'FALL', entrants: 10 },
    { id: 'SPRING', minEntrants: 4, maxEntrants: 6, offset: 1 },
    { id: 'WINTER', minEntrants: 2, maxEntrants: 3, offset: 2 }
  ] });
  const result = store.execute(input('SPLIT-01', 'revise', {
    title: '错峰试点', offerings: schedule,
    batches: [{ id: 'WINTER', remove: true }]
  }));
  assert.equal(result.plan.entrants, 16);
  assert.deepEqual(store.plan('SPLIT-01').batches.map(batch => batch.id), ['FALL', 'SPRING']);
});

test('snapshots and comparisons expose identical cohort data for both builds', context => {
  const { store, create, sign, publish } = setup(context);
  create('SPLIT-01', staggered());
  create('OTHER-01', { title: '并行方向', entrants: 4, offerings: schedule });
  sign('SPLIT-01', 'degree');
  sign('SPLIT-01', 'capacity');
  publish('SPLIT-01');
  sign('OTHER-01', 'degree');
  sign('OTHER-01', 'capacity');
  publish('OTHER-01');
  // The parallel publication invalidates the old basis, so the staggered plan
  // is reviewed and republished before its spring headcount is settled.
  sign('SPLIT-01', 'degree');
  sign('SPLIT-01', 'capacity');
  publish('SPLIT-01');
  store.execute({
    id: 'SPLIT-01', version: store.plan('SPLIT-01').version, request: 'SETTLE-1',
    action: 'confirm', data: { batch: 'SPRING', entrants: 5, note: '春季报到' }
  });
  const delta = store.difference('SPLIT-01', 2, 3);
  assert.deepEqual(delta.cohorts.before.map(cohort => cohort.status), ['fixed', 'pending']);
  assert.deepEqual(delta.cohorts.after.map(cohort => cohort.status), ['fixed', 'confirmed']);
  assert.deepEqual(delta.cohorts.after.map(cohort => cohort.entrants), [10, 5]);
  const frozen = store.edition('SPLIT-01', 3);
  assert.deepEqual(frozen.plan.batches.find(batch => batch.id === 'SPRING').entrants, 5);
  assert.equal(store.edition('SPLIT-01', 2).plan.batches.find(batch => batch.id === 'SPRING').entrants, undefined);
});
