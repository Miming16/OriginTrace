// WBS 1.4 / 1.4.1.1 -- JWT verification and role middleware, without a database.
//
// Complements the five pre-existing tests in routes.test.js by covering the
// rejection paths: tokens the service must refuse, header shapes it must refuse,
// and the role matrix. The quota route now reads PostgreSQL, so DATABASE_URL must
// be set for the tests that expect a 200 from it.

import assert from 'node:assert/strict';
import test from 'node:test';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { app } from '../src/app.js';
import { config } from '../src/config.js';
import { SESSION_COOKIE_NAME, signUserToken } from '../src/auth.js';

const FAKE_ID = '00000000-0000-0000-0000-000000000000';

const tokenFor = (role) =>
  signUserToken({ id: FAKE_ID, role, email: `${role}@test.local` });

const PROTECTED_ROUTES = ['/api/instructor/submissions', '/api/student/self-checks/quota'];

test('/api/health returns exactly the two documented fields', async () => {
  const response = await request(app).get('/api/health');
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { status: 'ok', service: 'origintrace-api' });
  assert.deepEqual(Object.keys(response.body).sort(), ['service', 'status']);
});

test('a token signed with the wrong secret is rejected', async () => {
  const forged = jwt.sign(
    { sub: 'instructor-test', role: 'instructor', email: 'instructor@test.local' },
    `${config.jwtSecret}-not-the-real-secret`,
    { expiresIn: '8h' },
  );
  for (const route of PROTECTED_ROUTES) {
    const response = await request(app).get(route).set('Authorization', `Bearer ${forged}`);
    assert.equal(response.status, 401, `${route} accepted a forged token`);
    assert.equal(response.body.error, 'Invalid or expired token');
  }
});

test('an expired token is rejected even though it is correctly signed', async () => {
  const expired = jwt.sign(
    { sub: 'instructor-test', role: 'instructor', email: 'instructor@test.local' },
    config.jwtSecret,
    { expiresIn: '-1s' },
  );
  const response = await request(app)
    .get('/api/instructor/submissions')
    .set('Authorization', `Bearer ${expired}`);
  assert.equal(response.status, 401);
  assert.equal(response.body.error, 'Invalid or expired token');
});

test('a token with no expiry claim is still accepted (records current behaviour)', async () => {
      const everlasting = jwt.sign({ sub: FAKE_ID, role: 'student' }, config.jwtSecret);
  const response = await request(app)
    .get('/api/student/self-checks/quota')
    .set('Authorization', `Bearer ${everlasting}`);
  assert.equal(response.status, 200);
});

test('malformed Authorization headers are rejected with 401', async () => {
  const valid = tokenFor('instructor');
  const malformed = [
    ['empty header', ''],
    ['scheme only', 'Bearer'],
    ['scheme with no token', 'Bearer '],
    ['wrong scheme', `Basic ${valid}`],
    ['lowercase scheme', `bearer ${valid}`],
    ['token without scheme', valid],
    ['double scheme', `Bearer Bearer ${valid}`],
    ['not a jwt', 'Bearer not.a.jwt'],
  ];
  for (const [label, header] of malformed) {
    const response = await request(app)
      .get('/api/instructor/submissions')
      .set('Authorization', header);
    assert.equal(response.status, 401, `"${label}" was not rejected`);
  }
});

test('an admin token is forbidden on both role-scoped routes', async () => {
  for (const route of PROTECTED_ROUTES) {
    const response = await request(app).get(route).set('Authorization', `Bearer ${tokenFor('admin')}`);
    assert.equal(response.status, 403, `${route} let an admin through`);
    assert.equal(response.body.error, 'Forbidden');
  }
});

test('a token carrying no role claim is forbidden, not merely unauthorised', async () => {
  const roleless = jwt.sign({ sub: 'nobody' }, config.jwtSecret, { expiresIn: '8h' });
  const response = await request(app)
    .get('/api/instructor/submissions')
    .set('Authorization', `Bearer ${roleless}`);
  assert.equal(response.status, 403);
});

test('signUserToken puts sub, role and email in the payload and expires in 8h', async () => {
  const decoded = jwt.verify(tokenFor('student'), config.jwtSecret);
  assert.equal(decoded.sub, FAKE_ID);
  assert.equal(decoded.role, 'student');
  assert.equal(decoded.email, 'student@test.local');
  assert.equal(decoded.exp - decoded.iat, 8 * 60 * 60);
});

test('authentication is checked before role, and role before the database', async () => {
  // No DATABASE_URL is needed for either: a 401 or 403 must never reach requirePool().
  const anonymous = await request(app).get('/api/instructor/submissions');
  assert.equal(anonymous.status, 401);
  const wrongRole = await request(app)
    .get('/api/instructor/submissions')
    .set('Authorization', `Bearer ${tokenFor('student')}`);
  assert.equal(wrongRole.status, 403);
});

test('changing a password requires authentication', async () => {
  const response = await request(app)
    .post('/api/auth/change-password')
    .send({ oldPassword: 'old-password', newPassword: 'new-password' });
  assert.equal(response.status, 401);
  assert.equal(response.body.error, 'Authentication required');
});

test('changing a password rejects weak and unchanged passwords', async () => {
  const token = tokenFor('student');
  for (const newPassword of ['short', 'old-password']) {
    const response = await request(app)
      .post('/api/auth/change-password')
      .set('Authorization', `Bearer ${token}`)
      .send({ oldPassword: 'old-password', newPassword });
    assert.equal(response.status, 400);
  }
});

test('a valid HttpOnly session cookie authenticates without a bearer header', async () => {
  const response = await request(app)
    .get('/api/instructor/submissions')
    .set('Cookie', `${SESSION_COOKIE_NAME}=${tokenFor('student')}`);
  assert.equal(response.status, 403);
  assert.equal(response.body.error, 'Forbidden');
});

test('an invalid session cookie is rejected and cleared', async () => {
  const response = await request(app)
    .get('/api/instructor/submissions')
    .set('Cookie', `${SESSION_COOKIE_NAME}=not-a-jwt`);
  assert.equal(response.status, 401);
  assert.match(response.headers['set-cookie'][0], /Expires=/);
});

test('logout clears the session cookie', async () => {
  const response = await request(app).post('/api/auth/logout');
  assert.equal(response.status, 204);
  assert.match(response.headers['set-cookie'][0], new RegExp(`^${SESSION_COOKIE_NAME}=;`));
  assert.match(response.headers['set-cookie'][0], /HttpOnly/);
  assert.match(response.headers['set-cookie'][0], /Expires=/);
});

test('credentialed CORS is enabled for the configured frontend origin', async () => {
  const response = await request(app)
    .options('/api/me')
    .set('Origin', config.frontendOrigin)
    .set('Access-Control-Request-Method', 'GET');
  assert.equal(response.headers['access-control-allow-origin'], config.frontendOrigin);
  assert.equal(response.headers['access-control-allow-credentials'], 'true');
});
