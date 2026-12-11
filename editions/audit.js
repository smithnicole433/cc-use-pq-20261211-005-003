import { createHash } from 'node:crypto';
import { degreeAudit } from '../curriculum/program.js';
import { capacityChanges, resourceAudit } from '../allocation/budget.js';

export function inputFingerprint(plan, portfolio) {
  return createHash('sha256').update(JSON.stringify({
    plan: [plan.id, plan.version],
    portfolio: portfolio.map(record => [record.id, record.edition])
  })).digest('hex');
}

/** Just the effective supply that surrounds one plan, without its own change. */
export function supplyFingerprint(id, portfolio) {
  return createHash('sha256').update(JSON.stringify(portfolio
    .filter(record => record.id !== id)
    .map(record => [record.id, record.edition])
    .sort((left, right) => left[0].localeCompare(right[0], 'en')))).digest('hex');
}

export function auditCandidate(plan, portfolio, catalog) {
  const unchanged = portfolio.filter(other => other.id !== plan.id);
  const degree = degreeAudit(plan, catalog);
  const baseline = resourceAudit(portfolio, catalog);
  // Committed demand counts a pending staggered cohort at its floor; the
  // remainder up to the approved ceiling is held back inside `remaining`, so
  // the edition stays within supply even at the top of the interval.
  const capacity = resourceAudit([...unchanged, plan], catalog);
  return {
    fingerprint: inputFingerprint(plan, portfolio),
    degree,
    capacity,
    changes: capacityChanges(baseline, capacity),
    comparableEditions: portfolio.map(item => ({
      program: item.id, edition: item.edition, entrants: item.entrants,
      ...(item.batches ? { batches: item.batches } : {})
    }))
  };
}

export function relevantSignatures(signatures, fingerprint) {
  return ['degree', 'capacity'].map(key => {
    const signature = signatures[key];
    return {
      key,
      recorded: signature ?? null,
      valid: Boolean(signature && signature.fingerprint === fingerprint)
    };
  });
}
