import test from 'node:test';
import assert from 'node:assert/strict';
import { phoneHash, modelIndexFromHash, migrateStoredVotes } from '../src/model-identity.mjs';
import { normalizeQuery, scoreModel } from '../src/search.mjs';
import {
  sameGlassByDimensions,
  physicalMatch,
  strictProbableMatch,
  sortCandidates,
  modelCodeScore,
  safeCandidates,
} from '../src/matching.mjs';

function phone(brand, overrides = {}) {
  const model = [
    brand,
    'Test model',
    2025,
    6.5,
    150,
    70,
    'Pe ecran',
    -1,
    null,
    null,
    [],
    '2026-11-27',
    null,
    null,
    'Global',
    null,
    'plat',
  ];
  return Object.assign(model, overrides);
}

test('same-glass rule accepts up to 0.5 mm in both body dimensions', () => {
  const base = phone('Samsung');
  assert.equal(sameGlassByDimensions(base, phone('Xiaomi', { 4: 150.5, 5: 69.5 })), true);
  assert.equal(sameGlassByDimensions(base, phone('Xiaomi', { 4: 150.5001 })), false);
});

test('same-glass rule requires matching cutout and flat screens', () => {
  const base = phone('Samsung');
  assert.equal(sameGlassByDimensions(base, phone('Samsung', { 6: 'Picătură' })), false);
  assert.equal(sameGlassByDimensions(base, phone('Samsung', { 16: 'curbat' })), false);
  assert.equal(sameGlassByDimensions(base, phone('Samsung', { 6: 'Necunoscută' })), false);
});

test('probable rule applies the requested inclusive diagonal, length and width limits', () => {
  const base = phone('Samsung');
  assert.equal(physicalMatch(base, phone('Samsung', { 3: 6.6, 4: 152, 5: 71 })), true);
  assert.equal(strictProbableMatch(base, phone('Samsung', { 3: 6.6, 4: 152, 5: 71 })), true);
  assert.equal(physicalMatch(base, phone('Samsung', { 4: 152.001 })), false);
  assert.equal(physicalMatch(base, phone('Samsung', { 5: 71.001 })), false);
  assert.equal(physicalMatch(base, phone('Samsung', { 6: 'Picătură' })), false);
});

test('safe suggestions exclude candidates outside dimensions or camera rules', () => {
  const base = phone('Samsung');
  const closeSamsung = phone('Samsung', { ix: 1, 4: 151, 5: 70.5 });
  const closeXiaomi = phone('Xiaomi', { ix: 2, 4: 151, 5: 70.5 });
  const wrongCamera = phone('Samsung', { ix: 3, 6: 'Picătură' });
  const tooLarge = phone('Samsung', { ix: 4, 4: 158 });
  assert.deepEqual(
    safeCandidates(base, [wrongCamera, tooLarge, closeXiaomi, closeSamsung]).map((model) => model.ix),
    [1, 2]
  );
  assert.deepEqual(
    safeCandidates(base, [closeSamsung, closeXiaomi], new Set([1])).map((model) => model.ix),
    [2]
  );
});

test('curvature conflict blocks a probable match when both values are known', () => {
  assert.equal(physicalMatch(phone('Samsung'), phone('Samsung', { 16: 'curbat' })), false);
  assert.equal(physicalMatch(phone('Samsung', { 16: null }), phone('Samsung')), true);
});

test('candidate ordering prioritizes Samsung, then Xiaomi, then closeness', () => {
  const models = [
    phone('Oppo', { 4: 150.01 }),
    phone('Xiaomi', { 4: 153 }),
    phone('Samsung', { 4: 155 }),
    phone('Samsung', { 4: 150.01 }),
    phone('Xiaomi', { 4: 150.02 }),
  ];
  const sorted = sortCandidates(models[0], [[1], [2], [3], [0]], models);
  assert.deepEqual(
    sorted.map(([index]) => index),
    [3, 2, 1, 0]
  );
  assert.deepEqual(
    sortCandidates(models[2], [[0], [1], [3]], models).map(([index]) => index),
    [3, 1, 0]
  );
  assert.deepEqual(
    sortCandidates(models[1], [[0], [2], [3], [4]], models).map(([index]) => index),
    [4, 2, 3, 0]
  );
});

test('Samsung model-code search accepts exact and partial codes', () => {
  const codes = ['SM-G988B', 'G988B', 'SM-G988', 'G988'];
  assert.equal(modelCodeScore(codes, ['sm', 'g988b']), 2000);
  assert.ok(modelCodeScore(codes, ['g988']) > 0);
  assert.equal(modelCodeScore(codes, ['a13']), -1);
});

test('search normalizes model text and keeps codes separate', () => {
  assert.equal(normalizeQuery('Samsung Galaxy A13'), 'samsung galaxy a13');
  assert.ok(scoreModel(phone('Samsung', { 1: 'Galaxy A13' }), ['a13']) > 0);
});

test('phone links resolve by stable ID and continue accepting old numeric links', () => {
  const uid = 'm_123456abcdef';
  const index = new Map([[uid, 42]]);
  assert.equal(phoneHash(uid), '#phone/m_123456abcdef');
  assert.equal(modelIndexFromHash('#phone/m_123456abcdef', index), 42);
  assert.equal(modelIndexFromHash('#m42', index), 42);
});

test('saved votes migrate from array indexes to stable model IDs', () => {
  const models = [phone('Apple', { 19: 'm_123456abcdef' }), phone('Samsung', { 19: 'm_fedcba654321' })];
  const index = new Map(models.map((model, position) => [model[19], position]));
  const votes = migrateStoredVotes([{ a: 0, b: 1, ok: true }], models, index);
  assert.equal(votes[0].a, 'm_123456abcdef');
  assert.equal(votes[0].b, 'm_fedcba654321');
  assert.equal(migrateStoredVotes(votes, models, index).length, 1);
});
