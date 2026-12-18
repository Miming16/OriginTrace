ALTER TABLE subjects
    DROP CONSTRAINT subjects_semester_valid;

ALTER TABLE subjects
    ADD CONSTRAINT subjects_semester_valid
    CHECK (semester IS NULL OR semester IN ('1st sem', '2nd sem', 'summer'));
