import { button, chooser, el, form, input, labeled, listing } from '../elements.js';

const statuses = [['fixed', '已定规模'], ['pending', '待核定错峰']];

function issueText(issue, names) {
  const course = names.get(issue.course);
  const prior = names.get(issue.prerequisite);
  switch (issue.code) {
    case 'PREREQUISITE_MISSING': return course + ' 缺少先修 ' + prior;
    case 'PREREQUISITE_ORDER': return course + ' 需在 ' + prior + ' 之后开设';
    case 'FOUNDATION_DEPTH': return '基础覆盖需至少 10 学分且涉及两个教学部门';
    case 'PRACTICE_DEPTH': return '实践覆盖不足 5 学分';
    case 'TERM_CREDITS': return '学期 ' + issue.term + ' 有 ' + issue.credits + ' 学分，限额 ' + issue.max;
    case 'TERM_WINDOW': return '课表越出 1 至 6 日历学期窗口';
    case 'OFFERINGS': return '未安排课程';
    default: return issue.code;
  }
}

function termInput(name, selected = 1) {
  const term = input(name, 'number', selected);
  term.min = 1;
  term.max = 6;
  term.required = true;
  return term;
}

/**
 * One editor row per admission cohort. A fixed cohort registers a positive
 * headcount; a pending staggered cohort registers a floor plus an upper bound.
 * A cohort follows the shared plan shifted by its entry offset, or carries its
 * own calendar schedule when the offset cannot express its timetable.
 */
function cohortRows(catalog, plan) {
  const wrap = el('div', undefined, 'batches');
  const enabled = input('batches-enabled', 'checkbox', '1');
  enabled.required = false;
  enabled.checked = Array.isArray(plan.batches) && plan.batches.length > 0;
  wrap.append(el('h4', '错峰批次'), labeled('登记多批次错峰入学', enabled));
  const body = el('div');
  const rows = el('div');
  body.append(el('h4', '招生批次'), rows);
  const options = catalog.map(course => [course.id, course.id + ' · ' + course.title]);
  const shared = plan.offerings ?? [];

  function scheduleBox(index, batch) {
    const box = el('div');
    box.append(el('p', Array.isArray(batch.offerings)
      ? '本批次单独课表' : '沿用主课表，按偏移顺延', 'muted'));
    if (!Array.isArray(batch.offerings)) return box;
    for (const item of batch.offerings) {
      const row = el('div', undefined, 'term-row');
      row.append(labeled('课程', chooser('b-course-' + index, options, item.course)),
        labeled('学期', termInput('b-term-' + index, item.term)));
      box.append(row);
    }
    return box;
  }

  function add(batch = { id: '', status: 'fixed', entrants: plan.entrants, offset: 0 }, index = 0) {
    const row = el('fieldset', undefined, 'batch');
    const id = input('batch-id', 'text', batch.id);
    id.pattern = '[A-Z][A-Z0-9-]{1,23}';
    const state = chooser('batch-status', statuses, batch.status);
    const entrants = input('batch-entrants', 'number', batch.entrants ?? '');
    entrants.min = 1;
    entrants.max = 240;
    const minimum = input('batch-min', 'number', batch.minEntrants ?? '');
    minimum.min = 1;
    minimum.max = 240;
    const maximum = input('batch-max', 'number', batch.maxEntrants ?? '');
    maximum.min = 1;
    maximum.max = 240;
    const offset = input('batch-offset', 'number', batch.offset ?? 0);
    offset.min = 0;
    offset.max = 4;
    const fixedLabel = labeled('确定人数', entrants);
    const range = el('div', undefined, 'actions');
    range.append(labeled('保底人数', minimum), labeled('拟招上限', maximum));
    const solo = input('b-solo-' + index, 'checkbox', '1');
    solo.checked = Array.isArray(batch.offerings);
    solo.required = false;
    const schedule = scheduleBox(index, batch);
    const toggle = () => {
      const pending = state.value === 'pending';
      fixedLabel.hidden = pending;
      range.hidden = !pending;
      entrants.required = !pending;
      minimum.required = pending;
      maximum.required = pending;
    };
    state.addEventListener('change', toggle);
    solo.addEventListener('change', () => {
      const position = [...rows.children].indexOf(row);
      schedule.replaceWith(scheduleBox(position, {
        ...batch, offerings: solo.checked ? batch.offerings ?? shared : null
      }));
    });
    const remove = button('移除批次', () => {
      if (rows.children.length > 1) row.remove();
    });
    row.append(labeled('批次标识', id), labeled('批次状态', state), fixedLabel, range,
      labeled('入学偏移', offset), labeled('单独课表', solo), schedule, remove);
    rows.append(row);
    toggle();
  }

  const source = Array.isArray(plan.batches) && plan.batches.length
    ? plan.batches
    : [{ id: 'FALL', status: 'fixed', entrants: plan.entrants, offset: 0 }];
  source.forEach((batch, index) => add(batch, index));
  body.append(button('添加批次', () => {
    if (rows.children.length < 12) add({ id: '', entrants: '' }, rows.children.length);
  }));
  wrap.append(body);
  // Hidden cohort controls must also leave the form payload and validation,
  // so a single-cohort save never submits half-filled batch rows.
  const sync = () => {
    body.hidden = !enabled.checked;
    for (const control of body.querySelectorAll('input, select, button')) {
      if (control.type === 'button' || control.type === 'submit') continue;
      control.disabled = !enabled.checked;
    }
  };
  enabled.addEventListener('change', sync);
  sync();
  return { wrap, enabled };
}

function collected(data) {
  const ids = data.getAll('batch-id');
  if (!ids.length) return { batches: null, shared: null };
  const states = data.getAll('batch-status');
  const entrants = data.getAll('batch-entrants');
  const minimum = data.getAll('batch-min');
  const maximum = data.getAll('batch-max');
  const offsets = data.getAll('batch-offset');
  const solo = ids.map((_, index) => data.get('b-solo-' + index) !== null);
  const batches = ids.map((id, index) => {
    const row = { id, status: states[index], offset: Number(offsets[index]) };
    if (row.status === 'pending') {
      row.minEntrants = Number(minimum[index]);
      row.maxEntrants = Number(maximum[index]);
    } else {
      row.entrants = Number(entrants[index]);
    }
    if (solo[index]) {
      const courses = data.getAll('b-course-' + index);
      const terms = data.getAll('b-term-' + index);
      row.offerings = courses.map((course, step) => ({ course, term: Number(terms[step]) }));
    }
    return row;
  });
  const terms = data.getAll('term');
  const shared = ids.length === 1 && !solo[0]
    ? data.getAll('course').map((course, index) => ({ course, term: Number(terms[index]) }))
    : null;
  return { batches, shared };
}

function sharedEditor(catalog, current) {
  const rows = el('div');
  const options = catalog.map(course => [course.id, course.id + ' · ' + course.title]);
  const add = (item = { course: catalog[0].id, term: 1 }) => {
    const row = el('div', undefined, 'term-row');
    row.append(labeled('课程', chooser('course', options, item.course)),
      labeled('学期', termInput('term', item.term)),
      button('移除', () => {
        if (rows.children.length > 1) row.remove();
      }));
    rows.append(row);
  };
  for (const item of current.offerings) add(item);
  if (!rows.children.length) add();
  return { rows, add };
}

function editor(catalog, current, submit, create = false) {
  const id = input('id', 'text', current.id ?? '');
  id.pattern = '[A-Z][A-Z0-9-]{1,23}';
  const title = input('title', 'text', current.title);
  title.maxLength = 80;
  const entrants = input('entrants', 'number', current.entrants);
  entrants.min = 1;
  entrants.max = 240;
  const shared = sharedEditor(catalog, current);
  const entrantsLabel = labeled('招生人数', entrants);
  const controls = create ? [labeled('方案编号', id)] : [];
  controls.push(labeled('方案名称', title), entrantsLabel, shared.rows,
    button('添加课程', () => {
      if (shared.rows.children.length < 40) shared.add();
    }));
  // On a fresh registration the batch toggle starts off; a new plan is
  // single-cohort unless the operator asks for staggered intakes.
  const cohortBox = cohortRows(catalog, current);
  if (create) cohortBox.enabled.checked = false;
  controls.push(cohortBox.wrap);
  // With cohorts registered the plan total is their sum, so the single
  // top-level headcount would be misleading; its value still seeds batch FALL.
  cohortBox.enabled.addEventListener('change', () => {
    entrantsLabel.hidden = cohortBox.enabled.checked;
    entrants.required = !cohortBox.enabled.checked;
  });
  return form(create ? '登记候选' : '保存候选', controls, data => {
    const terms = data.getAll('term').map(Number);
    const offerings = data.getAll('course').map((course, index) => ({ course, term: terms[index] }));
    const value = { title: data.get('title'), entrants: Number(data.get('entrants')), offerings };
    if (data.get('batches-enabled') !== null) {
      const { batches, shared: rewritten } = collected(data);
      if (batches) value.batches = batches;
      if (rewritten) value.offerings = rewritten;
    }
    return submit(create ? data.get('id') : current.id, value);
  });
}

export function registration(catalog, submit) {
  const pane = el('section', undefined, 'pane');
  pane.append(el('h2', '登记候选'), editor(catalog, { title: '', entrants: '', offerings: [] }, submit, true));
  return pane;
}

function cohortHeading(cohort) {
  let head;
  if (cohort.status === 'pending') head = '待核定 ' + cohort.minEntrants + '–' + cohort.maxEntrants + ' 人';
  else if (cohort.minEntrants !== undefined) head = '实到 ' + cohort.entrants + ' 人（区间 '
    + cohort.minEntrants + '–' + cohort.maxEntrants + '）';
  else head = '已定 ' + cohort.entrants + ' 人';
  return '批次 ' + cohort.id + ' · ' + head + ' · 偏移 ' + cohort.offset + ' 学期';
}

export async function render(context) {
  const data = await context.get('curriculum');
  const names = new Map(data.catalog.map(course => [course.id, course.title]));
  const pane = el('section', undefined, 'pane');
  const batched = Array.isArray(data.cohorts);
  const scheduleCount = Array.isArray(data.cohorts) ? data.cohorts.length : 1;
  pane.append(el('h3', '培养安排'), el('p', '基础覆盖 ' + data.foundationCredits + ' 学分 · '
    + (scheduleCount > 1 ? scheduleCount + ' 个批次各自考核 · ' : '')
    + data.foundations.join('、')));
  if (data.evidence.length) {
    const issues = listing(data.evidence.map(issue => (batched && issue.batch !== undefined
      ? '[' + issue.batch + '] ' : '') + issueText(issue, names)));
    issues.classList.add('problem');
    pane.append(issues);
  }
  const schedules = batched ? data.cohorts : [{ id: null, semester: data.semester }];
  for (const cohort of schedules) {
    pane.append(el('h3', batched ? cohortHeading(cohort) : '培养安排'));
    for (const term of cohort.semester.filter(item => item.courses.length)) {
      pane.append(el('h4', '第 ' + term.term + ' 学期 · ' + term.credits + ' 学分'),
        listing(term.courses.map(course => course.title + ' · ' + course.credits + ' 学分'
          + (course.requires.length ? ' · 先修 ' + course.requires.map(id => names.get(id)).join('、') : ''))));
    }
  }
  const edit = el('details');
  edit.append(el('summary', '修改候选方案'), editor(data.catalog, data.plan, (_id, value) =>
    context.submit('revise', value, data.version)));
  pane.append(edit);
  return pane;
}
