from pathlib import Path

import pytest

from app import artifacts


def test_uploaded_snapshot_is_stored_under_submission_id_and_sanitizes_filename(tmp_path, monkeypatch):
    storage = tmp_path / "submissions"
    monkeypatch.setattr(artifacts, "SUBMISSION_STORAGE_DIR", str(storage))
    source = tmp_path / "original.py"
    source.write_text("print('solution')\n", encoding="utf-8")
    submission_id = "00000000-0000-4000-8000-000000000001"

    artifacts.store_uploaded_snapshot(source, submission_id)

    files = artifacts.list_submission_files(submission_id)
    assert files == [{"path": "original.py", "export_path": "original.py", "size": source.stat().st_size}]
    assert artifacts.get_submission_file(submission_id, "original.py").read_text(encoding="utf-8") == "print('solution')\n"
    assert artifacts.safe_upload_filename(r"..\private\solution.py") == "solution.py"


def test_repository_snapshot_excludes_git_and_dependency_directories(tmp_path, monkeypatch):
    storage = tmp_path / "submissions"
    monkeypatch.setattr(artifacts, "SUBMISSION_STORAGE_DIR", str(storage))
    repository = tmp_path / "repository"
    (repository / ".git").mkdir(parents=True)
    (repository / "node_modules").mkdir()
    (repository / "src").mkdir()
    (repository / ".git" / "config").write_text("git metadata", encoding="utf-8")
    (repository / "node_modules" / "dependency.js").write_text("dependency", encoding="utf-8")
    (repository / "src" / "main.py").write_text("print('solution')\n", encoding="utf-8")
    submission_id = "00000000-0000-4000-8000-000000000002"

    artifacts.store_repository_snapshot(repository, submission_id)

    assert [file["path"] for file in artifacts.list_submission_files(submission_id)] == ["src/main.py"]


def test_submission_file_lookup_rejects_paths_outside_the_snapshot(tmp_path, monkeypatch):
    monkeypatch.setattr(artifacts, "SUBMISSION_STORAGE_DIR", str(tmp_path / "submissions"))
    submission_id = "00000000-0000-4000-8000-000000000003"
    artifacts.store_uploaded_snapshot(
        _write_file(tmp_path / "input.txt", "safe"),
        submission_id,
    )

    assert artifacts.get_submission_file(submission_id, "../input.txt") is None
    assert artifacts.get_submission_file(submission_id, r"..\input.txt") is None


def test_oversized_snapshot_is_removed_after_failure(tmp_path, monkeypatch):
    monkeypatch.setattr(artifacts, "SUBMISSION_STORAGE_DIR", str(tmp_path / "submissions"))
    monkeypatch.setattr(artifacts, "MAX_SUBMISSION_SNAPSHOT_BYTES", 1)
    submission_id = "00000000-0000-4000-8000-000000000004"
    repository = tmp_path / "repository"
    _write_file(repository / "large.py", "too large")

    with pytest.raises(artifacts.SnapshotTooLargeError):
        artifacts.store_repository_snapshot(repository, submission_id)

    assert not artifacts.submission_artifact_directory(submission_id).exists()


def _write_file(path: Path, contents: str) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(contents, encoding="utf-8")
    return path
