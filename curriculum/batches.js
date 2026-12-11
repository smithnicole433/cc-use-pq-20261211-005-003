const pendingStates = ['pending', 'provisional', 'proposed', 'guaranteed', 'unconfirmed', 'tobeconfirmed'];
const fixedStates = ['fixed', 'confirmed', 'enrolled', 'reported', 'settled'];
const confirmedStates = ['confirmed', 'enrolled', 'reported', 'settled'];

function pick(source, keys) {
  for (const key of keys) {
    if (source && source[key] !== undefined && source[key] !== null) return source[key];
  }
  return undefined;
}

export const cohortAliases = {
  id: ['id', 'code', 'key', 'batchId', 'label'],
  status: ['status', 'state'],
  entrants: ['entrants', 'size', 'count', 'headcount', 'students',
    'confirmedEntrants', 'actual', 'actualEntrants'],
  minEntrants: ['minEntrants', 'minimum', 'minimumEntrants', 'min', 'floor',
    'minSize', 'lowerBound', 'guaranteed'],
  maxEntrants: ['maxEntrants', 'maximum', 'maximumEntrants', 'max', 'cap',
    'maxSize', 'upperBound', 'plannedMax'],
  offerings: ['offerings', 'schedule', 'courses', 'timetable'],
  offset: ['offset', 'shift', 'entryOffset', 'semesterOffset', 'termOffset'],
  startTerm: ['startTerm', 'entryTerm', 'entrySemester', 'firstTerm']
};

// Only past-tense cohort lists count as intake batches; `cohorts` alone is
// reserved for the read-side audit view so a stale read cannot be posted back.
export const planBatchAliases = ['batches', 'batch', 'cohorts', 'cohort', 'intakes',
  'intake', 'streams', 'admissionBatches', 'enrollmentBatches', 'intakeBatches'];

export const offeringAliases = {
  course: ['course', 'courseId', 'id', 'code'],
  term: ['term', 'semester', 'period', 'calendarTerm']
};

export function hasCohorts(plan) {
  return Array.isArray(plan?.batches) && plan.batches.length > 0;
}

export function cohortsOf(plan) {
  if (hasCohorts(plan)) return plan.batches;
  return [{
    id: undefined, status: 'fixed', entrants: plan.entrants, offerings: plan.offerings
  }];
}

/**
 * Read a batch through the canonical names as well as the aliases accepted by
 * the command API. An explicit status wins; otherwise the headcount shape
 * decides between a fixed size and a floor/maximum interval.
 */
export function cohortSpec(batch = {}) {
  const id = pick(batch, cohortAliases.id);
  const startTerm = pick(batch, cohortAliases.startTerm);
  const offsetValue = pick(batch, cohortAliases.offset);
  const offset = offsetValue !== undefined ? offsetValue
    : startTerm !== undefined ? Number(startTerm) - 1 : 0;
  const entrants = pick(batch, cohortAliases.entrants);
  const minimum = pick(batch, cohortAliases.minEntrants);
  const maximum = pick(batch, cohortAliases.maxEntrants);
  const offerings = pick(batch, cohortAliases.offerings);
  const state = pick(batch, cohortAliases.status);
  let status;
  if (typeof state === 'string') {
    const value = state.toLowerCase().replaceAll(/[\s_-]/g, '');
    if (pendingStates.includes(value)) status = 'pending';
    else if (confirmedStates.includes(value)) status = 'confirmed';
    else if (fixedStates.includes(value)) status = 'fixed';
  }
  if (!status) {
    if (entrants !== undefined) status = 'fixed';
    else if (minimum !== undefined && maximum !== undefined) status = 'pending';
    else status = 'fixed';
  }
  return { id, status, offset, entrants, minEntrants: minimum, maxEntrants: maximum, offerings };
}

export function isPending(batch) {
  return cohortSpec(batch).status === 'pending';
}

/**
 * Planning headcount. A still-unconfirmed staggered cohort is counted at the
 * upper end of its approved interval so a later spring confirmation at the top
 * of the interval can never exceed the supply checked when the edition was
 * signed.
 */
export function cohortEntrants(batch, basis = 'ceil') {
  const spec = cohortSpec(batch);
  if (spec.entrants !== undefined) return spec.entrants;
  if (basis === 'floor' || basis === 'min') return spec.minEntrants;
  return spec.maxEntrants ?? spec.minEntrants;
}

/**
 * Normalize any accepted schedule shape into [{course, term}]:
 *   [{course, term}], [{term, courses:[id]}], { "1": [id], "2": [id] }
 */
export function coerceSchedule(value) {
  if (value === undefined || value === null) return undefined;
  const rows = [];
  const add = (course, term) => rows.push({
    course, term: term !== undefined && term !== null ? Number(term) : undefined
  });
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (entry === null || typeof entry !== 'object') {
        add(entry, undefined);
        continue;
      }
      const nested = pick(entry, ['courses', 'offerings']);
      if (Array.isArray(nested)) {
        const term = pick(entry, offeringAliases.term);
        for (const id of nested) add(typeof id === 'object' ? pick(id, offeringAliases.course) : id, term);
        continue;
      }
      add(pick(entry, offeringAliases.course), pick(entry, offeringAliases.term));
    }
  } else if (typeof value === 'object') {
    for (const [term, courses] of Object.entries(value)) {
      if (Array.isArray(courses)) for (const id of courses) add(id, term);
    }
  }
  return rows;
}

/** The calendar schedule a cohort actually follows. */
export function cohortSchedule(plan, batch) {
  const spec = cohortSpec(batch);
  const explicit = coerceSchedule(spec.offerings);
  if (explicit && explicit.length) return explicit;
  const offset = spec.offset ?? 0;
  return (plan.offerings ?? []).map(row => ({ course: row.course, term: row.term + offset }));
}

/**
 * Planned headcount of a whole program. Confirmed cohorts count at their real
 * size; a still-pending cohort counts at the top of its interval.
 */
export function planEntrants(plan, basis = 'ceil') {
  return cohortsOf(plan).reduce((total, batch) => total + cohortEntrants(batch, basis), 0);
}
