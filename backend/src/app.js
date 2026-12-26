import bcrypt from 'bcryptjs';
import cors from 'cors';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { config } from './config.js';
import {
  allowRoles,
  clearedSessionCookieOptions,
  requireAuth,
  SESSION_COOKIE_NAME,
  sessionCookieOptions,
  signUserToken,
} from './auth.js';
import { requirePool } from './db.js';

export const app = express();

const loginRateLimitMax = Number(process.env.LOGIN_RATE_LIMIT_MAX ?? 1000);
if (!Number.isSafeInteger(loginRateLimitMax) || loginRateLimitMax < 1) {
  throw new Error('LOGIN_RATE_LIMIT_MAX must be a positive integer');
}

const loginRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: loginRateLimitMax,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many login attempts, try again later' },
});

app.use(cors({ origin: config.frontendOrigin, credentials: true }));
app.use(express.json({ limit: '1mb' }));

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', service: 'origintrace-api' });
});

app.post('/api/auth/login', loginRateLimiter, async (req, res, next) => {
  const { idNumber, password } = req.body || {};
  if (!idNumber || !password) {
    return res.status(400).json({ error: 'ID number and password are required' });
  }

  try {
    const result = await requirePool().query(
      'SELECT id, id_number, email, password_hash, role, full_name, must_change_password FROM users WHERE id_number = $1',
      [String(idNumber).trim()],
    );
    const user = result.rows[0];
    if (!user || !(await bcrypt.compare(password, user.password_hash))) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const { password_hash: _hash, ...publicUser } = user;
    res.cookie(SESSION_COOKIE_NAME, signUserToken(user), sessionCookieOptions);
    return res.json({ user: publicUser });
  } catch (error) {
    return next(error);
  }
});

app.post('/api/auth/change-password', requireAuth, async (req, res, next) => {
  const { oldPassword, newPassword } = req.body || {};
  if (typeof oldPassword !== 'string' || typeof newPassword !== 'string') {
    return res.status(400).json({ error: 'Old and new passwords are required' });
  }
  if (newPassword.length < 8) {
    return res.status(400).json({ error: 'New password must be at least 8 characters long' });
  }
  if (newPassword === oldPassword) {
    return res.status(400).json({ error: 'New password must be different from the old password' });
  }

  try {
    const pool = requirePool();
    const result = await pool.query(
      'SELECT password_hash FROM users WHERE id = $1',
      [req.user.sub],
    );
    const user = result.rows[0];
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }
    if (!(await bcrypt.compare(oldPassword, user.password_hash))) {
      return res.status(401).json({ error: 'Old password is incorrect' });
    }

    const passwordHash = await bcrypt.hash(newPassword, 10);
    await pool.query(
      'UPDATE users SET password_hash = $2, must_change_password = false WHERE id = $1',
      [req.user.sub, passwordHash],
    );
    return res.json({ message: 'Password changed successfully' });
  } catch (error) {
    return next(error);
  }
});

app.post('/api/auth/logout', (_req, res) => {
  res.clearCookie(SESSION_COOKIE_NAME, clearedSessionCookieOptions);
  return res.status(204).end();
});

app.get('/api/me', requireAuth, async (req, res, next) => {
  try {
    const result = await requirePool().query(
      'SELECT id, id_number, email, role, full_name, must_change_password FROM users WHERE id = $1',
      [req.user.sub],
    );
    if (!result.rows[0]) {
      res.clearCookie(SESSION_COOKIE_NAME, clearedSessionCookieOptions);
      return res.status(404).json({ error: 'User not found' });
    }
    return res.json({ user: result.rows[0] });
  } catch (error) {
    return next(error);
  }
});

app.get('/api/instructor/submissions', requireAuth, allowRoles('instructor'), async (req, res, next) => {
  try {
    const result = await requirePool().query(
      `SELECT sub.id, u.full_name AS student, subj.subject_code,
              sub.language, sub.status, sub.submitted_at,
              UPPER(r.risk_band) AS risk_band, r.similarity_score,
              d.decision, a.title AS assignment
       FROM submissions sub
       JOIN users u    ON u.id = sub.student_id
       JOIN subjects subj ON subj.id = sub.subject_id
       LEFT JOIN risk_scores r ON r.submission_id = sub.id
       LEFT JOIN originality_decisions d ON d.submission_id = sub.id
       LEFT JOIN assignments a ON a.id = sub.assignment_id
       WHERE subj.instructor_id = $1 AND sub.is_self_check = false
        AND ($2::uuid IS NULL OR subj.id = $2::uuid)
        AND ($3::uuid IS NULL OR sub.assignment_id = $3::uuid)
       ORDER BY sub.submitted_at DESC`,
      [req.user.sub, req.query.subject_id || null, req.query.assignment_id || null],
    );
    return res.json({ submissions: result.rows });
  } catch (error) {
    return next(error);
  }
});

app.get('/api/student/self-checks/quota', requireAuth, allowRoles('student'), async (req, res, next) => {
  const subjectId = req.query.subject_id || null;
  try {
    const pool = requirePool();
    const limitRow = await pool.query(
      'SELECT COALESCE(MIN(self_check_limit), 3) AS limit FROM subjects WHERE id = $1',
      [subjectId],
    );
    const usedQuery = subjectId
      ? `SELECT count(*)::int AS used FROM submissions
         WHERE student_id = $1 AND subject_id = $2 AND is_self_check = true
           AND submitted_at >= current_date`
      : `SELECT count(*)::int AS used FROM submissions
         WHERE student_id = $1 AND is_self_check = true
           AND submitted_at >= current_date`;
    const usedRow = await pool.query(usedQuery, subjectId ? [req.user.sub, subjectId] : [req.user.sub]);
    const limit = Number(limitRow.rows[0]?.limit ?? 3);
    const used = usedRow.rows[0].used;
    return res.json({ limit, used, remaining: Math.max(0, limit - used), window: 'daily' });
  } catch (error) {
    return next(error);
  }
});

app.get('/api/student/self-checks', requireAuth, allowRoles('student'), async (req, res, next) => {
  try {
    const result = await requirePool().query(
      `SELECT sub.id, subj.subject_code, subj.subject_title,
              sub.language, sub.status, sub.submitted_at,
              UPPER(r.risk_band) AS risk_band
       FROM submissions sub
       LEFT JOIN subjects subj ON subj.id = sub.subject_id
       LEFT JOIN risk_scores r ON r.submission_id = sub.id
       WHERE sub.student_id = $1 AND sub.is_self_check = true
         AND ($2::uuid IS NULL OR sub.subject_id = $2::uuid)
       ORDER BY sub.submitted_at DESC
       LIMIT 50`,
      [req.user.sub, req.query.subject_id || null],
    );
    return res.json({ self_checks: result.rows });
  } catch (error) {
    return next(error);
  }
});

app.get('/api/instructor/submissions/:id', requireAuth, allowRoles('instructor'), async (req, res, next) => {
  const pool = requirePool();
  try {
    const owned = await pool.query(
      `SELECT sub.id FROM submissions sub
       JOIN subjects s ON s.id = sub.subject_id
       WHERE sub.id = $1 AND s.instructor_id = $2`,
      [req.params.id, req.user.sub],
    );
    if (!owned.rows[0]) return res.status(404).json({ error: 'Submission not found' });

    const [risk, peers, commits, flags, decision] = await Promise.all([
      pool.query('SELECT risk_band, similarity_score FROM risk_scores WHERE submission_id = $1', [req.params.id]),
      pool.query(
        `SELECT u.full_name AS peer_student, m.submission_id AS peer_submission_id
         FROM similarity_cluster_members me
         JOIN similarity_cluster_members m ON m.cluster_id = me.cluster_id
                                          AND m.submission_id <> me.submission_id
         JOIN submissions p ON p.id = m.submission_id
         JOIN users u       ON u.id = p.student_id
         WHERE me.submission_id = $1`,
        [req.params.id],
      ),
      pool.query(`SELECT signal_type, severity, description, commit_count, timespan_days,
             has_big_bang, low_entropy_count, author_committer_match_pct
          FROM commit_signals WHERE submission_id = $1`, [req.params.id]),
      pool.query(`SELECT flag_type, severity, flag_level, description
          FROM provenance_flags WHERE submission_id = $1`, [req.params.id]),
      pool.query('SELECT decision, note, decided_at FROM originality_decisions WHERE submission_id = $1', [req.params.id]),
    ]);

    return res.json({
      risk: risk.rows[0] || null,
      peers: peers.rows,
      commit_signals: commits.rows,
      provenance_flags: flags.rows,
      decision: decision.rows[0] || null,
    });
  } catch (error) {
    return next(error);
  }
});

app.post('/api/instructor/submissions/:id/decision', requireAuth, allowRoles('instructor'), async (req, res, next) => {
  const { decision, note } = req.body || {};
  const allowed = ['cleared', 'under_review', 'flagged'];
  if (!allowed.includes(decision)) {
    return res.status(400).json({ error: `decision must be one of ${allowed.join(', ')}` });
  }

  try {
    const pool = requirePool();
    const owned = await pool.query(
      `SELECT 1 FROM submissions sub
       JOIN subjects s ON s.id = sub.subject_id
       WHERE sub.id = $1 AND s.instructor_id = $2`,
      [req.params.id, req.user.sub],
    );
    if (!owned.rows[0]) return res.status(404).json({ error: 'Submission not found' });

    const result = await pool.query(
      `INSERT INTO originality_decisions (submission_id, instructor_id, decision, note)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (submission_id)
       DO UPDATE SET decision = EXCLUDED.decision, note = EXCLUDED.note,
                     instructor_id = EXCLUDED.instructor_id, decided_at = now()
       RETURNING decision, note, decided_at`,
      [req.params.id, req.user.sub, decision, note || null],
    );
    return res.json({ decision: result.rows[0] });
  } catch (error) {
    return next(error);
  }
});

app.post('/api/instructor/subjects', requireAuth, allowRoles('instructor'), async (req, res, next) => {
  const { subject_code: code, subject_title: title, school_year: schoolYear, semester, self_check_limit: limit } = req.body || {};
  if (!code || !title || !schoolYear || !/^\d{4}-\d{2}$/.test(schoolYear) || !['1st sem', '2nd sem', 'summer'].includes(semester)) {
    return res.status(400).json({ error: 'subject_code, subject_title, school_year (YYYY-YY), and a valid semester (1st sem, 2nd sem, or Summer) are required' });
  }

  try {
    const result = await requirePool().query(
      `INSERT INTO subjects (instructor_id, subject_code, subject_title, school_year, semester, self_check_limit)
       VALUES ($1, $2, $3, $4, $5, COALESCE($6, 3))
       RETURNING id, subject_code, subject_title, school_year, semester, is_published, is_open, self_check_limit`,
      [req.user.sub, code, title, schoolYear, semester, limit ?? null],
    );
    return res.status(201).json({ subject: result.rows[0] });
  } catch (error) {
    return next(error);
  }
});

app.get('/api/instructor/subjects', requireAuth, allowRoles('instructor'), async (req, res, next) => {
  try {
    const result = await requirePool().query(
      `SELECT s.id, s.subject_code, s.subject_title, s.school_year, s.semester, s.is_published, s.is_open,
              s.self_check_limit,
              count(e.id)::int AS enrolled_count
       FROM subjects s
       LEFT JOIN enrollments e ON e.subject_id = s.id
       WHERE s.instructor_id = $1
       GROUP BY s.id
       ORDER BY s.created_at DESC`,
      [req.user.sub],
    );
    return res.json({ subjects: result.rows });
  } catch (error) {
    return next(error);
  }
});

app.patch('/api/instructor/subjects/:id', requireAuth, allowRoles('instructor'), async (req, res, next) => {
  const { is_published: published, is_open: open } = req.body || {};
  if (published === undefined && open === undefined) {
    return res.status(400).json({ error: 'Provide is_published or is_open' });
  }

  try {
    const result = await requirePool().query(
      `UPDATE subjects
          SET is_published = COALESCE($1, is_published),
              is_open      = COALESCE($2, is_open)
        WHERE id = $3 AND instructor_id = $4
        RETURNING id, subject_code, subject_title, is_published, is_open`,
      [published ?? null, open ?? null, req.params.id, req.user.sub],
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'Subject not found' });
    return res.json({ subject: result.rows[0] });
  } catch (error) {
    return next(error);
  }
});

app.post('/api/instructor/subjects/:id/assignments', requireAuth, allowRoles('instructor'), async (req, res, next) => {
  const { title, instructions, due_at: dueAt } = req.body || {};
  if (!title || !String(title).trim()) {
    return res.status(400).json({ error: 'title is required' });
  }

  try {
    const result = await requirePool().query(
      `INSERT INTO assignments (subject_id, title, instructions, due_at)
       SELECT s.id, $3::text, $4::text, $5::timestamptz
       FROM subjects s
       WHERE s.id = $1 AND s.instructor_id = $2
       RETURNING id, subject_id, title, instructions, due_at, created_at`,
      [req.params.id, req.user.sub, String(title).trim(), instructions || null, dueAt || null],
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'Subject not found' });
    return res.status(201).json({ assignment: result.rows[0] });
  } catch (error) {
    return next(error);
  }
});

app.get('/api/instructor/subjects/:id/assignments', requireAuth, allowRoles('instructor'), async (req, res, next) => {
  try {
    const result = await requirePool().query(
      `SELECT a.id, a.title, a.instructions, a.due_at, a.created_at,
              count(sub.id) FILTER (WHERE sub.is_self_check = false)::int AS submission_count
       FROM assignments a
       JOIN subjects s ON s.id = a.subject_id
       LEFT JOIN submissions sub ON sub.assignment_id = a.id
       WHERE a.subject_id = $1 AND s.instructor_id = $2
       GROUP BY a.id
       ORDER BY a.due_at NULLS LAST, a.created_at`,
      [req.params.id, req.user.sub],
    );
    return res.json({ assignments: result.rows });
  } catch (error) {
    return next(error);
  }
});

app.get('/api/student/subjects', requireAuth, allowRoles('student'), async (req, res, next) => {
  try {
    const result = await requirePool().query(
      `SELECT s.id, s.subject_code, s.subject_title, s.is_open, s.self_check_limit
       FROM subjects s
       JOIN enrollments e ON e.subject_id = s.id
       WHERE e.student_id = $1 AND s.is_published = true
       ORDER BY s.subject_code`,
      [req.user.sub],
    );
    return res.json({ subjects: result.rows });
  } catch (error) {
    return next(error);
  }
});

app.get('/api/student/subjects/:id/assignments', requireAuth, allowRoles('student'), async (req, res, next) => {
  try {
    const result = await requirePool().query(
      `SELECT a.id, a.title, a.instructions, a.due_at,
              count(sub.id) FILTER (WHERE sub.is_self_check)::int AS self_checks,
              count(sub.id) FILTER (WHERE NOT sub.is_self_check)::int AS attempts,
              UPPER((array_agg(r.risk_band ORDER BY sub.submitted_at DESC)
                     FILTER (WHERE sub.is_self_check))[1]) AS last_self_check_band
       FROM assignments a
       JOIN subjects s    ON s.id = a.subject_id AND s.is_published = true
       JOIN enrollments e ON e.subject_id = s.id AND e.student_id = $2
       LEFT JOIN submissions sub ON sub.assignment_id = a.id AND sub.student_id = $2
       LEFT JOIN risk_scores r   ON r.submission_id = sub.id
       WHERE a.subject_id = $1
       GROUP BY a.id
       ORDER BY a.due_at NULLS LAST, a.created_at`,
      [req.params.id, req.user.sub],
    );
    return res.json({ assignments: result.rows });
  } catch (error) {
    return next(error);
  }
});

async function importUsersFromCsv(rows, role) {
  const created = [];
  const updated = [];
  const unchanged = [];
  const skipped = [];
  const seenIds = new Set();
  const seenEmails = new Set();
  const pool = requirePool();

  for (const [index, account] of rows.entries()) {
    const { id_number: idNumber, full_name: fullName, email, program, year_level: yearLevel } = account || {};
    const normalizedId = typeof idNumber === 'string' || typeof idNumber === 'number' ? String(idNumber).trim() : '';
    const normalizedName = typeof fullName === 'string' ? fullName.trim() : '';
    const normalizedEmail = typeof email === 'string' ? email.trim() : '';
    const normalizedEmailKey = normalizedEmail.toLowerCase();
    const normalizedProgram = role === 'student' && typeof program === 'string' ? program.trim() || null : null;
    const normalizedYearLevel = role === 'student' && typeof yearLevel === 'string' ? yearLevel.trim() || null : null;
    const row = index + 2;

    const validationErrors = [];
    if (!normalizedId) validationErrors.push('ID number is required');
    else if (normalizedId.length > 20) validationErrors.push('ID number must be 20 characters or fewer');
    if (!normalizedName) validationErrors.push('Full name is required');
    else if (normalizedName.length > 255) validationErrors.push('Full name must be 255 characters or fewer');
    if (!normalizedEmail) validationErrors.push('Email is required');
    else if (normalizedEmail.length > 255 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      validationErrors.push('Email must be a valid address of 255 characters or fewer');
    }
    if (normalizedProgram && normalizedProgram.length > 255) validationErrors.push('Program must be 255 characters or fewer');
    if (normalizedYearLevel && normalizedYearLevel.length > 50) validationErrors.push('Year level must be 50 characters or fewer');
    if (validationErrors.length) {
      skipped.push({ row, id_number: normalizedId || null, email: normalizedEmail || null, reason: validationErrors.join('; ') });
      continue;
    }

    if (seenIds.has(normalizedId) || seenEmails.has(normalizedEmailKey)) {
      skipped.push({ row, id_number: normalizedId, email: normalizedEmail, reason: 'Duplicate ID number or email in this CSV' });
      continue;
    }
    seenIds.add(normalizedId);
    seenEmails.add(normalizedEmailKey);

    const existing = await pool.query(
      `SELECT id_number, email, role, full_name, program, year_level
       FROM users
       WHERE id_number = $1 OR lower(email) = lower($2)
       LIMIT 1`,
      [normalizedId, normalizedEmail],
    );
    if (existing.rows[0]) {
      const match = existing.rows[0];
      if (match.role !== role
        || match.id_number !== normalizedId
        || match.email.toLowerCase() !== normalizedEmailKey) {
        const reason = match.id_number === normalizedId
          ? 'ID number already belongs to a different account'
          : 'Email already belongs to a different account';
        skipped.push({ row, id_number: normalizedId, email: normalizedEmail, reason });
        continue;
      }

      if (role === 'student') {
        const nextProgram = normalizedProgram || match.program;
        const nextYearLevel = normalizedYearLevel || match.year_level;
        if (nextProgram === match.program && nextYearLevel === match.year_level) {
          unchanged.push({ id_number: normalizedId, email: normalizedEmail });
          continue;
        }
        const result = await pool.query(
          `UPDATE users
           SET program = $2, year_level = $3
           WHERE id_number = $1 AND role = $4
           RETURNING id, id_number, full_name, email, role, program, year_level`,
          [normalizedId, nextProgram, nextYearLevel, role],
        );
        if (result.rows[0]) updated.push(result.rows[0]);
      } else if (match.full_name === normalizedName) {
        unchanged.push({ id_number: normalizedId, email: normalizedEmail });
      } else {
        const result = await pool.query(
          `UPDATE users
           SET full_name = $2
           WHERE id_number = $1 AND role = $3
           RETURNING id, id_number, full_name, email, role`,
          [normalizedId, normalizedName, role],
        );
        if (result.rows[0]) updated.push(result.rows[0]);
      }
      continue;
    }

    const passwordHash = await bcrypt.hash('Passw0rd!', 10);
    const result = await pool.query(
      `INSERT INTO users (id_number, full_name, email, password_hash, role, program, year_level, must_change_password)
       VALUES ($1, $2, $3, $4, $5, $6, $7, true)
       ON CONFLICT DO NOTHING
       RETURNING id, id_number, full_name, email, role, program, year_level`,
      [normalizedId, normalizedName, normalizedEmail, passwordHash, role, normalizedProgram, normalizedYearLevel],
    );
    if (result.rows[0]) created.push(result.rows[0]);
    else skipped.push({ row, id_number: normalizedId, email: normalizedEmail, reason: 'ID number or email already exists' });
  }

  return {
    created,
    updated,
    unchanged,
    skipped,
    count: created.length,
    updated_count: updated.length,
    unchanged_count: unchanged.length,
    skipped_count: skipped.length,
  };
}

app.get('/api/admin/students', requireAuth, allowRoles('admin'), async (_req, res, next) => {
  try {
    const result = await requirePool().query(
      "SELECT id, id_number, full_name, email, program, year_level FROM users WHERE role = 'student' ORDER BY full_name",
    );
    return res.json({ students: result.rows });
  } catch (error) {
    return next(error);
  }
});

app.post('/api/admin/students/csv', requireAuth, allowRoles('admin'), async (req, res, next) => {
  const students = Array.isArray(req.body?.students) ? req.body.students : null;
  if (!students) return res.status(400).json({ error: 'students must be an array' });

  try {
    return res.status(201).json(await importUsersFromCsv(students, 'student'));
  } catch (error) {
    return next(error);
  }
});

app.post('/api/admin/instructors/csv', requireAuth, allowRoles('admin'), async (req, res, next) => {
  const instructors = Array.isArray(req.body?.instructors) ? req.body.instructors : null;
  if (!instructors) return res.status(400).json({ error: 'instructors must be an array' });

  try {
    return res.status(201).json(await importUsersFromCsv(instructors, 'instructor'));
  } catch (error) {
    return next(error);
  }
});

app.get('/api/admin/instructors', requireAuth, allowRoles('admin'), async (_req, res, next) => {
  try {
    const result = await requirePool().query(
      `SELECT u.id, u.full_name, u.email, COUNT(s.id)::int AS subject_count
       FROM users u
       LEFT JOIN subjects s ON s.instructor_id = u.id
       WHERE u.role = 'instructor'
       GROUP BY u.id, u.full_name, u.email
       ORDER BY u.full_name`,
    );
    return res.json({ instructors: result.rows });
  } catch (error) {
    return next(error);
  }
});

app.get('/api/admin/subjects', requireAuth, allowRoles('admin'), async (_req, res, next) => {
  try {
    const result = await requirePool().query(
      `SELECT s.id, s.subject_code, s.subject_title, s.school_year, s.semester, s.is_published, u.full_name AS instructor
       FROM subjects s
       JOIN users u ON u.id = s.instructor_id
       ORDER BY s.subject_code`,
    );
    return res.json({ subjects: result.rows });
  } catch (error) {
    return next(error);
  }
});

app.post('/api/admin/subjects', requireAuth, allowRoles('admin'), async (req, res, next) => {
  const { subject_code: code, subject_title: title, school_year: schoolYear, semester, instructor_id: instructorId } = req.body || {};
  if (!code || !title || !schoolYear || !/^\d{4}-\d{2}$/.test(schoolYear) || !['1st sem', '2nd sem', 'summer'].includes(semester) || !instructorId) {
    return res.status(400).json({ error: 'subject_code, subject_title, school_year (YYYY-YY), a valid semester (1st sem, 2nd sem, or Summer), and instructor_id are required' });
  }

  try {
    const result = await requirePool().query(
      `WITH created_subject AS (
         INSERT INTO subjects (instructor_id, subject_code, subject_title, school_year, semester)
         SELECT id, $2, $3, $4, $5
         FROM users
         WHERE id = $1 AND role = 'instructor'
         RETURNING id, subject_code, subject_title, school_year, semester, instructor_id, is_published, is_open, self_check_limit
       )
       SELECT s.id, s.subject_code, s.subject_title, s.school_year, s.semester, s.instructor_id,
              s.is_published, s.is_open, s.self_check_limit, u.full_name AS instructor
       FROM created_subject s
       JOIN users u ON u.id = s.instructor_id`,
      [instructorId, code, title, schoolYear, semester],
    );
    if (!result.rows[0]) return res.status(400).json({ error: 'Instructor not found' });
    return res.status(201).json({ subject: result.rows[0] });
  } catch (error) {
    return next(error);
  }
});

app.post('/api/admin/subjects/:id/enrollments', requireAuth, allowRoles('admin'), async (req, res, next) => {
  const { student_id: studentId } = req.body || {};
  if (!studentId) return res.status(400).json({ error: 'student_id is required' });

  try {
    const result = await requirePool().query(
      `INSERT INTO enrollments (student_id, subject_id)
       VALUES ($1, $2)
       ON CONFLICT (student_id, subject_id) DO NOTHING
       RETURNING id, enrolled_at`,
      [studentId, req.params.id],
    );
    if (!result.rows[0]) {
      return res.status(409).json({ error: 'Student is already enrolled in this subject' });
    }
    return res.status(201).json({ enrollment: result.rows[0] });
  } catch (error) {
    return next(error);
  }
});

app.get('/api/admin/enrollments', requireAuth, allowRoles('admin'), async (_req, res, next) => {
  try {
    const result = await requirePool().query(
      `SELECT e.id, e.enrolled_at,
              u.id AS student_id, u.full_name AS student_name, u.email AS student_email,
              s.id AS subject_id, s.subject_code, s.subject_title
       FROM enrollments e
       JOIN users u ON u.id = e.student_id
       JOIN subjects s ON s.id = e.subject_id
       ORDER BY e.enrolled_at DESC`,
    );
    return res.json({ enrollments: result.rows });
  } catch (error) {
    return next(error);
  }
});

app.get('/api/admin/subjects/:id/enrollments', requireAuth, allowRoles('admin'), async (req, res, next) => {
  try {
    const result = await requirePool().query(
      `SELECT e.id, u.full_name, u.email, e.enrolled_at
       FROM enrollments e
       JOIN users u ON u.id = e.student_id
       WHERE e.subject_id = $1
       ORDER BY u.full_name`,
      [req.params.id],
    );
    return res.json({ enrollments: result.rows });
  } catch (error) {
    return next(error);
  }
});

app.delete('/api/admin/enrollments/:id', requireAuth, allowRoles('admin'), async (req, res, next) => {
  try {
    const result = await requirePool().query(
      'DELETE FROM enrollments WHERE id = $1 RETURNING id',
      [req.params.id],
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'Enrollment not found' });
    return res.status(204).end();
  } catch (error) {
    return next(error);
  }
});

app.use((error, _req, res, _next) => {
  const isInvalidId = error.code === '22P02';
  const status = error.status || (isInvalidId ? 400 : 500);
  if (status === 500 || isInvalidId) console.error(error);
  const message = isInvalidId ? 'Invalid ID' : status === 500 ? 'Internal server error' : error.message;
  res.status(status).json({ error: message });
});