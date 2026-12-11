ALTER TABLE submissions
    DROP CONSTRAINT IF EXISTS submissions_language_check;

ALTER TABLE submissions
    ADD CONSTRAINT submissions_language_check
    CHECK (language IN ('c', 'java', 'python', 'php'));