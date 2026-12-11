from __future__ import annotations

import os
import re
import shutil
import uuid
from pathlib import Path, PurePosixPath

from .config import MAX_SUBMISSION_SNAPSHOT_BYTES, SUBMISSION_STORAGE_DIR

IGNORED_SNAPSHOT_DIRECTORIES = {
    ".git",
    "__pycache__",
    ".venv",
    "node_modules",
    "vendor",
    "dist",
    "build",
}
WINDOWS_RESERVED_NAMES = {
    "CON", "PRN", "AUX", "NUL",
    *(f"COM{i}" for i in range(1, 10)),
    *(f"LPT{i}" for i in range(1, 10)),
}


class SnapshotTooLargeError(ValueError):
    pass


def submission_artifact_directory(submission_id: str) -> Path:
    return Path(SUBMISSION_STORAGE_DIR) / str(uuid.UUID(submission_id))


def safe_path_segment(value: str) -> str:
    segment = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", value).strip(" .")
    if not segment:
        return "unnamed"
    if segment.split(".", 1)[0].upper() in WINDOWS_RESERVED_NAMES:
        segment = f"_{segment}"
    return segment[:100]


def safe_upload_filename(filename: str | None) -> str:
    name = (filename or "submission").replace("\\", "/").rsplit("/", 1)[-1]
    return safe_path_segment(name)


def store_uploaded_snapshot(source: Path, submission_id: str) -> None:
    size = source.stat().st_size
    if size > MAX_SUBMISSION_SNAPSHOT_BYTES:
        raise SnapshotTooLargeError("Submission snapshot exceeds the storage size limit")

    destination = submission_artifact_directory(submission_id)
    destination.mkdir(parents=True, exist_ok=False, mode=0o700)
    complete = False
    try:
        target = destination / safe_upload_filename(source.name)
        shutil.copyfile(source, target)
        target.chmod(0o600)
        complete = True
    finally:
        if not complete:
            shutil.rmtree(destination, ignore_errors=True)


def store_repository_snapshot(source: Path, submission_id: str) -> None:
    source_root = source.resolve(strict=True)
    destination = submission_artifact_directory(submission_id)
    destination.mkdir(parents=True, exist_ok=False, mode=0o700)
    total_size = 0
    complete = False

    try:
        for current, directories, filenames in os.walk(source_root, followlinks=False):
            current_path = Path(current)
            directories[:] = sorted(
                name
                for name in directories
                if name not in IGNORED_SNAPSHOT_DIRECTORIES
                and not (current_path / name).is_symlink()
            )
            for filename in sorted(filenames):
                source_file = current_path / filename
                if source_file.is_symlink() or not source_file.is_file():
                    continue
                resolved = source_file.resolve(strict=True)
                if not resolved.is_relative_to(source_root):
                    continue
                total_size += source_file.stat().st_size
                if total_size > MAX_SUBMISSION_SNAPSHOT_BYTES:
                    raise SnapshotTooLargeError("Submission snapshot exceeds the storage size limit")
                relative_path = source_file.relative_to(source_root)
                target = destination / relative_path
                target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
                shutil.copyfile(source_file, target)
                target.chmod(0o600)
        complete = True
    finally:
        if not complete:
            shutil.rmtree(destination, ignore_errors=True)


def remove_submission_snapshot(submission_id: str) -> None:
    shutil.rmtree(submission_artifact_directory(submission_id), ignore_errors=True)


def list_submission_files(submission_id: str) -> list[dict]:
    directory = submission_artifact_directory(submission_id)
    if not directory.is_dir():
        return []

    resolved_root = directory.resolve(strict=True)
    files = []
    used_export_paths = set()
    for path in sorted(directory.rglob("*")):
        if path.is_symlink() or not path.is_file():
            continue
        resolved = path.resolve(strict=True)
        if not resolved.is_relative_to(resolved_root):
            continue
        relative_path = path.relative_to(directory).as_posix()
        if ".." in PurePosixPath(relative_path).parts:
            continue
        export_parts = [safe_path_segment(part) for part in PurePosixPath(relative_path).parts]
        export_path = "/".join(export_parts)
        if export_path in used_export_paths:
            base = PurePosixPath(export_path)
            suffix = base.suffix
            stem = base.name[:-len(suffix)] if suffix else base.name
            index = 2
            while True:
                unique_name = f"{stem} ({index}){suffix}"
                candidate = str(base.with_name(unique_name))
                if candidate not in used_export_paths:
                    export_path = candidate
                    break
                index += 1
        used_export_paths.add(export_path)
        files.append({"path": relative_path, "export_path": export_path, "size": path.stat().st_size})
    return files


def get_submission_file(submission_id: str, relative_path: str) -> Path | None:
    if "\\" in relative_path:
        return None
    relative = PurePosixPath(relative_path)
    if relative.is_absolute() or not relative.parts or any(part in {"", ".", ".."} for part in relative.parts):
        return None

    directory = submission_artifact_directory(submission_id)
    if not directory.is_dir():
        return None
    try:
        resolved_root = directory.resolve(strict=True)
        candidate = directory.joinpath(*relative.parts)
        if candidate.is_symlink() or not candidate.is_file():
            return None
        resolved = candidate.resolve(strict=True)
    except OSError:
        return None
    return resolved if resolved.is_relative_to(resolved_root) else None
