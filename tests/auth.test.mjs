import test from 'node:test';
import assert from 'node:assert/strict';
import { fakeD1 } from './helpers/d1.mjs';
import { LOGIN_MAX_FAILS, checkStaffPin, loginFailed, loginLockedMinutes, pinHash } from '../worker/auth.js';
import { setSetting } from '../worker/core.js';

// A database that answers with a delay, so that requests really overlap.
function slowD1() {
  const db = fakeD1();
  const wait = () => new Promise((r) => setTimeout(r, 3));
  const slow = (s) => ({
    ...s,
    bind: (...v) => slow(s.bind(...v)),
    first: async () => (await wait(), s.first()),
    all: async () => (await wait(), s.all()),
    run: async () => (await wait(), s.run()),
  });
  return { ...db, prepare: (sql) => slow(db.prepare(sql)) };
}

async function makeEnv() {
  const env = { DB: slowD1(), DASHBOARD_ACCESS_KEY: 'parola-test' };
  await setSetting(env.DB, 'staff', [{ code: 'M', name: 'Masha', stores: ['MAGNET 1'] }]);
  await setSetting(env.DB, 'staff_pins', { M: await pinHash(env, 'M', '1234') });
  return env;
}

const request = (pin, ip = '9.9.9.9') =>
  new Request('https://w.dev/', { headers: { 'X-Staff-Auth': pin, 'CF-Connecting-IP': ip } });

test('parallel wrong PINs cannot get more than 5 guesses checked', async () => {
  const env = await makeEnv();
  let checked = 0;
  for (let round = 0; round < 10; round++) {
    const size = round % 2 ? 3 : 40; // small and large bursts
    const answers = await Promise.all(
      Array.from({ length: size }, (_, i) => checkStaffPin(env, request(String(2000 + round * 100 + i))))
    );
    checked += answers.filter((a) => a.error).length;
  }
  assert.ok(checked <= LOGIN_MAX_FAILS, 'checked ' + checked);
  // one by one the count still reaches the lock
  for (let i = 0; i < LOGIN_MAX_FAILS; i++) await checkStaffPin(env, request(String(9000 + i)));
  assert.ok((await checkStaffPin(env, request('1234'))).locked);
});

test('a right PIN hidden in a parallel burst is not accepted', async () => {
  const env = await makeEnv();
  const pins = Array.from({ length: 100 }, (_, i) => (i === 60 ? '1234' : String(3000 + i)));
  const answers = await Promise.all(pins.map((p) => checkStaffPin(env, request(p))));
  assert.equal(answers.filter((a) => a.code).length, 0);
});

test('many parallel requests with the same right PIN all pass', async () => {
  const env = await makeEnv();
  const answers = await Promise.all(Array.from({ length: 20 }, () => checkStaffPin(env, request('1234'))));
  assert.equal(answers.filter((a) => a.code === 'M').length, 20);
});

test('failures counted at the same time are not lost', async () => {
  const env = await makeEnv();
  await Promise.all(Array.from({ length: 5 }, () => loginFailed(env, request('0'), 'status')));
  assert.ok((await loginLockedMinutes(env, request('0'), 'status')) > 0);
});

test('the old X-Staff-Pin header still works for pages not yet refreshed', async () => {
  const env = await makeEnv();
  const old = new Request('https://w.dev/', { headers: { 'X-Staff-Pin': '1234', 'CF-Connecting-IP': '8.8.8.8' } });
  assert.equal((await checkStaffPin(env, old)).code, 'M');
});
