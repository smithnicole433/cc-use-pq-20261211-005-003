import { terms, departmentNames } from '../curriculum/catalog.js';
import { cohortEntrants, cohortSchedule, cohortSpec, cohortsOf, hasCohorts, isPending } from '../curriculum/batches.js';

const teachers = [
  ['math', 44, 20],
  ['systems', 50, 22],
  ['design', 43, 13]
];

const laboratories = [
  ['basic', 31, 14, '基础实验室'],
  ['advanced', 30, 10, '综合实验室'],
  ['compute', 35, 12, '计算实验室']
];

export function capacityCalendar() {
  return terms.flatMap(term => [
    ...teachers.map(([id, limit, protectedHours]) => ({
      type: 'teacher', id, title: departmentNames[id], limit, protectedHours, term
    })),
    ...laboratories.map(([id, limit, protectedHours, title]) => ({
      type: 'lab', id, title, limit, protectedHours, term
    }))
  ]);
}

function sectionsFor(entrants, seats) {
  return Math.max(0, Math.ceil(entrants / seats));
}

/**
 * One scheduling unit is one course in one calendar term.
 *
 * Shareable courses co-locate every effective program, and every cohort of a
 * program, that studies that course in that term. Dedicated practice courses
 * never merge across programs; inside one program they merge only when two
 * cohorts happen to land on the same calendar term.
 */
function scheduledUnits(programs, catalog, basis) {
  const units = [];
  for (const program of programs) {
    for (const batch of cohortsOf(program)) {
      const spec = cohortSpec(batch);
      for (const { course: id, term } of cohortSchedule(program, batch)) {
        const course = catalog.byId(id);
        units.push({
          program: program.id,
          batch: spec.id,
          course,
          term,
          entrants: cohortEntrants(batch, basis)
        });
      }
    }
  }
  return units;
}

function unitKey(unit) {
  return unit.course.shareable
    ? ['shared', unit.term, unit.course.id].join('/')
    : ['dedicated', unit.term, unit.course.id, unit.program].join('/');
}

function entriesOf(units, batched) {
  return units.map(unit => ({ program: unit.program, batch: unit.batch ?? null, entrants: unit.entrants }))
    .map(entry => batched ? { program: entry.program, batch: entry.batch, entrants: entry.entrants }
      : { program: entry.program, entrants: entry.entrants });
}

function groupOfferings(programs, catalog, basis) {
  const groups = new Map();
  for (const unit of scheduledUnits(programs, catalog, basis)) {
    const key = unitKey(unit);
    if (!groups.has(key)) groups.set(key, { course: unit.course, term: unit.term, units: [] });
    groups.get(key).units.push(unit);
  }
  for (const group of groups.values()) {
    group.units.sort((left, right) => left.program.localeCompare(right.program, 'en')
      || String(left.batch ?? '').localeCompare(String(right.batch ?? ''), 'en'));
  }
  return groups;
}

function groupShape(group) {
  const entrants = group.units.reduce((total, unit) => total + unit.entrants, 0);
  const sections = sectionsFor(entrants, group.course.seats);
  return {
    entrants,
    sections,
    seats: sections * group.course.seats,
    teachingHours: sections * group.course.teachingHours,
    labHours: sections * group.course.labHours
  };
}

/**
 * Audit supply usage.
 *
 * `hours` is the committed demand: fixed cohorts at their registered size and
 * still-unconfirmed staggered cohorts at their guaranteed floor. `held` is the
 * extra demand that would appear if every pending cohort arrived at the top of
 * its approved interval. `remaining` subtracts both, so a parallel candidate
 * can only consume capacity that stays free even after the spring headcount is
 * confirmed, while the floor seats remain part of the committed total.
 */
export function resourceAudit(programs, catalog) {
  const rooms = new Map(capacityCalendar().map(entry => [
    [entry.type, entry.id, entry.term].join('/'), { ...entry, hours: 0, held: 0, uses: [] }
  ]));
  const committedGroups = groupOfferings(programs, catalog, 'floor');
  const maximumGroups = groupOfferings(programs, catalog, 'ceil');
  const offerings = [];
  for (const [key, maximum] of maximumGroups) {
    const floor = committedGroups.get(key) ?? maximum;
    const shapeMax = groupShape(maximum);
    const shapeFloor = groupShape(floor);
    const batched = maximum.units.some(unit => unit.batch !== undefined && unit.batch !== null);
    const row = {
      course: maximum.course.id,
      title: maximum.course.title,
      term: maximum.term,
      department: maximum.course.department,
      lab: maximum.course.lab,
      entrants: shapeMax.entrants,
      sections: shapeMax.sections,
      seats: shapeMax.seats,
      teachingHours: shapeMax.teachingHours,
      labHours: shapeMax.labHours,
      entries: entriesOf(maximum.units, batched)
    };
    if (shapeMax.sections !== shapeFloor.sections) {
      row.committedSections = shapeFloor.sections;
      row.committedTeachingHours = shapeFloor.teachingHours;
      row.committedLabHours = shapeFloor.labHours;
    }
    offerings.push(row);
    recordUsage(rooms, row, maximum, 'teacher', row.department,
      row.committedTeachingHours ?? row.teachingHours, 'teachingHours');
    if (row.lab) recordUsage(rooms, row, maximum, 'lab', row.lab,
      row.committedLabHours ?? row.labHours, 'labHours');
  }
  offerings.sort((left, right) => left.term - right.term || left.course.localeCompare(right.course, 'en')
    || left.entries[0].program.localeCompare(right.entries[0].program, 'en'));
  const budgets = [...rooms.values()].map(row => {
    const { held, ...rest } = row;
    return {
      ...rest,
      ...(held ? { held } : {}),
      available: row.limit - row.protectedHours,
      remaining: row.limit - row.protectedHours - row.hours - held
    };
  });
  const overbooked = budgets.filter(row => row.remaining < 0).map(row => ({
    code: 'CAPACITY', type: row.type, pool: row.id, term: row.term,
    demand: row.hours + (row.held ?? 0), available: row.available, excess: -row.remaining
  }));
  return { offerings, budgets, overbooked, passed: overbooked.length === 0 };
}

function committedKey(maximumKey) {
  return maximumKey === 'labHours' ? 'committedLabHours' : 'committedTeachingHours';
}

function memberLabel(entry) {
  return entry.batch === undefined || entry.batch === null
    ? entry.program : entry.program + '/' + entry.batch;
}

function recordUsage(rooms, offering, group, type, id, hours, maximumKey) {
  const budget = rooms.get([type, id, offering.term].join('/'));
  // Held demand is the ceiling shape minus the committed shape, not minus the
  // committed hours of this pool: the extra sections a pending cohort would
  // need if it arrived at its upper bound are what later plans must not use.
  const planned = groupShape(group)[maximumKey];
  const committed = offering[committedKey(maximumKey)] ?? hours;
  const held = planned - committed;
  budget.hours += hours;
  budget.held += Math.max(0, held);
  const use = {
    course: offering.course, sections: offering.sections,
    hours: offering[maximumKey] ?? hours,
    members: [...new Set(entriesOf(group.units, true).map(memberLabel))]
  };
  if (held > 0) {
    use.committedHours = committed;
    use.committedSections = offering.committedSections ?? offering.sections;
  }
  budget.uses.push(use);
}

/**
 * Headcount promises carried by each cohort. Fixed cohorts count in full and
 * a pending staggered cohort is owed its floor; the gap to its ceiling is held
 * back rather than committed.
 */
export function reservations(programs) {
  return programs.flatMap(program => {
    if (!hasCohorts(program)) return [{
      program: program.id, cohort: null, entrants: program.entrants,
      guaranteed: program.entrants, pending: false
    }];
    return cohortsOf(program).map(batch => {
      const spec = cohortSpec(batch);
      return {
        program: program.id, cohort: spec.id,
        entrants: spec.entrants ?? spec.maxEntrants,
        guaranteed: spec.entrants ?? spec.minEntrants,
        minimum: spec.minEntrants, maximum: spec.maxEntrants,
        pending: isPending(batch)
      };
    });
  });
}

function demandKey(row) {
  return [row.type, row.id, row.term].join('/');
}

export function capacityChanges(before, after) {
  const previous = new Map(before.budgets.map(row => [demandKey(row), row]));
  return after.budgets.flatMap(row => {
    const prior = previous.get(demandKey(row));
    if (row.hours === prior.hours && row.held === prior.held) return [];
    return [{
      pool: row.title, type: row.type, term: row.term, id: row.id,
      before: prior.hours, after: row.hours,
      ...(row.held || prior.held ? { heldBefore: prior.held, heldAfter: row.held } : {}),
      available: row.available, remainingBefore: prior.remaining, remainingAfter: row.remaining
    }];
  });
}
