import { useState, useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import Papa from 'papaparse';
import { useAuth } from '../../context/AuthContext';
import api from '../../api/axios';

const ADMIN_TABS = ['students', 'faculty', 'subjects', 'enrollments'];
const STUDENTS_PER_PAGE = 10;
const SCHOOL_YEAR_OPTIONS = Array.from({ length: 5 }, (_, index) => {
  const startYear = new Date().getFullYear() + index;
  return `${startYear}-${String(startYear + 1).slice(-2)}`;
});

export default function AdminPanel() {
  const { user, logout } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [subjects, setSubjects] = useState([]);
  const [students, setStudents] = useState([]);
  const [instructors, setInstructors] = useState([]);
  const [enrollments, setEnrollments] = useState([]);

  const [selectedSubject, setSelectedSubject] = useState('');
  const [selectedStudents, setSelectedStudents] = useState([]);
  const [enrollmentStudentPage, setEnrollmentStudentPage] = useState(1);
  const [currentEnrollmentPage, setCurrentEnrollmentPage] = useState(1);
  const [currentEnrollmentSubjectFilter, setCurrentEnrollmentSubjectFilter] = useState('');
  const [enrollmentStudentFilter, setEnrollmentStudentFilter] = useState('');
  const [enrollmentView, setEnrollmentView] = useState('add');
  const [subjectView, setSubjectView] = useState('create');
  const [selectedInstructor, setSelectedInstructor] = useState('');
  const [programFilter, setProgramFilter] = useState('');
  const [yearLevelFilter, setYearLevelFilter] = useState('');
  const [studentPage, setStudentPage] = useState(1);
  const [subjectCode, setSubjectCode] = useState('');
  const [subjectTitle, setSubjectTitle] = useState('');
  const [schoolYear, setSchoolYear] = useState('');
  const [semester, setSemester] = useState('');
  const section = location.pathname.split('/').filter(Boolean)[1];
  const activeTab = ADMIN_TABS.includes(section) ? section : 'students';
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(true);

  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  useEffect(() => {
    fetchInitialData();
  }, []);

  useEffect(() => {
    if (!ADMIN_TABS.includes(section)) {
      navigate('/admin/students', { replace: true });
    }
  }, [navigate, section]);

  async function fetchInitialData() {
    try {
      setLoading(true);
      const [subjectsRes, studentsRes, instructorsRes, enrollmentsRes] = await Promise.all([
        api.get('/admin/subjects'),
        api.get('/admin/students'),
        api.get('/admin/instructors'),
        api.get('/admin/enrollments'),
      ]);
      setSubjects(subjectsRes.data.subjects || []);
      setStudents(studentsRes.data.students || []);
      setInstructors(instructorsRes.data.instructors || []);
      setEnrollments(enrollmentsRes.data.enrollments || []);
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to load admin panel data.');
    } finally {
      setLoading(false);
    }
  }

  async function handleCreateSubject(e) {
    e.preventDefault();
    if (!subjectCode || !subjectTitle || !schoolYear || !semester || !selectedInstructor) return;

    setError('');
    setSuccess('');
    setSubmitting(true);

    try {
      const res = await api.post('/admin/subjects', {
        subject_code: subjectCode,
        subject_title: subjectTitle,
        school_year: schoolYear,
        semester,
        instructor_id: selectedInstructor,
      });
      setSubjects((prev) => [...prev, res.data.subject]);
      setSubjectCode('');
      setSubjectTitle('');
      setSchoolYear('');
      setSemester('');
      setSelectedInstructor('');
      setSuccess('Subject created and assigned to the instructor.');
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to create subject.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleEnroll(e) {
    e.preventDefault();
    if (!selectedSubject || !selectedStudents.length) return;

    setError('');
    setSuccess('');
    setSubmitting(true);

    try {
      const results = await Promise.allSettled(selectedStudents.map((studentId) => (
        api.post(`/admin/subjects/${selectedSubject}/enrollments`, { student_id: studentId })
      )));
      const subject = subjects.find((item) => String(item.id) === selectedSubject);
      const successfulEnrollments = results.flatMap((result, index) => {
        if (result.status !== 'fulfilled') return [];
        const student = students.find((item) => String(item.id) === selectedStudents[index]);
        return [{
          ...result.value.data.enrollment,
          subject_id: subject.id,
          subject_code: subject.subject_code,
          subject_title: subject.subject_title,
          student_id: student.id,
          student_name: student.full_name,
          student_email: student.email,
        }];
      });
      const failedSelections = results.flatMap((result, index) => (
        result.status === 'rejected' ? [selectedStudents[index]] : []
      ));

      if (successfulEnrollments.length) {
        setEnrollments((prev) => [...successfulEnrollments, ...prev]);
        setSuccess(subject.is_published
          ? `${successfulEnrollments.length} student${successfulEnrollments.length === 1 ? '' : 's'} successfully enrolled.`
          : `Student${successfulEnrollments.length === 1 ? '' : 's'} enrolled, but this subject is a draft and won't appear in student accounts until the instructor publishes it.`);
      }

      if (failedSelections.length) {
        const firstFailure = results.find((result) => result.status === 'rejected');
        const message = firstFailure.reason?.response?.data?.message
          || firstFailure.reason?.response?.data?.error
          || 'Please try again.';
        setError(`Could not enroll ${failedSelections.length} student${failedSelections.length === 1 ? '' : 's'}. ${message}`);
        setSelectedStudents(failedSelections);
      } else {
        setSelectedSubject('');
        setSelectedStudents([]);
      }
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to enroll students.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleEnrollmentCSVUpload(e) {
    const file = e.target.files?.[0];
    if (!file) return;

    setError('');
    setSuccess('');
    setSubmitting(true);

    try {
      const parsed = Papa.parse(await file.text(), {
        header: true,
        skipEmptyLines: 'greedy',
        transformHeader: (header) => header.trim().toLowerCase(),
      });
      if (parsed.errors.length) throw new Error(parsed.errors[0].message);
      if (!parsed.meta.fields?.includes('id_number')) {
        throw new Error('CSV must include an id_number column.');
      }

      const studentByIdNumber = new Map(students.map((student) => [
        String(student.id_number).trim(),
        student,
      ]));
      const idNumbers = [...new Set(parsed.data.map((row) => row.id_number.trim()).filter(Boolean))];
      if (!idNumbers.length) throw new Error('CSV contains no student ID numbers.');

      const matchedStudents = idNumbers
        .map((idNumber) => studentByIdNumber.get(idNumber))
        .filter(Boolean);
      const unknownIdNumbers = idNumbers.filter((idNumber) => !studentByIdNumber.has(idNumber));
      if (!matchedStudents.length) throw new Error('No CSV student ID numbers match existing students.');

      const alreadyEnrolled = new Set(enrollments
        .filter((enrollment) => String(enrollment.subject_id) === selectedSubject)
        .map((enrollment) => String(enrollment.student_id)));
      const studentsToEnroll = matchedStudents.filter((student) => !alreadyEnrolled.has(String(student.id)));
      const results = await Promise.allSettled(studentsToEnroll.map((student) => (
        api.post(`/admin/subjects/${selectedSubject}/enrollments`, { student_id: student.id })
      )));
      const successfulEnrollments = results.flatMap((result, index) => {
        if (result.status !== 'fulfilled') return [];
        const student = studentsToEnroll[index];
        const subject = subjects.find((item) => String(item.id) === selectedSubject);
        return [{
          ...result.value.data.enrollment,
          subject_id: subject.id,
          subject_code: subject.subject_code,
          subject_title: subject.subject_title,
          student_id: student.id,
          student_name: student.full_name,
          student_email: student.email,
        }];
      });
      const failedResults = results.filter((result) => result.status === 'rejected');

      if (successfulEnrollments.length) {
        setEnrollments((current) => [...successfulEnrollments, ...current]);
      }
      const alreadyEnrolledCount = matchedStudents.length - studentsToEnroll.length;
      if (successfulEnrollments.length || alreadyEnrolledCount) {
        setSuccess(`${successfulEnrollments.length} enrolled, ${alreadyEnrolledCount} already enrolled.`);
      }

      const errorDetails = [];
      if (unknownIdNumbers.length) {
        errorDetails.push(`${unknownIdNumbers.length} student ID${unknownIdNumbers.length === 1 ? '' : 's'} not found`);
      }
      if (failedResults.length) {
        const reason = failedResults[0].reason?.response?.data?.error
          || failedResults[0].reason?.response?.data?.message
          || 'Please try again.';
        errorDetails.push(`${failedResults.length} enrollment${failedResults.length === 1 ? '' : 's'} failed: ${reason}`);
      }
      if (errorDetails.length) setError(errorDetails.join('. '));
    } catch (err) {
      setError(err.response?.data?.error || err.message || 'Failed to import enrollment CSV.');
    } finally {
      setSubmitting(false);
      e.target.value = '';
    }
  }

  async function handleCSVUpload(e, accountType) {
    const file = e.target.files?.[0];
    if (!file) return;

    setError('');
    setSuccess('');
    setSubmitting(true);
    try {
      const text = await file.text();
      const parsed = Papa.parse(text, {
        header: true,
        skipEmptyLines: 'greedy',
        transformHeader: (header) => header.trim().toLowerCase(),
      });
      if (parsed.errors.length) throw new Error(parsed.errors[0].message);

      const requiredHeaders = ['id_number', 'full_name', 'email'];
      const missingHeaders = requiredHeaders.filter((header) => !parsed.meta.fields?.includes(header));
      if (missingHeaders.length) {
        throw new Error(`CSV is missing required columns: ${missingHeaders.join(', ')}`);
      }

      const accountsToImport = parsed.data.map((row) => Object.fromEntries(
        Object.entries(row).map(([key, value]) => [key, value.trim()]),
      ));
      if (!accountsToImport.length) throw new Error('CSV contains no account rows.');

      const collection = accountType === 'faculty' ? 'instructors' : 'students';
      const response = await api.post(`/admin/${collection}/csv`, { [collection]: accountsToImport });
      await fetchInitialData();
      const { count, updated_count: updatedCount, unchanged_count: unchangedCount, skipped_count: skippedCount } = response.data;
      const label = accountType === 'faculty' ? 'Faculty' : 'Students';
      setSuccess(`${label}: ${count} added, ${updatedCount} updated, ${unchangedCount} unchanged, ${skippedCount} skipped.`);
      const skippedRows = response.data.skipped || [];
      setError(skippedRows.length
        ? skippedRows.slice(0, 5).map((row) => `Row ${row.row}: ${row.reason}`).join(' | ')
          + (skippedRows.length > 5 ? ` | and ${skippedRows.length - 5} more` : '')
        : '');
    } catch (err) {
      setError(err.response?.data?.error || err.message || `Failed to import ${accountType}.`);
    } finally {
      setSubmitting(false);
      e.target.value = '';
    }
  }

  const programs = [...new Set(students.map((student) => student.program).filter(Boolean))].sort();
  const yearLevels = [...new Set(students.map((student) => student.year_level).filter(Boolean))].sort();
  const filteredStudents = students.filter((student) => (
    (!programFilter || student.program === programFilter)
    && (!yearLevelFilter || student.year_level === yearLevelFilter)
  ));
  const studentPageCount = Math.ceil(filteredStudents.length / STUDENTS_PER_PAGE);
  const paginatedStudents = filteredStudents.slice(
    (studentPage - 1) * STUDENTS_PER_PAGE,
    studentPage * STUDENTS_PER_PAGE,
  );
  const filteredEnrollmentStudents = students.filter((student) => (
    (student.full_name || '').toLowerCase().includes(enrollmentStudentFilter.trim().toLowerCase())
  ));
  const enrollmentStudentPageCount = Math.ceil(filteredEnrollmentStudents.length / STUDENTS_PER_PAGE);
  const paginatedEnrollmentStudents = filteredEnrollmentStudents.slice(
    (enrollmentStudentPage - 1) * STUDENTS_PER_PAGE,
    enrollmentStudentPage * STUDENTS_PER_PAGE,
  );
  const filteredCurrentEnrollments = enrollments.filter((enrollment) => (
    !currentEnrollmentSubjectFilter
    || String(enrollment.subject_id) === currentEnrollmentSubjectFilter
  ));
  const currentEnrollmentPageCount = Math.ceil(filteredCurrentEnrollments.length / STUDENTS_PER_PAGE);
  const paginatedEnrollments = filteredCurrentEnrollments.slice(
    (currentEnrollmentPage - 1) * STUDENTS_PER_PAGE,
    currentEnrollmentPage * STUDENTS_PER_PAGE,
  );
  const currentPageStudentIds = paginatedEnrollmentStudents.map((student) => String(student.id));
  const allCurrentPageStudentsSelected = currentPageStudentIds.length > 0
    && currentPageStudentIds.every((studentId) => selectedStudents.includes(studentId));

  return (
    <div className={`admin-layout flex min-h-screen bg-background text-primary ${isSidebarCollapsed ? 'admin-sidebar-collapsed' : ''}`}>
      <aside className="admin-sidebar w-52 shrink-0 bg-white border-r border-border-standard p-4 flex flex-col">
        <button
          type="button"
          className="admin-brand flex items-center gap-2 font-bold text-lg mb-8"
          onClick={() => setIsSidebarCollapsed((value) => !value)}
          aria-label={isSidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          title={isSidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        >
          <img src="/origintrace-logo-home.png" alt="OriginTrace logo" className="brand-logo mini-logo" />
          <span className="admin-sidebar-label">OriginTrace</span>
        </button>
        <nav className="space-y-1" aria-label="Admin sections">
          {[
            ['students', 'Students', 'groups'],
            ['faculty', 'Faculty', 'school'],
            ['subjects', 'Subjects', 'menu_book'],
            ['enrollments', 'Enrollments', 'how_to_reg'],
          ].map(([tab, label, icon]) => (
            <button
              key={tab}
              type="button"
              onClick={() => navigate(`/admin/${tab}`)}
              aria-current={activeTab === tab ? 'page' : undefined}
              className={`admin-nav-item w-full text-left px-3 py-2 rounded-lg text-sm font-semibold ${activeTab === tab ? 'bg-secondary text-white' : 'text-slate-text-secondary hover:bg-surface-container-low'}`}
              title={isSidebarCollapsed ? label : undefined}
            >
              <span className="material-symbols-outlined" aria-hidden="true">{icon}</span>
              <span className="admin-sidebar-label">{label}</span>
            </button>
          ))}
        </nav>
        <div className="mt-auto pt-8">
          <p className="admin-user-label text-xs text-slate-text-muted mb-2">Admin: {user?.full_name || 'Admin'}</p>
          <button type="button" onClick={logout} className="admin-nav-item w-full text-left px-3 py-2 text-sm font-bold text-secondary hover:bg-surface-container-low rounded-lg" title={isSidebarCollapsed ? 'Sign out' : undefined}>
            <span className="material-symbols-outlined" aria-hidden="true">logout</span>
            <span className="admin-sidebar-label">Logout</span>
          </button>
        </div>
      </aside>

      <main className="flex-1 p-6">
        <div className="max-w-5xl mx-auto">
        <h2 className="text-xl font-bold mb-1">Admin panel</h2>
        <p className="text-sm text-slate-text-muted mb-6">Manage students, subjects, and enrollments.</p>

        {error && (
          <div className="bg-risk-high/10 text-risk-high text-sm font-semibold px-4 py-2 rounded-lg mb-4">
            {error}
          </div>
        )}
        {success && (
          <div className="bg-risk-low/10 text-risk-low text-sm font-semibold px-4 py-2 rounded-lg mb-4">
            {success}
          </div>
        )}

        {activeTab === 'students' && (
          <section>
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-bold text-sm">Students</h3>
              <label className="bg-secondary text-white px-4 py-2 rounded-lg text-sm font-bold cursor-pointer hover:opacity-90">
                Import CSV
                <input type="file" accept=".csv" onChange={(event) => handleCSVUpload(event, 'students')} disabled={submitting || loading} className="hidden" />
              </label>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-4">
              <select
                aria-label="Filter students by program"
                value={programFilter}
                onChange={(e) => {
                  setProgramFilter(e.target.value);
                  setStudentPage(1);
                }}
                disabled={loading}
                className="w-full border border-border-standard rounded-lg px-3 py-2 text-sm bg-white"
              >
                <option value="">All programs</option>
                {programs.map((program) => <option key={program} value={program}>{program}</option>)}
              </select>
              <select
                aria-label="Filter students by year level"
                value={yearLevelFilter}
                onChange={(e) => {
                  setYearLevelFilter(e.target.value);
                  setStudentPage(1);
                }}
                disabled={loading}
                className="w-full border border-border-standard rounded-lg px-3 py-2 text-sm bg-white"
              >
                <option value="">All year levels</option>
                {yearLevels.map((yearLevel) => <option key={yearLevel} value={yearLevel}>{yearLevel}</option>)}
              </select>
            </div>
            {loading ? (
              <p className="text-sm text-slate-text-muted">Loading students…</p>
            ) : (
              <div className="bg-white border border-border-standard rounded-xl overflow-hidden shadow-sm">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-surface-container-low border-b border-border-standard">
                      <th className="text-left px-4 py-2 font-semibold text-slate-text-muted">ID number</th>
                      <th className="text-left px-4 py-2 font-semibold text-slate-text-muted">Full name</th>
                      <th className="text-left px-4 py-2 font-semibold text-slate-text-muted">Email</th>
                      <th className="text-left px-4 py-2 font-semibold text-slate-text-muted">Program</th>
                      <th className="text-left px-4 py-2 font-semibold text-slate-text-muted">Year level</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border-standard">
                    {paginatedStudents.map((student) => (
                      <tr key={student.id}>
                        <td className="px-4 py-2">{student.id_number}</td>
                        <td className="px-4 py-2">{student.full_name}</td>
                        <td className="px-4 py-2">{student.email}</td>
                        <td className="px-4 py-2">{student.program || '—'}</td>
                        <td className="px-4 py-2">{student.year_level || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!filteredStudents.length && <p className="p-6 text-sm text-slate-text-muted">No students match the selected filters.</p>}
                {studentPageCount > 1 && (
                  <div className="flex items-center justify-between border-t border-border-standard px-4 py-3">
                    <p className="text-sm text-slate-text-muted" aria-live="polite">
                      Showing {(studentPage - 1) * STUDENTS_PER_PAGE + 1}–{Math.min(studentPage * STUDENTS_PER_PAGE, filteredStudents.length)} of {filteredStudents.length} students
                    </p>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setStudentPage((page) => page - 1)}
                        disabled={studentPage === 1}
                        className="border border-border-standard rounded-lg px-3 py-1.5 text-sm font-semibold disabled:opacity-50"
                        aria-label="Previous students page"
                      >
                        Previous
                      </button>
                      <span className="text-sm text-slate-text-muted" aria-label={`Page ${studentPage} of ${studentPageCount}`}>
                        {studentPage} / {studentPageCount}
                      </span>
                      <button
                        type="button"
                        onClick={() => setStudentPage((page) => page + 1)}
                        disabled={studentPage === studentPageCount}
                        className="border border-border-standard rounded-lg px-3 py-1.5 text-sm font-semibold disabled:opacity-50"
                        aria-label="Next students page"
                      >
                        Next
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>
        )}

        {activeTab === 'subjects' && (
          <section>
            <div className="flex gap-2 border-b border-border-standard mb-5" role="group" aria-label="Subject views">
              <button
                type="button"
                id="create-subject-tab"
                aria-pressed={subjectView === 'create'}
                aria-controls="create-subject-panel"
                onClick={() => setSubjectView('create')}
                className={`px-4 py-2 text-sm font-semibold border-b-2 ${subjectView === 'create' ? 'border-secondary text-secondary' : 'border-transparent text-slate-text-muted hover:text-primary'}`}
              >
                Create subject
              </button>
              <button
                type="button"
                id="subjects-list-tab"
                aria-pressed={subjectView === 'list'}
                aria-controls="subjects-list-panel"
                onClick={() => setSubjectView('list')}
                className={`px-4 py-2 text-sm font-semibold border-b-2 ${subjectView === 'list' ? 'border-secondary text-secondary' : 'border-transparent text-slate-text-muted hover:text-primary'}`}
              >
                Subjects ({subjects.length})
              </button>
            </div>
            {subjectView === 'create' && (
            <form
              id="create-subject-panel"
              role="region"
              aria-labelledby="create-subject-tab"
              onSubmit={handleCreateSubject}
              className="bg-white border border-border-standard rounded-xl p-5 mb-6 shadow-sm space-y-3"
            >
              <h3 className="font-bold text-sm">Create subject</h3>
              <input
                type="text"
                placeholder="Subject code (e.g. CS101)"
                value={subjectCode}
                onChange={(e) => setSubjectCode(e.target.value)}
                required
                disabled={submitting || loading}
                className="w-full border border-border-standard rounded-lg px-3 py-2 text-sm"
              />
              <input
                type="text"
                placeholder="Subject title"
                value={subjectTitle}
                onChange={(e) => setSubjectTitle(e.target.value)}
                required
                disabled={submitting || loading}
                className="w-full border border-border-standard rounded-lg px-3 py-2 text-sm"
              />
              <select
                aria-label="School year"
                value={schoolYear}
                onChange={(e) => setSchoolYear(e.target.value)}
                required
                disabled={submitting || loading}
                className="w-full border border-border-standard rounded-lg px-3 py-2 text-sm"
              >
                <option value="">-- Select school year --</option>
                {SCHOOL_YEAR_OPTIONS.map((year) => (
                  <option key={year} value={year}>{year}</option>
                ))}
              </select>
              <select
                value={semester}
                onChange={(e) => setSemester(e.target.value)}
                required
                disabled={submitting || loading}
                className="w-full border border-border-standard rounded-lg px-3 py-2 text-sm"
              >
                <option value="">-- Select semester --</option>
                <option value="1st sem">1st sem</option>
                <option value="2nd sem">2nd sem</option>
                <option value="summer">Summer</option>
              </select>
              <select
                value={selectedInstructor}
                onChange={(e) => setSelectedInstructor(e.target.value)}
                required
                disabled={submitting || loading}
                className="w-full border border-border-standard rounded-lg px-3 py-2 text-sm"
              >
                <option value="">-- Assign instructor --</option>
                {instructors.map((instructor) => (
                  <option key={instructor.id} value={instructor.id}>
                    {instructor.full_name} ({instructor.email})
                  </option>
                ))}
              </select>
              <button
                type="submit"
                disabled={submitting || loading}
                className="w-full bg-secondary text-white py-2.5 rounded-lg text-sm font-bold hover:opacity-90 transition disabled:opacity-50"
              >
                {submitting ? 'Creating…' : 'Create subject'}
              </button>
            </form>
            )}
            {subjectView === 'list' && (
            <div id="subjects-list-panel" role="region" aria-labelledby="subjects-list-tab">
            <h3 className="font-bold text-sm mb-4">Subjects</h3>
            <div className="bg-white border border-border-standard rounded-xl overflow-hidden shadow-sm">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-surface-container-low border-b border-border-standard">
                    <th className="text-left px-4 py-2 font-semibold text-slate-text-muted">Subject code</th>
                    <th className="text-left px-4 py-2 font-semibold text-slate-text-muted">Title</th>
                    <th className="text-left px-4 py-2 font-semibold text-slate-text-muted">School year</th>
                    <th className="text-left px-4 py-2 font-semibold text-slate-text-muted">Semester</th>
                    <th className="text-left px-4 py-2 font-semibold text-slate-text-muted">Instructor</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border-standard">
                  {subjects.map((subject) => (
                    <tr key={subject.id}>
                      <td className="px-4 py-2">{subject.subject_code}</td>
                      <td className="px-4 py-2">{subject.subject_title}</td>
                      <td className="px-4 py-2">{subject.school_year || '—'}</td>
                      <td className="px-4 py-2">{subject.semester || '—'}</td>
                      <td className="px-4 py-2">{subject.instructor || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {!subjects.length && <p className="p-6 text-sm text-slate-text-muted">No subjects found.</p>}
            </div>
            </div>
            )}
          </section>
        )}

        {activeTab === 'faculty' && (
          <section>
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-bold text-sm">Faculty</h3>
              <label className="bg-secondary text-white px-4 py-2 rounded-lg text-sm font-bold cursor-pointer hover:opacity-90">
                Import CSV
                <input type="file" accept=".csv" onChange={(event) => handleCSVUpload(event, 'faculty')} disabled={submitting || loading} className="hidden" />
              </label>
            </div>
            {loading ? (
              <p className="text-sm text-slate-text-muted">Loading faculty…</p>
            ) : (
              <div className="bg-white border border-border-standard rounded-xl overflow-hidden shadow-sm">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-surface-container-low border-b border-border-standard">
                      <th className="text-left px-4 py-2 font-semibold text-slate-text-muted">Full name</th>
                      <th className="text-left px-4 py-2 font-semibold text-slate-text-muted">Email</th>
                      <th className="text-left px-4 py-2 font-semibold text-slate-text-muted">Assigned subjects</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border-standard">
                    {instructors.map((instructor) => (
                      <tr key={instructor.id}>
                        <td className="px-4 py-2">{instructor.full_name}</td>
                        <td className="px-4 py-2">{instructor.email}</td>
                        <td className="px-4 py-2">{instructor.subject_count || 0}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!instructors.length && <p className="p-6 text-sm text-slate-text-muted">No faculty found.</p>}
              </div>
            )}
          </section>
        )}

        {activeTab === 'enrollments' && (
          <section>
            <div className="flex gap-2 border-b border-border-standard mb-5" role="group" aria-label="Enrollment views">
              <button
                type="button"
                id="enroll-students-tab"
                aria-pressed={enrollmentView === 'add'}
                aria-controls="enroll-students-panel"
                onClick={() => setEnrollmentView('add')}
                className={`px-4 py-2 text-sm font-semibold border-b-2 ${enrollmentView === 'add' ? 'border-secondary text-secondary' : 'border-transparent text-slate-text-muted hover:text-primary'}`}
              >
                Enroll students
              </button>
              <button
                type="button"
                id="current-enrollments-tab"
                aria-pressed={enrollmentView === 'current'}
                aria-controls="current-enrollments-panel"
                onClick={() => setEnrollmentView('current')}
                className={`px-4 py-2 text-sm font-semibold border-b-2 ${enrollmentView === 'current' ? 'border-secondary text-secondary' : 'border-transparent text-slate-text-muted hover:text-primary'}`}
              >
                Current enrollments ({enrollments.length})
              </button>
            </div>
            {enrollmentView === 'add' && (
            <form
              id="enroll-students-panel"
              role="region"
              aria-labelledby="enroll-students-tab"
              onSubmit={handleEnroll}
              className="bg-white border border-border-standard rounded-xl p-5 mb-6 shadow-sm space-y-3"
            >
              <div className="flex items-center justify-between gap-3">
                <h3 className="font-bold text-sm">Enroll students</h3>
                <label
                  title="CSV must include an id_number column for existing students."
                  className={`bg-secondary text-white px-4 py-2 rounded-lg text-sm font-bold ${selectedSubject && !submitting && !loading ? 'cursor-pointer hover:opacity-90' : 'cursor-not-allowed opacity-50'}`}
                >
                  Import CSV
                  <input
                    type="file"
                    accept=".csv,text/csv"
                    aria-label="Import enrollment CSV"
                    onChange={handleEnrollmentCSVUpload}
                    disabled={!selectedSubject || submitting || loading}
                    className="hidden"
                  />
                </label>
              </div>
              <div>
                <label htmlFor="subject-select" className="text-xs font-semibold text-slate-text-secondary block mb-1">
                  Select subject
                </label>
                <select
                  id="subject-select"
                  value={selectedSubject}
                  onChange={(e) => setSelectedSubject(e.target.value)}
                  required
                  disabled={submitting || loading}
                  className="w-full border border-border-standard rounded-lg px-3 py-2 text-sm"
                >
                  <option value="">-- Choose subject --</option>
                  {subjects.map((sub) => (
                    <option key={sub.id} value={sub.id}>
                      {sub.subject_code} - {sub.subject_title}{sub.is_published ? '' : ' (Draft - hidden from students until published)'}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <div className="flex flex-col gap-2 mb-2 sm:flex-row sm:items-center sm:justify-between">
                  <p className="text-xs font-semibold text-slate-text-secondary">
                    Select students ({selectedStudents.length} selected)
                  </p>
                  <input
                    type="search"
                    aria-label="Search students by name"
                    placeholder="Search by student name/I.D."
                    value={enrollmentStudentFilter}
                    onChange={(event) => {
                      setEnrollmentStudentFilter(event.target.value);
                      setEnrollmentStudentPage(1);
                    }}
                    disabled={submitting || loading}
                    className="w-full sm:w-72 border border-border-standard rounded-lg px-3 py-2 text-sm bg-white"
                  />
                </div>
                <div className="bg-white border border-border-standard rounded-xl overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="bg-surface-container-low border-b border-border-standard">
                          <th className="w-10 px-4 py-2 text-left">
                            <input
                              type="checkbox"
                              checked={allCurrentPageStudentsSelected}
                              onChange={(event) => {
                                const { checked } = event.target;
                                const pageStudentIds = new Set(currentPageStudentIds);
                                setSelectedStudents((current) => (
                                  checked
                                    ? [...new Set([...current, ...currentPageStudentIds])]
                                    : current.filter((studentId) => !pageStudentIds.has(studentId))
                                ));
                              }}
                              disabled={submitting || loading || !currentPageStudentIds.length}
                              aria-label="Select all students on this page"
                            />
                          </th>
                          <th className="text-left px-4 py-2 font-semibold text-slate-text-muted">ID number</th>
                          <th className="text-left px-4 py-2 font-semibold text-slate-text-muted">Full name</th>
                          <th className="text-left px-4 py-2 font-semibold text-slate-text-muted">Email</th>
                          <th className="text-left px-4 py-2 font-semibold text-slate-text-muted">Program</th>
                          <th className="text-left px-4 py-2 font-semibold text-slate-text-muted">Year level</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border-standard">
                        {paginatedEnrollmentStudents.map((student) => {
                          const studentId = String(student.id);
                          return (
                            <tr key={student.id}>
                              <td className="px-4 py-2">
                                <input
                                  type="checkbox"
                                  checked={selectedStudents.includes(studentId)}
                                  onChange={(event) => {
                                    const { checked } = event.target;
                                    setSelectedStudents((current) => (
                                      checked
                                        ? [...current, studentId]
                                        : current.filter((id) => id !== studentId)
                                    ));
                                  }}
                                  disabled={submitting || loading}
                                  aria-label={`Select ${student.full_name}`}
                                />
                              </td>
                              <td className="px-4 py-2">{student.id_number}</td>
                              <td className="px-4 py-2">{student.full_name}</td>
                              <td className="px-4 py-2">{student.email}</td>
                              <td className="px-4 py-2">{student.program || '—'}</td>
                              <td className="px-4 py-2">{student.year_level || '—'}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  {!filteredEnrollmentStudents.length && (
                    <p className="p-6 text-sm text-slate-text-muted">
                      {students.length ? 'No students match that name.' : 'No students found.'}
                    </p>
                  )}
                  {filteredEnrollmentStudents.length > 0 && (
                    <div className="flex items-center justify-between border-t border-border-standard px-4 py-3">
                      <p className="text-sm text-slate-text-muted" aria-live="polite">
                        Showing {(enrollmentStudentPage - 1) * STUDENTS_PER_PAGE + 1}–{Math.min(enrollmentStudentPage * STUDENTS_PER_PAGE, filteredEnrollmentStudents.length)} of {filteredEnrollmentStudents.length} students
                      </p>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setEnrollmentStudentPage((page) => page - 1)}
                          disabled={enrollmentStudentPage === 1}
                          className="border border-border-standard rounded-lg px-3 py-1.5 text-sm font-semibold disabled:opacity-50"
                          aria-label="Previous enrollment students page"
                        >
                          Previous
                        </button>
                        <span className="text-sm text-slate-text-muted" aria-label={`Page ${enrollmentStudentPage} of ${enrollmentStudentPageCount}`}>
                          {enrollmentStudentPage} / {enrollmentStudentPageCount}
                        </span>
                        <button
                          type="button"
                          onClick={() => setEnrollmentStudentPage((page) => page + 1)}
                          disabled={enrollmentStudentPage === enrollmentStudentPageCount}
                          className="border border-border-standard rounded-lg px-3 py-1.5 text-sm font-semibold disabled:opacity-50"
                          aria-label="Next enrollment students page"
                        >
                          Next
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <button
                type="submit"
                disabled={submitting || loading || !selectedStudents.length}
                className="w-full bg-secondary text-white py-2.5 rounded-lg text-sm font-bold hover:opacity-90 transition disabled:opacity-50"
              >
                {submitting ? 'Enrolling…' : 'Enroll students'}
              </button>
            </form>
            )}

            {enrollmentView === 'current' && (
              <div id="current-enrollments-panel" role="region" aria-labelledby="current-enrollments-tab">
        <div className="flex flex-col gap-2 mb-3 sm:flex-row sm:items-center sm:justify-between">
          <h3 className="font-bold text-sm">Current enrollments</h3>
          <select
            aria-label="Filter enrollments by subject or course"
            value={currentEnrollmentSubjectFilter}
            onChange={(event) => {
              setCurrentEnrollmentSubjectFilter(event.target.value);
              setCurrentEnrollmentPage(1);
            }}
            disabled={loading}
            className="w-full sm:w-80 border border-border-standard rounded-lg px-3 py-2 text-sm bg-white"
          >
            <option value="">All subjects/courses</option>
            {subjects.map((subject) => (
              <option key={subject.id} value={subject.id}>
                {subject.subject_code} - {subject.subject_title}
              </option>
            ))}
          </select>
        </div>
        {loading ? (
          <p className="text-sm text-slate-text-muted">Loading enrollments…</p>
        ) : enrollments.length === 0 ? (
          <div className="border border-dashed border-border-standard rounded-xl p-8 text-center text-sm text-slate-text-muted">
            No enrollments yet.
          </div>
        ) : filteredCurrentEnrollments.length === 0 ? (
          <div className="border border-dashed border-border-standard rounded-xl p-8 text-center text-sm text-slate-text-muted">
            No enrollments found for this subject/course.
          </div>
        ) : (
          <div className="bg-white border border-border-standard rounded-xl overflow-hidden shadow-sm">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-surface-container-low border-b border-border-standard">
                  <th className="text-left px-4 py-2 font-semibold text-slate-text-muted">Student name</th>
                  <th className="text-left px-4 py-2 font-semibold text-slate-text-muted">Email</th>
                  <th className="text-left px-4 py-2 font-semibold text-slate-text-muted">Subject</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-standard">
                {paginatedEnrollments.map((item) => (
                  <tr key={item.id}>
                    <td className="px-4 py-2">{item.student_name || item.student_id}</td>
                    <td className="px-4 py-2">{item.student_email || 'N/A'}</td>
                    <td className="px-4 py-2">{item.subject_code ? `${item.subject_code} - ${item.subject_title}` : item.subject_id}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {filteredCurrentEnrollments.length > 0 && (
              <div className="flex items-center justify-between border-t border-border-standard px-4 py-3">
                <p className="text-sm text-slate-text-muted" aria-live="polite">
                  Showing {(currentEnrollmentPage - 1) * STUDENTS_PER_PAGE + 1}–{Math.min(currentEnrollmentPage * STUDENTS_PER_PAGE, filteredCurrentEnrollments.length)} of {filteredCurrentEnrollments.length} enrollments
                </p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setCurrentEnrollmentPage((page) => page - 1)}
                    disabled={currentEnrollmentPage === 1}
                    className="border border-border-standard rounded-lg px-3 py-1.5 text-sm font-semibold disabled:opacity-50"
                    aria-label="Previous enrollments page"
                  >
                    Previous
                  </button>
                  <span className="text-sm text-slate-text-muted" aria-label={`Page ${currentEnrollmentPage} of ${currentEnrollmentPageCount}`}>
                    {currentEnrollmentPage} / {currentEnrollmentPageCount}
                  </span>
                  <button
                    type="button"
                    onClick={() => setCurrentEnrollmentPage((page) => page + 1)}
                    disabled={currentEnrollmentPage === currentEnrollmentPageCount}
                    className="border border-border-standard rounded-lg px-3 py-1.5 text-sm font-semibold disabled:opacity-50"
                    aria-label="Next enrollments page"
                  >
                    Next
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
              </div>
            )}
          </section>
        )}
        </div>
      </main>
    </div>
  );
}
