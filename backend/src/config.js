import 'dotenv/config';

const rejectedJwtSecrets = new Set([
  'development-only-secret',
  'replace-this-development-secret',
  'replace-with-a-development-secret',
  'secret',
  'changeme',
]);
const jwtSecret = process.env.JWT_SECRET?.trim();

if (!jwtSecret || jwtSecret.length < 16 || rejectedJwtSecrets.has(jwtSecret)) {
  throw new Error('JWT_SECRET must be set to a non-default value at least 16 characters long.');
}

export const config = {
  port: Number(process.env.PORT || 8000),
  databaseUrl: process.env.DATABASE_URL || '',
  jwtSecret,
  frontendOrigin: process.env.FRONTEND_ORIGIN || 'http://localhost:5173',
};