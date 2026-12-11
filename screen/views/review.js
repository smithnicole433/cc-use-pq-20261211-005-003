import { button, el, form, input, labeled, listing } from '../elements.js';

const labels = { degree: '培养审阅', capacity: '资源审阅' };

function signatureView(item) {
  if (item.valid) return '已签署 · ' + item.recorded.note;
  return item.recorded ? '签署依据已变化，需重新确认' : '待签署';
}

function pendingBatchForm(batch, context, data) {
  const box = el('div', undefined, 'batch');
  box.append(el('h3', '春季实到核定 · 批次 ' + batch.id),
    el('p', '已批准 ' + batch.minEntrants + '–' + batch.maxEntrants + ' 人', 'muted'));
  const entrants = input('entrants', 'number', batch.minEntrants);
  entrants.min = batch.minEntrants;
  entrants.max = batch.maxEntrants;
  const note = input('note', 'text', '春季报到核定');
  note.maxLength = 160;
  box.append(form('核定批次 ' + batch.id, [
    labeled('实到人数（' + batch.minEntrants + '–' + batch.maxEntrants + '）', entrants),
    labeled('核定说明', note)
  ], values => context.submit('confirm', {
    batch: batch.id, entrants: Number(values.get('entrants')), note: values.get('note')
  }, data.version)));
  return box;
}

export async function render(context) {
  const data = await context.get('review');
  const pane = el('section', undefined, 'pane');
  pane.append(el('h3', '签署发布'));
  for (const item of data.signatures) {
    const action = labels[item.key];
    const check = data[item.key];
    pane.append(el('h3', action), el('p', signatureView(item), item.valid ? 'muted' : undefined));
    if (!check.passed) {
      pane.append(el('p', '仍有 ' + check.evidence.length + ' 项未解决事项', 'problem'));
    } else if (!item.valid) {
      const note = input('note', 'text');
      note.maxLength = 160;
      pane.append(form('签署' + action, [labeled(action + '意见', note)], values =>
        context.submit('sign', { key: item.key, note: values.get('note'), fingerprint: data.fingerprint },
          data.version)));
    }
  }
  if (data.signatures.every(item => item.valid)) {
    const note = input('note', 'text');
    note.maxLength = 160;
    pane.append(form('发布版本', [labeled('发布说明', note)], values =>
      context.submit('publish', { note: values.get('note') }, data.version)));
  } else {
    pane.append(listing(['发布需要与当前候选和生效供给一致的两项签署。']));
  }
  if (Array.isArray(data.batches)) {
    pane.append(el('h3', '错峰批次'));
    pane.append(listing(data.batches.map(batch => {
      if (batch.status === 'pending') {
        return '批次 ' + batch.id + ' · 待核定 ' + batch.minEntrants + '–' + batch.maxEntrants + ' 人';
      }
      if (batch.minEntrants !== null) {
        return '批次 ' + batch.id + ' · 实到 ' + batch.entrants + ' 人（区间 '
          + batch.minEntrants + '–' + batch.maxEntrants + '）';
      }
      return '批次 ' + batch.id + ' · 已定 ' + batch.entrants + ' 人';
    })));
    for (const batch of data.batches) {
      if (!batch.confirmable || !data.capacity.passed) continue;
      pane.append(pendingBatchForm(batch, context, data));
    }
  }
  return pane;
}
