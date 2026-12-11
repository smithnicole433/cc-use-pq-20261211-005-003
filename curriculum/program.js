import { assertFact, fields, identifier, label, number } from './input.js';
import { departmentNames, terms } from './catalog.js';
import {
  coerceSchedule, cohortAliases, cohortSchedule, cohortsOf, cohortSpec, hasCohorts,
  planBatchAliases
} from './batches.js';

const policy = Object.freeze({ foundation: 10, maxCreditsPerTerm: 12, practiceCredits: 5 });
const batchAliases = planBatchAliases;
const cohortKeys = [...new Set(Object.values(cohortAliases).flat()
  .concat(['remove', ...cohortAliases.offset, ...cohortAliases.startTerm]))];
const planKeys = ['title', 'entrants', 'offerings', ...batchAliases];

function firstDefined(entry, names) {
  for (const name of names) if (entry[name] !== undefined) return entry[name];
  return undefined;
}

function normalizeOfferings(offerings, catalog, label = '方案课程') {
  const seen = new Set();
  return offerings.map(entry => {
    assertFact(entry && typeof entry === 'object' && !Array.isArray(entry),
      'FIELDS', label + '字段有误');
    fields(entry, ['course', 'term'], label);
    const course = identifier(entry.course, '课程编号');
    assertFact(!seen.has(course), 'OFFERING_DUPLICATE', '同一批次内课程只能安排一次', { course });
    catalog.byId(course);
    seen.add(course);
    return { course, term: number(entry.term, '学期', 1, 6) };
  }).sort((a, b) => a.term - b.term || a.course.localeCompare(b.course, 'en'));
}

function batchOffset(entry, prior) {
  assertFact([entry.offset, entry.startTerm, entry.entryOffset, entry.shift]
    .filter(value => value !== undefined).length <= 1,
  'BATCH_FIELDS', '批次入学偏移只能登记一种');
  const raw = firstDefined(entry, ['offset', 'entryOffset', 'shift']);
  const startTerm = entry.startTerm;
  const value = raw !== undefined ? raw : startTerm !== undefined ? startTerm - 1 : undefined;
  if (value === undefined) return prior?.offset;
  number(value, '入学偏移', 0, 5);
  return value;
}

const statusAliases = {
  fixed: 'fixed', confirmed: 'fixed', enrolled: 'fixed', reported: 'fixed', settled: 'fixed',
  pending: 'pending', provisional: 'pending', proposed: 'pending', guaranteed: 'pending',
  unconfirmed: 'pending', tobeconfirmed: 'pending'
};

function resolveStatus(merged) {
  if (merged.status !== undefined) {
    assertFact(typeof merged.status === 'string', 'BATCH_STATUS', '批次状态有误', { id: merged.id });
    const value = merged.status.toLowerCase().replaceAll(/[\s_-]/g, '');
    assertFact(statusAliases[value], 'BATCH_STATUS', '批次状态有误',
      { id: merged.id, status: merged.status });
    return statusAliases[value];
  }
  if (merged.entrants !== undefined) return 'fixed';
  if (merged.minEntrants !== undefined && merged.maxEntrants !== undefined) return 'pending';
  assertFact(false, 'BATCH_STATUS', '批次须登记确定人数或保底与拟招上限', { id: merged.id });
}

function mergePrior(batch, priorBatch) {
  if (!priorBatch) return batch;
  const result = { ...batch };
  const prior = cohortSpec(priorBatch);
  const inherit = {
    status: prior.status, entrants: prior.entrants,
    minEntrants: prior.minEntrants, maxEntrants: prior.maxEntrants
  };
  for (const key of ['status', 'entrants', 'minEntrants', 'maxEntrants']) {
    if (result[key] === undefined) result[key] = inherit[key];
  }
  // Partial batch edits never drop a schedule that was registered before.
  if (result.offerings === undefined) result.offerings = priorBatch.offerings;
  if (result.offset === undefined) result.offset = priorBatch.offset;
  return result;
}

function normalizeBatch(entry, priorBatch, catalog) {
  assertFact(entry && typeof entry === 'object' && !Array.isArray(entry)
    && Object.keys(entry).length > 0, 'FIELDS', '招生批次字段有误');
  const unknown = Object.keys(entry).filter(key => !cohortKeys.includes(key));
  assertFact(!unknown.length, 'FIELDS', '招生批次字段有误', { unknown, required: cohortKeys });
  const id = identifier(firstDefined(entry, cohortAliases.id), '批次标识');
  const merged = mergePrior({
    id,
    status: firstDefined(entry, cohortAliases.status),
    offset: batchOffset(entry, priorBatch),
    offerings: firstDefined(entry, cohortAliases.offerings),
    entrants: firstDefined(entry, cohortAliases.entrants),
    minEntrants: firstDefined(entry, cohortAliases.minEntrants),
    maxEntrants: firstDefined(entry, cohortAliases.maxEntrants)
  }, priorBatch);
  let status = resolveStatus(merged);
  // Registering an actual headcount for a pending cohort is the spring
  // confirmation: it must land inside the approved interval and becomes fixed.
  if (status === 'pending' && merged.entrants !== undefined) {
    number(merged.minEntrants, '批次保底人数', 1, 240);
    number(merged.maxEntrants, '批次拟招上限', 1, 240);
    assertFact(merged.entrants >= merged.minEntrants && merged.entrants <= merged.maxEntrants,
      'BATCH_RANGE', '实到人数须落在已批准的保底与拟招上限之内',
      { id, minimum: merged.minEntrants, maximum: merged.maxEntrants });
    status = 'fixed';
    merged.status = 'fixed';
  }

  const row = { id, status };
  if (merged.minEntrants !== undefined || merged.maxEntrants !== undefined) {
    number(merged.minEntrants, '批次保底人数', 1, 240);
    number(merged.maxEntrants, '批次拟招上限', 1, 240);
    assertFact(merged.maxEntrants >= merged.minEntrants, 'BATCH_RANGE',
      '拟招上限不得低于保底人数', { id, min: merged.minEntrants, max: merged.maxEntrants });
    row.minEntrants = merged.minEntrants;
    row.maxEntrants = merged.maxEntrants;
  }
  if (status === 'fixed') {
    // A cohort first entering at offset `k` opens in the (k+1)th term, so a
    // staggered cohort cannot register an entry point outside the 1-6 window.
    number(merged.offset ?? 0, '入学偏移', 0, 4);
    number(merged.entrants, '批次人数', 1, 240);
    row.entrants = merged.entrants;
  } else if (status === 'pending') {
    number(merged.offset ?? 0, '入学偏移', 0, 4);
    assertFact(merged.entrants === undefined, 'BATCH_FIELDS', '待核定批次不能登记确定人数', { id });
    assertFact(row.minEntrants !== undefined && row.maxEntrants !== undefined,
      'BATCH_STATUS', '待核定批次须登记保底人数与拟招上限', { id });
  }
  const schedule = coerceSchedule(merged.offerings);
  if (schedule !== undefined) {
    assertFact(schedule.length >= 1 && schedule.length <= 40,
      'OFFERINGS', '批次须安排 1 至 40 门课程', { id });
    row.offerings = normalizeOfferings(schedule, catalog, '批次课程');
    if (merged.offset !== undefined) row.offset = merged.offset;
  } else {
    row.offset = merged.offset ?? 0;
  }
  return row;
}

function nextBatches(input, prior, catalog) {
  const present = batchAliases.filter(key => input[key] !== undefined);
  if (!present.length) return undefined;
  assertFact(present.length === 1, 'BATCHES', '招生批次字段有误');
  const raw = input[present[0]];
  const list = Array.isArray(raw) ? raw : [raw];
  assertFact(list.length >= 1 && list.length <= 12, 'BATCHES', '方案须登记 1 至 12 个招生批次');
  const priorById = new Map((prior?.batches ?? []).map(batch => [batch.id, batch]));
  const seen = new Set();
  const next = [];
  for (const entry of list) {
    assertFact(entry && typeof entry === 'object' && !Array.isArray(entry),
      'FIELDS', '招生批次字段有误');
    const id = identifier(firstDefined(entry, cohortAliases.id), '批次标识');
    assertFact(!seen.has(id), 'BATCH_DUPLICATE', '批次标识不能重复', { id });
    seen.add(id);
    if (entry.remove === true) continue;
    next.push(normalizeBatch(entry, priorById.get(id), catalog));
  }
  // A revision of one batch must not drop the batches it did not mention,
  // except the explicit `remove` tombstones above.
  const removed = new Set(list.filter(entry => entry && entry.remove === true)
    .map(entry => entry.id ?? entry.code ?? entry.key));
  for (const kept of prior?.batches ?? []) {
    if (!seen.has(kept.id) && !removed.has(kept.id)) next.push(kept);
  }
  assertFact(next.length >= 1, 'BATCHES', '方案须至少保留一个招生批次');
  return next.sort((left, right) => left.id.localeCompare(right.id, 'en'));
}

/** Planned total: a pending cohort counts at its ceiling until it is confirmed. */
function totalEntrants(batches) {
  return batches.reduce((sum, batch) =>
    sum + (batch.status === 'pending' ? batch.maxEntrants : batch.entrants), 0);
}

export function normalizeProgram(input, catalog, prior) {
  assertFact(input && typeof input === 'object' && !Array.isArray(input), 'FIELDS', '方案字段有误');
  const unknown = Object.keys(input).filter(key => !planKeys.includes(key));
  assertFact(!unknown.length, 'FIELDS', '方案字段有误', { unknown, required: planKeys });
  assertFact(input.title !== undefined, 'FIELDS', '方案字段有误', { required: ['title'] });
  const title = label(input.title, '方案名称');
  const hadBatches = hasCohorts(prior);
  let batches = nextBatches(input, hadBatches ? prior : undefined, catalog);
  // A revision without a cohort list keeps the registered cohorts; dropping
  // them is an explicit re-registration, not a side effect of another edit.
  if (!batches && hadBatches) batches = prior.batches;
  if (batches) {
    // Cohorts carried over from the previous candidate may already have been
    // confirmed; their headcount no longer counts against the ceiling.
    batches = batches.map(batch => ({ ...batch, status: batch.entrants !== undefined
      && batch.minEntrants !== undefined ? 'confirmed' : batch.status }));
  }

  if (batches) {
    const template = input.offerings ?? prior?.offerings ?? [];
    assertFact(Array.isArray(template) && template.length <= 40, 'OFFERINGS', '方案课程有误');
    const offerings = template.length ? normalizeOfferings(template, catalog) : [];
    for (const batch of batches) {
      if (batch.offerings) continue;
      assertFact(offerings.length > 0, 'OFFERINGS', '方案须安排 1 至 40 门课程', { batch: batch.id });
      const shift = batch.offset ?? 0;
      for (const row of offerings) number(row.term + shift, '学期', 1, 6);
    }
    const total = totalEntrants(batches);
    assertFact(total <= 1440, 'NUMBER', '批次人数合计超出允许范围', { minimum: 1, maximum: 1440 });
    return { title, entrants: total, offerings, batches };
  }

  assertFact(Array.isArray(input.offerings) && input.offerings.length >= 1 && input.offerings.length <= 40,
    'OFFERINGS', '方案须安排 1 至 40 门课程');
  return {
    title,
    entrants: number(input.entrants, '招生人数', 1, 240),
    offerings: normalizeOfferings(input.offerings, catalog)
  };
}

function requirementIssues(course, term, placement) {
  const issues = [];
  for (const prerequisite of course.requires) {
    const before = placement.get(prerequisite);
    if (before === undefined) issues.push({
      code: 'PREREQUISITE_MISSING', course: course.id, prerequisite, term
    });
    else if (before >= term) issues.push({
      code: 'PREREQUISITE_ORDER', course: course.id, prerequisite, term, prerequisiteTerm: before
    });
  }
  return issues;
}

function auditSchedule(offerings, catalog) {
  const placement = new Map(offerings.map(row => [row.course, row.term]));
  const semester = terms.map(term => ({ term, credits: 0, courses: [] }));
  const evidence = [];
  const foundationDepartments = new Set();
  let foundationCredits = 0;
  let practiceCredits = 0;

  for (const course of catalog.inDependencyOrder()) {
    if (!placement.has(course.id)) continue;
    const term = placement.get(course.id);
    const row = { ...course, term };
    semester[term - 1].credits += course.credits;
    semester[term - 1].courses.push(row);
    evidence.push(...requirementIssues(course, term, placement));
    if (course.kind === 'basis') {
      foundationCredits += course.credits;
      foundationDepartments.add(course.department);
    }
    if (course.kind === 'practice') practiceCredits += course.credits;
  }

  if (foundationCredits < policy.foundation || foundationDepartments.size < 2) evidence.push({
    code: 'FOUNDATION_DEPTH', foundationCredits, required: policy.foundation,
    departments: [...foundationDepartments], requiredDepartments: 2
  });
  if (practiceCredits < policy.practiceCredits) evidence.push({
    code: 'PRACTICE_DEPTH', practiceCredits, required: policy.practiceCredits
  });
  for (const term of semester) if (term.credits > policy.maxCreditsPerTerm) evidence.push({
    code: 'TERM_CREDITS', term: term.term, credits: term.credits, max: policy.maxCreditsPerTerm
  });

  return {
    semester,
    foundationCredits,
    practiceCredits,
    foundations: [...foundationDepartments].map(key => departmentNames[key]),
    evidence,
    passed: evidence.length === 0
  };
}

function auditCohort(plan, batch, catalog) {
  const spec = cohortSpec(batch);
  const raw = cohortSchedule(plan, batch);
  const outside = raw.filter(row => !Number.isSafeInteger(row.term) || row.term < 1 || row.term > 6);
  const schedule = raw.filter(row => Number.isSafeInteger(row.term) && row.term >= 1 && row.term <= 6)
    .map(row => ({ course: row.course, term: row.term }));
  const found = auditSchedule(schedule, catalog);
  const windowIssues = outside.map(row => ({
    code: 'TERM_WINDOW', course: row.course, term: row.term, minimum: 1, maximum: 6
  }));
  const evidence = schedule.length || windowIssues.length
    ? [...windowIssues, ...found.evidence] : [{ code: 'OFFERINGS' }];
  return {
    id: spec.id,
    status: spec.status,
    pending: spec.status === 'pending',
    offset: spec.offset ?? 0,
    entrants: spec.entrants,
    minEntrants: spec.minEntrants,
    maxEntrants: spec.maxEntrants,
    ...found,
    evidence: evidence.map(issue => ({ ...issue, batch: spec.id })),
    passed: schedule.length > 0 && found.passed && windowIssues.length === 0
  };
}

function cohortAudit(plan, catalog) {
  const cohorts = cohortsOf(plan).map(batch => auditCohort(plan, batch, catalog));
  const credits = key => cohorts.length ? Math.min(...cohorts.map(audit => audit[key])) : 0;
  return {
    cohorts,
    semester: cohorts[0]?.semester ?? terms.map(term => ({ term, credits: 0, courses: [] })),
    foundationCredits: credits('foundationCredits'),
    practiceCredits: credits('practiceCredits'),
    foundations: cohorts[0]?.foundations ?? [],
    evidence: cohorts.flatMap(audit => audit.evidence),
    passed: cohorts.length > 0 && cohorts.every(audit => audit.passed)
  };
}

export function degreeAudit(program, catalog) {
  if (hasCohorts(program)) return cohortAudit(program, catalog);
  return auditSchedule(program.offerings, catalog);
}
