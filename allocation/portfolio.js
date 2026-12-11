import { number, select } from '../curriculum/input.js';
import { departmentNames } from '../curriculum/catalog.js';
import { cohortSchedule, cohortSpec, cohortsOf, hasCohorts } from '../curriculum/batches.js';
import { reservations, resourceAudit } from './budget.js';

const modes = ['all', 'teacher', 'lab'];

function termDemand(audit, term, type) {
  return audit.budgets.filter(row => row.term === term
    && (type === 'all' || row.type === type)).map(row => ({
    id: row.id,
    title: row.title,
    type: row.type,
    available: row.available,
    reserved: row.protectedHours,
    committed: row.hours,
    ...(row.held ? { held: row.held } : {}),
    remaining: row.remaining,
    programCount: new Set(row.uses.flatMap(use =>
      use.members.map(member => member.split('/')[0]))).size
  }));
}

function cohortRoster(program, term, departmentFor) {
  return cohortsOf(program).map(batch => {
    const spec = cohortSpec(batch);
    const scheduled = cohortSchedule(program, batch).filter(offering => offering.term === term);
    if (!scheduled.length) return null;
    return {
      id: spec.id ?? null,
      status: spec.status,
      // A pending cohort is shown at its guaranteed floor; the ceiling only
      // appears as the approved upper bound and as held capacity.
      entrants: spec.entrants ?? spec.minEntrants,
      minimum: spec.minEntrants,
      maximum: spec.maxEntrants,
      departments: [...new Set(scheduled.map(item => departmentFor.get(item.course)))]
        .map(id => departmentNames[id])
    };
  }).filter(Boolean);
}

function roster(programs, courses, term) {
  const departmentFor = new Map(courses.map(course => [course.id, course.department]));
  return programs.flatMap(program => {
    const cohorts = cohortRoster(program, term, departmentFor);
    if (!cohorts.length) return [];
    const row = {
      id: program.id,
      title: program.title,
      edition: program.edition,
      entrants: cohorts.reduce((total, cohort) => total + cohort.entrants, 0),
      departments: [...new Set(cohorts.flatMap(cohort => cohort.departments))]
    };
    if (hasCohorts(program)) row.cohorts = cohorts;
    return [row];
  });
}

/** Headcount promises this edition keeps for its own cohorts. */
function pledgeView(programs) {
  return reservations(programs)
    .filter(item => item.pending)
    .map(item => ({
      program: item.program,
      cohort: item.cohort,
      minimum: item.minimum,
      maximum: item.maximum,
      guaranteed: item.guaranteed,
      pending: item.pending
    }));
}

/**
 * Calendar-term supply view.
 *
 * `committed` is the demand already booked by effective editions (fixed
 * cohorts at full size, pending cohorts at their floor). `held` is the extra
 * room that must stay free until the spring headcount is confirmed, so
 * `remaining` is the capacity later candidates may actually use. `pledges`
 * lists the pending cohorts whose floor seats this edition protects.
 */
export function portfolioTerm(programs, catalog, term = 1, type = 'all') {
  number(term, '供给学期', 1, 6);
  select(type, modes, '资源类别');
  const audit = resourceAudit(programs, catalog);
  return {
    term,
    type,
    budgets: termDemand(audit, term, type),
    portfolio: roster(programs, catalog.inDependencyOrder(), term),
    pledges: pledgeView(programs)
  };
}

export function portfolioPool(programs, catalog, term, type, id) {
  const summary = portfolioTerm(programs, catalog, term, type);
  const budget = summary.budgets.find(item => item.id === id);
  if (!budget) return undefined;
  const audit = resourceAudit(programs, catalog);
  const key = budget.type === 'teacher' ? 'department' : 'lab';
  const rows = audit.offerings.filter(group => group.term === term && group[key] === id)
    .map(group => ({
      course: group.course, title: group.title, entries: group.entries, sections: group.sections,
      seats: group.seats, hours: key === 'lab' ? group.labHours : group.teachingHours,
      ...(group.committedLabHours !== undefined || group.committedTeachingHours !== undefined
        ? { committedHours: key === 'lab' ? group.committedLabHours : group.committedTeachingHours }
        : {})
    }));
  return { term, budget, offerings: rows };
}
