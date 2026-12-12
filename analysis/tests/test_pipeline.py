from pathlib import Path

import pytest

from app.pipeline import analyze_directory, remove_boilerplate, sanitize_url, validate_clone_url, winnow


def test_winnow_returns_stable_positions():
    assert winnow(["a", "b", "c", "d", "e", "f"], k=3, window=2)


def test_boilerplate_is_excluded():
    assert "#include" not in remove_boilerplate("#include <stdio.h>\nint main() { return 0; }")


def test_python_pipeline_filters_supported_files(tmp_path: Path):
    (tmp_path / "main.py").write_text("def add(left, right):\n    return left + right\n")
    (tmp_path / "README.md").write_text("not source")
    result = analyze_directory(tmp_path, "python")
    assert result["files_included"] == 1
    assert result["risk_band"] in {"low", "medium", "high"}


def test_sanitize_url_removes_credentials():
    assert sanitize_url("https://user:token123@github.com/a/b.git") == "https://github.com/a/b.git"


def test_sanitize_url_leaves_plain_url_unchanged():
    url = "https://github.com/a/b.git"
    assert sanitize_url(url) == url


def test_validate_clone_url_accepts_allowlisted_https_host():
    validate_clone_url("https://github.com/example/repository.git")


@pytest.mark.parametrize(
    "url",
    [
        "http://github.com/example/repository.git",
        "ssh://github.com/example/repository.git",
        "file:///tmp/repository",
        "https://evil.com/example/repository.git",
        "https://github.com.evil.com/example/repository.git",
        "https://user@evil.com/example/repository.git",
    ],
)
def test_validate_clone_url_rejects_non_https_or_non_allowlisted_host(url: str):
    with pytest.raises(ValueError):
        validate_clone_url(url)