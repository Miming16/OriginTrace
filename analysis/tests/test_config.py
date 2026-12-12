import os
import subprocess
import sys
from pathlib import Path

import pytest


ANALYSIS_DIRECTORY = Path(__file__).resolve().parents[1]


@pytest.mark.parametrize(
    "secret",
    [
        None,
        "",
        "too-short",
        "development-only-secret",
        "replace-this-development-secret",
        "replace-with-a-development-secret",
        "secret",
        "changeme",
    ],
)
def test_analysis_config_rejects_missing_empty_short_and_default_secrets(secret):
    env = os.environ.copy()
    if secret is None:
        env.pop("JWT_SECRET", None)
    else:
        env["JWT_SECRET"] = secret

    result = subprocess.run(
        [sys.executable, "-c", "import app.config"],
        cwd=ANALYSIS_DIRECTORY,
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )

    assert result.returncode != 0
    assert "JWT_SECRET must be set" in result.stderr


def test_analysis_config_accepts_a_sufficiently_long_non_default_secret():
    env = os.environ.copy()
    env["JWT_SECRET"] = "a-test-only-secret-that-is-long-enough"

    result = subprocess.run(
        [sys.executable, "-c", "import app.config"],
        cwd=ANALYSIS_DIRECTORY,
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )

    assert result.returncode == 0, result.stderr
