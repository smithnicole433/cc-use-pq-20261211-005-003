import { cohortsOf, cohortSpec, hasCohorts } from '../curriculum/batches.js';
import { capacityChanges } from '../allocation/budget.js';

function placementMap(snapshot) {
  const plan = snapshot.plan;
  if (!hasCohorts(plan)) {
    return new Map(plan.offerings.map(item => [item.course, item.term]));
  }
  const rows = [];
  for (const batch of cohortsOf(plan)) {
    const spec = cohortSpec(batch);
    const schedule = Array.isArray(batch.offerings) && batch.offerings.length
      ? batch.offerings
      : plan.offerings.map(item => ({ course: item.course, term: item.term + (spec.offset ?? 0) }));
    for (const item of schedule) rows.push([spec.id + '/' + item.course, item.term]);
  }
  return new Map(rows);
}

function cohortView(snapshot) {
  const plan = snapshot.plan;
  if (!hasCohorts(plan)) return undefined;
  return cohortsOf(plan).map(batch => {
    const spec = cohortSpec(batch);
    return {
      id: spec.id, status: spec.status, offset: spec.offset ?? 0,
      entrants: spec.entrants ?? null,
      minEntrants: spec.minEntrants ?? null, maxEntrants: spec.maxEntrants ?? null
    };
  });
}

export function compareEditions(before, after) {
  const earlier = placementMap(before);
  const later = placementMap(after);
  const courses = [...new Set([...earlier.keys(), ...later.keys()])].sort();
  const delta = {
    from: before.plan.edition, to: after.plan.edition,
    entrants: { before: before.plan.entrants, after: after.plan.entrants },
    foundation: { before: before.audit.degree.foundationCredits, after: after.audit.degree.foundationCredits },
    offerings: courses.flatMap(course => {
      const previous = earlier.get(course) ?? null;
      const next = later.get(course) ?? null;
      return previous === next ? [] : [{ course, before: previous, after: next }];
    }),
    resources: capacityChanges(before.audit.capacity, after.audit.capacity),
    portfolios: [before.audit.comparableEditions, after.audit.comparableEditions]
  };
  const left = cohortView(before);
  const right = cohortView(after);
  if (left || right) delta.cohorts = { before: left ?? [], after: right ?? [] };
  return delta;
}
