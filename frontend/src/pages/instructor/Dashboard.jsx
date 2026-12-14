import { useState, useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import api, { analysisApi } from '../../api/axios';

const NAV_ITEMS = [
  { key: 'dashboard', label: 'Dashboard', icon: 'dashboard' },
  { key: 'courses', label: 'Courses', icon: 'school' },
  { key: 'flags', label: 'Flags', icon: 'flag' },
  { key: 'settings', label: 'Account', icon: 'settings' },
];

const INSTRUCTOR_TABS = NAV_ITEMS.map((item) => item.key);

const DEFAULT_COLLABORATOR_REQUESTS = {
  cs101: [
    { id: 'request-sarah', name: 'Sarah Connor', initials: 'SC', assignment: 'Lab 5', repository: 'github.com/sconnor/cs101-lab5', language: 'Python', invited: 'Invited 2h ago' },
    { id: 'request-james', name: 'James Reyes', initials: 'JR', assignment: 'Lab 4', repository: 'github.com/jreyes/cs101-lab4', language: 'C', invited: 'Invited 5h ago' },
  ],
};

const RISK_META = {
  LOW: { cls: 'risk-low', text: 'text-risk-low' },
  MEDIUM: { cls: 'risk-medium', text: 'text-risk-medium' },
  HIGH: { cls: 'risk-high', text: 'text-risk-high' },
};

async function writeFileToDirectory(directory, relativePath, contents) {
  const parts = relativePath.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..' || part.includes('\\'))) {
    throw new Error('The export contains an invalid file path.');
  }

  let currentDirectory = directory;
  for (const part of parts.slice(0, -1)) {
    currentDirectory = await currentDirectory.getDirectoryHandle(part, { create: true });
  }
  const fileHandle = await currentDirectory.getFileHandle(parts[parts.length - 1], { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(contents);
  await writable.close();
}

async function saveZipFile(blob, filename) {
  if (typeof window.showSaveFilePicker === 'function') {
    const handle = await window.showSaveFilePicker({
      suggestedName: filename,
      types: [{ description: 'ZIP archive', accept: { 'application/zip': ['.zip'] } }],
    });
    const writable = await handle.createWritable();
    await writable.write(blob);
    await writable.close();
    return;
  }

  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

export default function InstructorDashboard() {
  const { user, logout } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const section = location.pathname.split('/').filter(Boolean)[1];
  const activeNav = INSTRUCTOR_TABS.includes(section) ? section : 'dashboard';
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(true);
  const [isCourseMenuOpen, setIsCourseMenuOpen] = useState(false);
  const [isAccountMenuOpen, setIsAccountMenuOpen] = useState(false);
  const [accountSection, setAccountSection] = useState('profile');
  const [isGitHubConnected, setIsGitHubConnected] = useState(false);
  const [trackDevice, setTrackDevice] = useState(true);

  const [submissions, setSubmissions] = useState([]);
  const [courses, setCourses] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [detailData, setDetailData] = useState(null);
  const [selectedCourse, setSelectedCourse] = useState(null);
  const [selectedAssignment, setSelectedAssignment] = useState(null);
  const [selectedAssignmentSubmission, setSelectedAssignmentSubmission] = useState(null);
  const [showCollaboratorRequestsPage, setShowCollaboratorRequestsPage] = useState(false);
  const [showNewAssignmentPage, setShowNewAssignmentPage] = useState(false);
  const [collaboratorRequests, setCollaboratorRequests] = useState(DEFAULT_COLLABORATOR_REQUESTS);
  const [assignmentFilter, setAssignmentFilter] = useState('all');
  const [courseCollaborators, setCourseCollaborators] = useState({});
  const [assignments, setAssignments] = useState([]);
  const [assignmentSubmissions, setAssignmentSubmissions] = useState([]);
  const [assignmentForm, setAssignmentForm] = useState({
    title: '', description: '', points: '100', dueDate: '', dueTime: '23:59',
    attempts: 'unlimited', customAttempts: '', selfCheckLimit: 'unlimited',
    languages: ['Python', 'Java', 'C', 'PHP'], acceptLate: false,
  });

  const [loading, setLoading] = useState(true);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [updatingDecision, setUpdatingDecision] = useState(false);
  const [updatingPublishState, setUpdatingPublishState] = useState(false);
  const [exportingAssignmentId, setExportingAssignmentId] = useState(null);
  const [exportMessage, setExportMessage] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    fetchSubmissions();
    fetchCourses();
  }, []);

  async function fetchCourses() {
    try {
      const res = await api.get('/instructor/subjects');
      const assignedCourses = res.data?.subjects || [];
      const availableCourses = assignedCourses;
      setCourses(availableCourses);
      setSelectedCourse(availableCourses[0] || null);
    } catch (err) {
      setCourses([]);
      setSelectedCourse(null);
      setError(err.response?.data?.message || 'Failed to load assigned courses.');
    }
  }

  async function fetchSubmissions() {
    try {
      setLoading(true);
      const res = await api.get('/instructor/submissions');
      const data = res.data?.submissions || [];
      setSubmissions(data);
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to fetch submissions.');
    } finally {
      setLoading(false);
    }
  }

  async function loadAssignments(courseId) {
    if (!courseId) {
      setAssignments([]);
      return;
    }
    try {
      const res = await api.get(`/instructor/subjects/${courseId}/assignments`);
      setAssignments((res.data?.assignments || []).map((item) => ({
        id: item.id,
        title: item.title,
        instructions: item.instructions || '',
        due: item.due_at ? `Due ${new Date(item.due_at).toLocaleString()}` : 'No deadline',
        status: `${item.submission_count} submission${item.submission_count === 1 ? '' : 's'}`,
        createdAt: item.created_at,
      })));
    } catch {
      setAssignments([]);
    }
  }

  useEffect(() => {
    setSelectedAssignment(null);
    setSelectedAssignmentSubmission(null);
    loadAssignments(selectedCourse?.id);
  }, [selectedCourse?.id]);

  useEffect(() => {
    if (!selectedAssignment) {
      setAssignmentSubmissions([]);
      return;
    }
    api.get('/instructor/submissions', { params: { assignment_id: selectedAssignment.id } })
      .then((res) => setAssignmentSubmissions(res.data?.submissions || []))
      .catch(() => setAssignmentSubmissions([]));
  }, [selectedAssignment?.id]);

  useEffect(() => {
    if (!selectedId) {
      setDetailData(null);
      return;
    }

    async function fetchSubmissionDetail() {
      try {
        setLoadingDetail(true);
        const res = await api.get(`/instructor/submissions/${selectedId}`);
        setDetailData(res.data);
      } catch (err) {
        console.error('Failed to load submission detail:', err);
      } finally {
        setLoadingDetail(false);
      }
    }

    fetchSubmissionDetail();
  }, [selectedId]);

  async function handleDecision(status) {
    if (!selectedId) return;

    setUpdatingDecision(true);
    try {
      const res = await api.post(`/instructor/submissions/${selectedId}/decision`, { decision: status });
      const updatedStatus = res.data?.decision?.decision || status;

      setSubmissions((prev) =>
        prev.map((sub) => (sub.id === selectedId ? { ...sub, status: updatedStatus } : sub))
      );
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to update submission status.');
    } finally {
      setUpdatingDecision(false);
    }
  }

  async function handleTogglePublishState() {
    if (!selectedCourse) return;

    setError('');
    setUpdatingPublishState(true);
    try {
      const response = await api.patch(`/instructor/subjects/${selectedCourse.id}`, {
        is_published: !selectedCourse.is_published,
      });
      const updatedSubject = response.data.subject;
      setCourses((current) => current.map((course) => (
        course.id === updatedSubject.id ? { ...course, ...updatedSubject } : course
      )));
      setSelectedCourse((current) => (
        current?.id === updatedSubject.id ? { ...current, ...updatedSubject } : current
      ));
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to update course publishing status.');
    } finally {
      setUpdatingPublishState(false);
    }
  }

  async function handleDownloadAssignment(assignment) {
    if (!selectedCourse) return;

    setError('');
    setExportMessage('');
    setExportingAssignmentId(assignment.id);
    try {
      const destination = typeof window.showDirectoryPicker === 'function'
        ? await window.showDirectoryPicker({ mode: 'readwrite' })
        : null;
      const manifestResponse = await analysisApi.get(
        `/instructor/assignments/${assignment.id}/submissions/export`,
      );
      const manifest = manifestResponse.data;
      const availableSubmissions = manifest.available_submissions || [];
      if (availableSubmissions.length === 0) {
        setExportMessage(
          manifest.missing_submissions
            ? `No saved source files are available yet. ${manifest.missing_submissions} earlier submission(s) were not stored.`
            : 'No student submissions are available for this assignment yet.',
        );
        return;
      }

      if (destination) {
        const courseDirectory = await destination.getDirectoryHandle(manifest.course_directory, { create: true });
        const assignmentDirectory = await courseDirectory.getDirectoryHandle(manifest.assignment_directory, { create: true });
        const fileCount = availableSubmissions.reduce((count, submission) => count + submission.files.length, 0);
        let filesWritten = 0;

        for (const submission of availableSubmissions) {
          const studentDirectory = await assignmentDirectory.getDirectoryHandle(submission.student_directory, { create: true });
          const submissionDirectory = await studentDirectory.getDirectoryHandle(submission.submission_directory, { create: true });
          for (const file of submission.files) {
            const response = await analysisApi.get(
              `/instructor/assignments/${assignment.id}/submissions/${submission.id}/file`,
              { params: { path: file.path }, responseType: 'blob' },
            );
            await writeFileToDirectory(submissionDirectory, file.export_path, response.data);
            filesWritten += 1;
            setExportMessage(`Saving assignment files... ${filesWritten} of ${fileCount}`);
          }
        }

        setExportMessage(
          `Saved ${availableSubmissions.length} submission(s) to the selected folder.${manifest.missing_submissions
            ? ` ${manifest.missing_submissions} earlier submission(s) had no saved source snapshot.`
            : ''}`,
        );
        return;
      }

      const response = await analysisApi.get(
        `/instructor/assignments/${assignment.id}/submissions/export.zip`,
        { responseType: 'blob' },
      );
      const filename = `${manifest.assignment_directory}.zip`;
      await saveZipFile(response.data, filename);
      setExportMessage(
        `Downloaded ${availableSubmissions.length} submission(s).${manifest.missing_submissions
          ? ` ${manifest.missing_submissions} earlier submission(s) had no saved source snapshot.`
          : ''}`,
      );
    } catch (err) {
      if (err.name === 'AbortError') return;
      setError(err.response?.data?.detail || err.message || 'Failed to download assignment submissions.');
    } finally {
      setExportingAssignmentId(null);
    }
  }

  const selected = submissions.find((s) => s.id === selectedId);
  const commitMetrics = detailData?.commit_metrics || detailData?.commit_signals?.[0] || null;

  const lowCount = submissions.filter((s) => s.risk_band === 'LOW').length;
  const mediumCount = submissions.filter((s) => s.risk_band === 'MEDIUM').length;
  const highCount = submissions.filter((s) => s.risk_band === 'HIGH').length;

  const kpis = [
    { label: 'Total submissions', value: submissions.length, badge: 'dashboard' },
    { label: 'High risk', value: highCount, badge: 'error', risk: 'risk-high' },
    { label: 'Medium risk', value: mediumCount, badge: 'warning', risk: 'risk-medium' },
    { label: 'Low risk', value: lowCount, badge: 'check_circle', risk: 'risk-low' },
  ];

  const selectedCourseRequests = selectedCourse
    ? collaboratorRequests[selectedCourse.id] || []
    : [];
  const visibleCollaboratorRequests = assignmentFilter === 'all'
    ? selectedCourseRequests
    : selectedCourseRequests.filter((request) => request.assignment === assignmentFilter);
  const assignmentOptions = [...new Set(selectedCourseRequests.map((request) => request.assignment))];
  const orderedAssignments = [...assignments].sort(
    (first, second) => new Date(first.createdAt) - new Date(second.createdAt),
  );
  const orderedSubmissionActivity = assignmentSubmissions
    .map((sub) => ({ id: sub.id, student: sub.student, submittedAt: sub.submitted_at }))
    .sort((first, second) => new Date(first.submittedAt) - new Date(second.submittedAt));
  const isMediumResult = selectedAssignment?.id === 'lab-2' || selectedAssignment?.id === 'lab-4';
  const integrityScore = isMediumResult ? 74 : 96;
  const structuralScore = isMediumResult ? 52 : 6;
  const deduction = 100 - integrityScore;

  function handleCollaboratorRequest(requestId) {
    setCollaboratorRequests((current) => ({
      ...current,
      [selectedCourse.id]: (current[selectedCourse.id] || []).filter((request) => request.id !== requestId),
    }));
  }

  function updateAssignmentField(field, value) {
    setAssignmentForm((current) => ({ ...current, [field]: value }));
  }

  function toggleAssignmentLanguage(language) {
    setAssignmentForm((current) => ({
      ...current,
      languages: current.languages.includes(language)
        ? current.languages.filter((item) => item !== language)
        : [...current.languages, language],
    }));
  }

  async function handleCreateAssignment(event) {
    event.preventDefault();
    if (!selectedCourse) return;
    try {
      await api.post(`/instructor/subjects/${selectedCourse.id}/assignments`, {
        title: assignmentForm.title || 'Untitled assignment',
        instructions: assignmentForm.description,
        due_at: assignmentForm.dueDate
          ? new Date(`${assignmentForm.dueDate}T${assignmentForm.dueTime || '23:59'}`).toISOString()
          : null,
      });
      await loadAssignments(selectedCourse.id);
      setAssignmentForm((current) => ({ ...current, title: '', description: '', dueDate: '' }));
      setShowNewAssignmentPage(false);
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to create assignment.');
    }
  }

  return (
    <div className={isSidebarCollapsed ? 'app-layout sidebar-collapsed' : 'app-layout'}>
      <aside className="sidebar">
        <button type="button" className="brand-toggle" onClick={() => setIsSidebarCollapsed((value) => !value)} aria-label="Toggle sidebar">
          <img src="/origintrace-logo-home.png" alt="OriginTrace logo" className="brand-logo mini-logo" />
          <span className="brand-text">OriginTrace</span>
        </button>

        <nav className="nav-group">
          {NAV_ITEMS.map((item) => (
            <button
              key={item.key}
              className={activeNav === item.key ? 'nav-item active' : 'nav-item'}
              aria-current={activeNav === item.key ? 'page' : undefined}
              onClick={() => {
                navigate(`/instructor/${item.key}`);
                if (item.key === 'courses') {
                  setIsCourseMenuOpen((value) => !value);
                  setIsAccountMenuOpen(false);
                } else if (item.key === 'settings') {
                  setIsAccountMenuOpen((value) => !value);
                  setIsCourseMenuOpen(false);
                } else {
                  setIsCourseMenuOpen(false);
                  setIsAccountMenuOpen(false);
                }
              }}
            >
              <span className="material-symbols-outlined">{item.icon}</span>
              <span>{item.label}</span>
            </button>
          ))}
        </nav>

        <div className="sidebar-footer">
          <span>{user?.full_name || 'Instructor'}</span>
          <button
            type="button"
            className="logout-link"
            onClick={logout}
            aria-label="Logout"
            title="Logout"
          >
            <span className="material-symbols-outlined" aria-hidden="true">logout</span>
            <span className="logout-label">Logout</span>
          </button>
        </div>
      </aside>

      {activeNav === 'courses' && isCourseMenuOpen && (
        <aside className="course-menu-panel">
          <div className="course-menu-header">
            <span className="muted">Instructor workspace</span>
            <h3>Assigned courses</h3>
          </div>
          {courses.length === 0 ? (
            <p className="empty-state">No assigned courses.</p>
          ) : (
            <nav className="assigned-course-list" aria-label="Assigned courses">
              {courses.map((course) => (
                <button
                  type="button"
                  key={course.id}
                  className={selectedCourse?.id === course.id ? 'assigned-course active' : 'assigned-course'}
                  onClick={() => {
                    setSelectedCourse(course);
                    setIsCourseMenuOpen(false);
                    setShowCollaboratorRequestsPage(false);
                    setShowNewAssignmentPage(false);
                  }}
                >
                  <strong>{course.subject_code}</strong>
                  <span>{course.subject_title}</span>
                </button>
              ))}
            </nav>
          )}
        </aside>
      )}

      {activeNav === 'settings' && isAccountMenuOpen && (
        <aside className="account-menu-panel">
          <div className="account-menu-profile">
            <div className="account-menu-avatar">
              {(user?.full_name || user?.fullName || 'DR').slice(0, 2).toUpperCase()}
            </div>
            <strong>{user?.full_name || user?.fullName || 'Prof. Daniel Ramos'}</strong>
          </div>
          <nav className="account-menu-list" aria-label="Account sections">
            <button
              type="button"
              className={accountSection === 'profile' ? 'account-menu-item active' : 'account-menu-item'}
              onClick={() => setAccountSection('profile')}
            >
              <span className="material-symbols-outlined">person</span>
              <span>Profile</span>
            </button>
            <button
              type="button"
              className={accountSection === 'settings' ? 'account-menu-item active' : 'account-menu-item'}
              onClick={() => setAccountSection('settings')}
            >
              <span className="material-symbols-outlined">settings</span>
              <span>Settings</span>
            </button>
          </nav>
        </aside>
      )}

      <main
        className="main-shell"
        onClick={() => {
          if (isCourseMenuOpen) setIsCourseMenuOpen(false);
        }}
      >
        <header className="topbar">
          <h2>
            {activeNav === 'dashboard'
              ? 'Instructor Dashboard'
              : activeNav === 'courses'
              ? showNewAssignmentPage
                ? 'Create New Assignment'
                : showCollaboratorRequestsPage
                ? 'Collaborator Requests'
                : 'Courses'
              : activeNav === 'flags'
              ? 'Flags'
              : accountSection === 'profile'
              ? 'Profile'
              : 'Settings'}
          </h2>
          <div className="topbar-tools">
            <span className="role-pill">Instructor</span>
            <div className="avatar-circle">PR</div>
          </div>
        </header>

        <div className="content-wrap">
          {activeNav === 'dashboard' && (
            <>
              {error && <div className="error-banner">{error}</div>}

              <div className="stats-grid">
                {kpis.map((stat) => (
                  <div key={stat.label} className={`stat-card ${stat.risk || ''}`}>
                    <div className="stat-topline">
                      <span className="material-symbols-outlined">{stat.badge}</span>
                      <span>{stat.label}</span>
                    </div>
                    <h3>{stat.value}</h3>
                  </div>
                ))}
              </div>

              <div className="panel">
                <div className="panel-header">
                  <h3>Recent submissions</h3>
                  <span className="muted">{submissions.length} shown</span>
                </div>

                {loading ? (
                  <p className="loading-state">Loading submissions...</p>
                ) : submissions.length === 0 ? (
                  <p className="empty-state">No submissions found.</p>
                ) : (
                  <div className="submission-table">
                    {submissions.map((s) => (
                      <div
                        key={s.id}
                        className={selectedId === s.id ? 'submission-row active' : 'submission-row'}
                        onClick={() => setSelectedId(s.id)}
                      >
                        <div>
                          <strong>{s.student || s.name || s.studentName}</strong>
                          <p>
                            {s.subject_code}{s.assignment ? ` · ${s.assignment}` : ''} · Status: <em>{s.status || 'Submitted'}</em> · {s.submitted_at ? new Date(s.submitted_at).toLocaleString() : 'N/A'}
                          </p>
                        </div>
                        <div className="submission-row-meta">
                          {s.language && <span className="lang-pill">{s.language}</span>}
                          {s.flagsCount !== undefined && <span className="flag-pill">{s.flagsCount} flags</span>}
                          <span className={`risk-badge ${RISK_META[s.risk_band]?.cls || 'risk-low'}`}>
                            {s.risk_band}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                {!loading && submissions.length > 0 && !selected && (
                  <p className="empty-state">Select a submission from the table above to view detail analysis.</p>
                )}
              </div>

              {selected ? (
                <div className="panel detail-panel">
                  <div className="panel-header">
                    <h3>{selected.student || selected.name || selected.studentName}</h3>
                    <span className={`risk-badge ${RISK_META[selected.risk_band]?.cls || 'risk-low'}`}>
                      {selected.risk_band}
                    </span>
                  </div>

                  {loadingDetail ? (
                    <p className="loading-state">Loading submission detail...</p>
                  ) : (
                    <>
                      <div className="detail-grid">
                        {/* 1. Risk Band */}
                        <div className="detail-box">
                          <h4>Risk band</h4>
                          <span className={`risk-badge ${RISK_META[selected.risk_band]?.cls || 'risk-low'}`}>
                            {selected.risk_band}
                          </span>
                          <p>{detailData?.riskDescription || `Assigned ${selected.risk_band} risk level.`}</p>
                        </div>

                        <div className="detail-box">
                          <h4>Matched fragments</h4>
                          <p>
                            {detailData?.matchedFragments ||
                              `Similarity cluster includes structural overlap across code segments.`}
                          </p>
                        </div>

                        <div className="detail-box">
                          <h4>Peer overlaps</h4>
                          <p>
                            {detailData?.peerOverlaps ||
                              `Compared Against ${detailData?.peers?.length || 0} peer submission(s)${detailData?.peers?.length ? `: ${[...new Set(detailData.peers.map((peer) => peer.peer_student))].join(', ')}` : ''}.`}
                          </p>
                        </div>

                        <div className="detail-box">
                          <h4>Commit history</h4>
                          {commitMetrics ? (
                            <>
                              <p>
                                {commitMetrics.commit_count} commits over {commitMetrics.timespan_days} day(s).
                              </p>
                              <p>
                                Big-bang: {commitMetrics.has_big_bang ? 'Yes' : 'No'} · Low-entropy messages: {commitMetrics.low_entropy_count}
                              </p>
                              <p>Author/committer match: {commitMetrics.author_committer_match_pct}%</p>
                            </>
                          ) : (
                            <p>Commit metrics are not available for this submission.</p>
                          )}
                        </div>

                        <div className="detail-box emphasis">
                          <h4>Commit & Provenance flags</h4>
                          {detailData?.provenance_flags && detailData.provenance_flags.length > 0 ? (
                            <ul className="flags-list">
                              {detailData.provenance_flags.map((flag, idx) => (
                                <li key={idx}>
                                  <strong className={`flag-type ${flag.flag_level === 'HARD' ? 'hard-flag' : 'soft-flag'}`}>
                                    {flag.flag_level} flag:
                                  </strong>{' '}
                                  {flag.description}
                                </li>
                              ))}
                            </ul>
                          ) : (
                            <p>
                              <span className="soft-flag">soft flag</span>: Minor commit variances observed.
                            </p>
                          )}
                        </div>
                      </div>

                      {/* Decision Buttons Section */}
                      <div className="decision-section" style={{ marginTop: '1.5rem', paddingTop: '1rem', borderTop: '1px solid #eaecf0' }}>
                        <div className="decision-buttons" style={{ display: 'flex', gap: '0.75rem', marginBottom: '0.5rem' }}>
                          <button
                            type="button"
                            className="primary-button"
                            disabled={updatingDecision}
                            onClick={() => handleDecision('cleared')}
                          >
                            Cleared
                          </button>
                          <button
                            type="button"
                            className="secondary-button"
                            disabled={updatingDecision}
                            onClick={() => handleDecision('under_review')}
                          >
                            Under review
                          </button>
                          <button
                            type="button"
                            className="danger-button"
                            disabled={updatingDecision}
                            onClick={() => handleDecision('flagged')}
                          >
                            Flagged
                          </button>
                        </div>
                        <p className="fairness-note" style={{ fontSize: '0.875rem', color: '#667085', italic: 'true' }}>
                          <em>OriginTrace flags submissions for review. The final call is yours.</em>
                        </p>
                      </div>
                    </>
                  )}
                </div>
              ) : null}
            </>
          )}

          {activeNav === 'courses' && (
            <div className="panel">
              {error && <div className="error-banner">{error}</div>}
              {!showCollaboratorRequestsPage && !showNewAssignmentPage ? (
                <div className="panel-header course-workspace-header">
                  <div className="course-page-title">
                    <span className="muted">Course workspace</span>
                    <h3>{selectedCourse?.subject_code || 'Course roster'}</h3>
                    {selectedCourse && <p>{selectedCourse.subject_title}</p>}
                  </div>
                  <div className="course-workspace-actions">
                    <button type="button" className="ghost-button small" disabled={!selectedCourse} onClick={() => setShowNewAssignmentPage(true)}>
                      Create new assignment
                    </button>
                    <button
                      type="button"
                      className={selectedCourse?.is_published ? 'ghost-button small' : 'primary-button small'}
                      disabled={!selectedCourse || updatingPublishState}
                      onClick={handleTogglePublishState}
                    >
                      {updatingPublishState
                        ? 'Updating...'
                        : selectedCourse?.is_published
                        ? 'Unpublish course'
                        : 'Publish to students'}
                    </button>
                    <button type="button" className="primary-button small add-collaborator-button" disabled={!selectedCourse} onClick={() => setShowCollaboratorRequestsPage(true)}>
                      Collaborator Request
                    </button>
                  </div>
                </div>
              ) : null}
              {courses.length === 0 ? (
                <p className="empty-state">No courses are assigned to this instructor yet.</p>
              ) : showNewAssignmentPage ? (
                <div className="new-assignment-page">
                  <div className="new-assignment-header">
                    <button type="button" className="back-link" onClick={() => setShowNewAssignmentPage(false)}><span className="material-symbols-outlined">arrow_back</span>Back to course</button>
                    <h3>New Assignment</h3>
                    <p>Students see the title, instructions, and deadline. Detection settings apply per assignment.</p>
                  </div>
                  <form className="new-assignment-form" onSubmit={handleCreateAssignment}>
                    <div className="assignment-form-grid points-row">
                      <label htmlFor="assignment-points">Points
                        <input id="assignment-points" type="number" min="0" value={assignmentForm.points} onChange={(event) => updateAssignmentField('points', event.target.value)} />
                      </label>
                    </div>
                    <label htmlFor="assignment-title">Title
                      <input id="assignment-title" required value={assignmentForm.title} onChange={(event) => updateAssignmentField('title', event.target.value)} placeholder="e.g. Lab 7 — Classes & Objects" />
                    </label>
                    <label htmlFor="assignment-description">Description / Instructions
                      <textarea id="assignment-description" rows="4" value={assignmentForm.description} onChange={(event) => updateAssignmentField('description', event.target.value)} placeholder="What students need to build, constraints, grading notes..." />
                    </label>
                    <div className="assignment-form-grid deadline-row">
                      <label htmlFor="assignment-due-date">Deadline date
                        <input id="assignment-due-date" type="date" value={assignmentForm.dueDate} onChange={(event) => updateAssignmentField('dueDate', event.target.value)} />
                      </label>
                      <label htmlFor="assignment-due-time">Deadline time
                        <input id="assignment-due-time" type="time" value={assignmentForm.dueTime} onChange={(event) => updateAssignmentField('dueTime', event.target.value)} />
                      </label>
                      <label htmlFor="assignment-attempts">Submission attempts
                        <select id="assignment-attempts" value={assignmentForm.attempts} onChange={(event) => updateAssignmentField('attempts', event.target.value)}><option value="unlimited">Unlimited</option><option value="1">1 attempt</option><option value="2">2 attempts</option><option value="3">3 attempts</option><option value="custom">Custom</option></select>
                        {assignmentForm.attempts === 'custom' && <input type="number" min="1" step="1" required value={assignmentForm.customAttempts} onChange={(event) => updateAssignmentField('customAttempts', event.target.value)} placeholder="Enter number of attempts" aria-label="Custom submission attempts" />}
                      </label>
                      <label htmlFor="assignment-self-check-limit">Self-check limit
                        <select id="assignment-self-check-limit" value={assignmentForm.selfCheckLimit} onChange={(event) => updateAssignmentField('selfCheckLimit', event.target.value)}><option value="unlimited">Unlimited</option><option value="1">1 run</option><option value="3">3 runs</option><option value="5">5 runs</option></select>
                      </label>
                    </div>
                    <p className="assignment-form-help">Submission attempts control how many times a student can resubmit before the deadline. Every self-check run is logged; unusually frequent checking is soft-flagged regardless of the limit.</p>
                    <fieldset className="language-options"><legend>Allowed languages</legend>{['Python', 'Java', 'C', 'PHP'].map((language) => <label key={language}><input type="checkbox" checked={assignmentForm.languages.includes(language)} onChange={() => toggleAssignmentLanguage(language)} /> {language}</label>)}</fieldset>
                    <label className="late-submission-option"><input type="checkbox" checked={assignmentForm.acceptLate} onChange={(event) => updateAssignmentField('acceptLate', event.target.checked)} /> Accept late submissions</label>
                    <div className="new-assignment-actions"><button type="submit" className="primary-button">Create Assignment</button><button type="button" className="text-button" onClick={() => setShowNewAssignmentPage(false)}>Cancel</button></div>
                  </form>
                </div>
              ) : showCollaboratorRequestsPage ? (
                <div className="collaborator-request-page">
                  <div className="collaborator-request-page-header">
                    <div className="course-breadcrumb" aria-label="Course navigation">
                      <button
                        type="button"
                        className="course-breadcrumb-course"
                        onClick={() => setShowCollaboratorRequestsPage(false)}
                      >
                        {selectedCourse.subject_code} - {selectedCourse.subject_title}
                      </button>
                      <span className="material-symbols-outlined course-breadcrumb-chevron">chevron_right</span>
                      <strong>Collaborator Requests</strong>
                    </div>
                  </div>

                  <div className="collaborator-request-list">
                    <div className="collaborator-request-course-header">
                      <strong>{selectedCourse.subject_code} - {selectedCourse.subject_title}</strong>
                      <span>{visibleCollaboratorRequests.length} pending</span>
                    </div>
                    <div className="request-filter-bar">
                      <label htmlFor="assignment-filter">Filter by assignment</label>
                      <select
                        id="assignment-filter"
                        value={assignmentFilter}
                        onChange={(event) => setAssignmentFilter(event.target.value)}
                      >
                        <option value="all">All assignments</option>
                        {assignmentOptions.map((assignment) => (
                          <option key={assignment} value={assignment}>{assignment}</option>
                        ))}
                      </select>
                    </div>
                    {visibleCollaboratorRequests.length === 0 ? (
                      <p className="empty-state collaborator-request-empty">No pending collaborator requests.</p>
                    ) : (
                      visibleCollaboratorRequests.map((request) => (
                        <div key={request.id} className="collaborator-request-row">
                          <div className="request-person">
                            <span className="request-avatar">{request.initials}</span>
                            <div>
                              <strong>{request.name}</strong>
                              <p>{request.assignment} - {request.repository}</p>
                              <div className="request-meta">
                                <span>{request.language}</span>
                                <small>{request.invited}</small>
                              </div>
                            </div>
                          </div>
                          <div className="request-actions">
                            <span className="pending-badge">Pending</span>
                            <button type="button" className="accept-button" onClick={() => handleCollaboratorRequest(request.id)}>Accept</button>
                            <button type="button" className="decline-button" onClick={() => handleCollaboratorRequest(request.id)}>Decline</button>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              ) : (
                <div className="course-overview">
                  <div className="course-overview-summary">
                    <div className="course-overview-info">
                      <span className="muted">Subject information</span>
                      <h3>{selectedCourse?.subject_code}</h3>
                      <p>{selectedCourse?.subject_title}</p>
                      <div className="course-detail-list">
                        <div><span>Instructor</span><strong>{user?.full_name || 'Assigned instructor'}</strong></div>
                        <div><span>Enrollment</span><strong>{selectedCourse?.enrolled_count || 0} students</strong></div>
                        <div>
                          <span>Student visibility</span>
                          <strong>{selectedCourse?.is_published ? 'Published' : 'Draft - hidden from students'}</strong>
                        </div>
                        <div><span>Availability</span><strong>{selectedCourse?.is_open ? 'Open' : 'Closed'}</strong></div>
                      </div>
                    </div>
                    <div className="course-overview-note">
                      <span className="material-symbols-outlined">school</span>
                      <strong>Course workspace</strong>
                      <p>Review course activity, assignments, and announcements from one place.</p>
                    </div>
                  </div>

                  <div className="course-overview-grid">
                    <section className="course-info-section">
                      {selectedAssignment ? (
                        selectedAssignmentSubmission ? (
                          <div className="student-assignment-detail">
                            <button type="button" className="back-link student-detail-back" onClick={() => setSelectedAssignmentSubmission(null)}>
                              <span className="material-symbols-outlined">arrow_back</span>
                              Back to submissions
                            </button>
                            <section className="panel assignment-detail-hero">
                              <div>
                                <h3>{selectedCourse?.subject_code} · {selectedAssignment.title}</h3>
                                <div className="assignment-detail-meta">
                                  <span>Python</span><span>PC-001</span><span>Checked Today 10:30</span>
                                </div>
                              </div>
                              <span className={`assignment-detail-risk ${isMediumResult ? 'medium-risk' : ''}`}><i style={{ background: isMediumResult ? '#f59e0b' : '#18bd5b' }} />{isMediumResult ? 'Medium' : 'Low'}</span>
                            </section>
                            <div className="assignment-detail-stats">
                              <div className="panel assignment-stat-card"><span>Integrity score</span><strong className={isMediumResult ? 'medium-value' : ''}>{integrityScore}%</strong><div className="integrity-bar"><i className={isMediumResult ? 'medium-bar' : ''} style={{ width: `${integrityScore}%` }} /></div></div>
                              <div className="panel assignment-stat-card"><span>Structural score</span><strong>{structuralScore}%</strong><small>Aggregate — no peer details</small></div>
                              <div className="panel assignment-stat-card"><span>Commit health</span><strong>{isMediumResult ? 'Variable' : 'Healthy'}</strong><small>{isMediumResult ? '8 commits · 2 days' : '9 commits · 3 days'}</small></div>
                              <div className="panel assignment-stat-card"><span>Flags</span><strong className={isMediumResult ? 'medium-value' : ''}>{isMediumResult ? '1' : '0'}</strong><small>{isMediumResult ? 'Advisory only' : 'All clear'}</small></div>
                            </div>
                            <section className="panel score-calculation-panel">
                              <h3><span className="material-symbols-outlined">calculate</span> How your {integrityScore}% is calculated</h3>
                              <p>Each detected signal deducts weighted points from a base score of 100. The deductions are added together and the total is converted into your integrity percentage.</p>
                              <div className="score-table"><div><strong>Base score</strong><strong>100</strong></div>{isMediumResult ? <><div><span>Structural similarity above threshold (52%)</span><b className="medium-value">−16</b></div><div><span>Low entropy commit messages</span><b className="medium-value">−6</b></div><div><span>Activity burst before deadline</span><b className="medium-value">−4</b></div></> : <div><span>Minor structural echoes (6% match)</span><b>−4</b></div>}<div><strong>Total deductions</strong><strong className={isMediumResult ? 'medium-value' : ''}>−{deduction}</strong></div></div>
                              <strong>Integrity score = 100 − {deduction} = <em className={isMediumResult ? 'medium-value' : ''}>{integrityScore}%</em></strong>
                            </section>
                            <div className="assignment-detail-bottom">
                              <section className="panel detail-info-panel"><h3 className={isMediumResult ? 'medium-heading' : ''}><span className="material-symbols-outlined">flag</span> Flags</h3>{isMediumResult ? <div className="warning-flag">▲ Low entropy commit messages — 3 commits with vague descriptions ("fix", "update")</div> : <div className="clear-flag"><span>✓</span> No flags detected</div>}</section>
                              <section className="panel detail-info-panel"><h3><span className="material-symbols-outlined">commit</span> Commit Summary</h3><div className="commit-summary">• {isMediumResult ? '8 commits over 2 days' : '9 commits over 3 days'}<br />{isMediumResult && <>• 1 burst of activity detected<br /></>}• No force-push detected<br />• Author-committer match: 100%</div></section>
                            </div>
                          </div>
                        ) : (
                          <div className="assignment-detail-view">
                            <button type="button" className="back-link" onClick={() => setSelectedAssignment(null)}>
                              <span className="material-symbols-outlined">arrow_back</span>
                              Back to assignments
                            </button>
                            <div className="assignment-detail-heading"><span className="muted">Assignment</span><h3>{selectedAssignment.title}</h3><p>Part of {selectedCourse?.subject_code} - {selectedCourse?.subject_title}</p></div>
                            <div className="assignment-detail-grid"><div><span>Due date</span><strong>{selectedAssignment.due}</strong></div><div><span>Created</span><strong>{new Date(selectedAssignment.createdAt).toLocaleDateString()}</strong></div><div><span>Submissions</span><strong>{selectedAssignment.status}</strong></div></div>
                            <div className="new-assignment-actions">
                              <button
                                type="button"
                                className="primary-button"
                                disabled={exportingAssignmentId === selectedAssignment.id}
                                onClick={() => handleDownloadAssignment(selectedAssignment)}
                              >
                                {exportingAssignmentId === selectedAssignment.id
                                  ? 'Preparing download...'
                                  : 'Download all student submissions'}
                              </button>
                            </div>
                            {exportMessage && <p className="assignment-form-help" role="status">{exportMessage}</p>}
                            <div className="submission-activity"><div className="course-info-section-header"><h3>Submitted by</h3><span className="muted">{orderedSubmissionActivity.length} shown</span></div><div className="submission-activity-list">{orderedSubmissionActivity.map((submission) => <button type="button" key={submission.id} className="submission-activity-row" onClick={() => { fetchSubmissions(); setSelectedId(submission.id); navigate('/instructor/dashboard'); }}><strong>{submission.student}</strong><span>{new Date(submission.submittedAt).toLocaleString()}</span></button>)}</div></div>
                          </div>
                        )
                      ) : (
                        <>
                          <div className="course-info-section-header">
                            <h3>Assignments</h3>
                            <span className="muted">{orderedAssignments.length} active</span>
                          </div>
                          <div className="course-item-list">
                            {orderedAssignments.map((assignment) => (
                              <button
                                type="button"
                                key={assignment.id}
                                className="course-item-row assignment-row"
                                onClick={() => {
                                  setSelectedAssignment(assignment);
                                  setSelectedAssignmentSubmission(null);
                                }}
                              >
                                <span className="assignment-row-content">
                                  <strong>{assignment.title}</strong>
                                  <span>{assignment.due}</span>
                                </span>
                                <span className="assignment-row-action">
                                  <small>{assignment.status}</small>
                                  <span className="material-symbols-outlined">chevron_right</span>
                                </span>
                              </button>
                            ))}
                          </div>
                        </>
                      )}
                    </section>

                  </div>
                </div>
              )}
            </div>
          )}

          {activeNav === 'flags' && (
            <div className="panel">
              <div className="panel-header">
                <h3>Flag summary</h3>
                <span className="muted">Human review required</span>
              </div>
              <div className="flag-list">
                <div className="flag-row"><span>High risk</span><strong>{highCount}</strong></div>
                <div className="flag-row"><span>Medium risk</span><strong>{mediumCount}</strong></div>
                <div className="flag-row"><span>Low risk</span><strong>{lowCount}</strong></div>
              </div>
            </div>
          )}

          {activeNav === 'settings' && (
            <div className="profile-settings-page">
              {accountSection === 'profile' ? (
              <div className="profile-settings-top">
                <section className="panel profile-card">
                  <div className="profile-avatar">{(user?.full_name || user?.fullName || 'DR').slice(0, 2).toUpperCase()}</div>
                  <h3>{user?.full_name || user?.fullName || 'Prof. Daniel Ramos'}</h3>
                  <p>Computer Science Department</p>
                  <span className="role-badge">Instructor</span>
                  <div className="profile-details">
                    <div><span>Employee no.</span><strong>{user?.id_number || 'FAC-0087'}</strong></div>
                    <div><span>Email</span><strong>{user?.email || 'd.ramos@university.edu'}</strong></div>
                    <div><span>Courses</span><strong>{courses.map((course) => course.subject_code).join(' · ') || '—'}</strong></div>
                  </div>
                </section>
              </div>
              ) : (
              <>
              <div className="profile-settings-top">
                <section className="panel connected-accounts-panel">
                  <div className="settings-panel-heading">
                    <h3>Connected Accounts</h3>
                    <p>Connect your GitHub account to accept student repository invites and review coursework repos.</p>
                  </div>
                  <div className="connected-account-row">
                    <div className="connected-account-name">
                      <span className="github-mark">●</span>
                      <div><strong>GitHub</strong><span>{isGitHubConnected ? 'Connected' : 'Not connected'}</span></div>
                    </div>
                    <button type="button" className="dark-button" onClick={() => setIsGitHubConnected((value) => !value)}>
                      {isGitHubConnected ? 'Disconnect GitHub' : 'Connect GitHub'}
                    </button>
                  </div>
                </section>
              </div>

              <div className="profile-settings-bottom">
                <section className="panel detection-panel">
                  <h3 className="settings-section-title">Detection Parameters</h3>
                  <div className="settings-field">
                    <label>Sensitivity</label>
                    <div className="fixed-setting"><strong>Always Maximum</strong><span>✓ Fixed</span></div>
                    <p>Detection always runs at full sensitivity — every signal is collected and scored. Flags remain advisory.</p>
                  </div>
                  <div className="settings-field">
                    <label htmlFor="risk-threshold">Risk Threshold</label>
                    <select id="risk-threshold" defaultValue="50"><option value="50">50% · Standard</option></select>
                  </div>
                  <div className="settings-field">
                    <label htmlFor="comparison-limit">Comparison Limit</label>
                    <select id="comparison-limit" defaultValue="250"><option value="250">250 submissions per batch</option></select>
                    <p>Estimated load time: ~12s for 250 submissions</p>
                  </div>
                  <div className="device-tracking-field">
                    <label htmlFor="device-tracking">Device Tracking</label>
                    <label className="checkbox-label"><input id="device-tracking" type="checkbox" checked={trackDevice} onChange={(event) => setTrackDevice(event.target.checked)} /> Track MAC addresses for provenance</label>
                    <p>Helps identify if code is written on multiple devices</p>
                  </div>
                </section>

                <section className="panel integrations-panel">
                  <h3 className="settings-section-title">Integrations</h3>
                  <div className="integration-row"><div><strong>Keystroke Extension</strong><span>Provenance metadata tracking</span></div><b>✓ Active</b></div>
                  <div className="integration-row"><div><strong>PostgreSQL</strong><span>Docker · Self-Hosted</span></div><b>✓ Online</b></div>
                  <div className="sync-status"><strong>▣ Sync Status</strong><span>Last sync: 2 minutes ago · 142 submissions indexed</span><div className="sync-bar"><i /></div></div>
                </section>
              </div>
              </>
              )}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}