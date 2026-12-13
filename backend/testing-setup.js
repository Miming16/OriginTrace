import { randomBytes } from 'node:crypto';

process.env.LOGIN_RATE_LIMIT_MAX ??= '100';

if (!process.env.JWT_SECRET) {
  process.env.JWT_SECRET = randomBytes(32).toString('hex');
}
