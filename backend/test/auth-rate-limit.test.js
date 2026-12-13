import assert from 'node:assert/strict';
import test from 'node:test';
import request from 'supertest';
import { app } from '../src/app.js';

test('login rate limit returns 429 with standard headers after the configured maximum', async () => {
  const max = Number(process.env.LOGIN_RATE_LIMIT_MAX ?? 10);
  let response;

  for (let attempt = 0; attempt <= max; attempt += 1) {
    response = await request(app).post('/api/auth/login').send({});
    assert.equal(response.status, attempt < max ? 400 : 429);
  }

  assert.deepEqual(response.body, {
    error: 'Too many login attempts, try again later',
  });
  assert.equal(response.headers['ratelimit-limit'], String(max));
});
