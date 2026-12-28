"""Build the offline Windows installer with uv-managed Python 3.13 and Inno Setup 7."""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[2]


def stage_runtime(dest):
    base = Path(sys.base_prefix)
    if sys.version_info[:2] != (3, 13) or sys.maxsize < 2**32 or not (base / "BUILD").is_file():
        raise SystemExit("Use uv-managed CPython 3.13 x64.")
    runtime = dest / "runtime"
    runtime.mkdir()
    for name in ("python.exe", "python3.dll", "python313.dll", "vcruntime140.dll",
                 "vcruntime140_1.dll", "LICENSE.txt"):
        shutil.copy2(base / name, runtime)
    for name in ("DLLs", "Lib"):
        shutil.copytree(base / name, runtime / name, ignore=shutil.ignore_patterns(
            "site-packages", "__pycache__", "ensurepip", "test", "idlelib", "tkinter"))
    packages = runtime / "Lib/site-packages"
    subprocess.run(["uv", "pip", "install", "--python", sys.executable, "--target", packages,
                    "--only-binary", ":all:", "-r", "frontend/requirements.txt"], check=True)
    (packages / "csu_noticehub.pth").write_text("../../../.deps/notice-hub\n", encoding="ascii")


def stage_dependencies(dest):
    # Only tracked upstream files at the setup revision. Never copy a working data directory.
    revision = re.search(r'REV=([0-9a-f]{40})', Path("setup.cmd").read_text()).group(1)
    repo = Path(".deps/notice-hub")
    if not repo.exists():
        repo = Path("../tools/notice-hub")
    archive = dest.parent / "notice-hub.zip"
    subprocess.run(["git", "-C", repo, "archive", "--format=zip", "-o", archive, revision,
                    "noticehub", "vendor/NapCat.Shell.zip", "NOTICE", "LICENSE",
                    "LICENSE-NAPCAT", "LICENSE-UPSTREAM"], check=True)
    with zipfile.ZipFile(archive) as package:
        package.extractall(dest / ".deps/notice-hub")
    licenses = dest / "licenses"
    licenses.mkdir()
    shutil.copy2(dest / ".deps/notice-hub/NOTICE", licenses / "NOTICE.txt")
    for module in json.loads(Path("frontend/package-lock.json").read_text(encoding="utf8"))["packages"]:
        if not module:
            continue
        for file in (Path("frontend") / module).glob("LICENSE*"):
            if file.is_file():
                name = module.removeprefix("node_modules/").replace("/", "-")
                shutil.copy2(file, licenses / (name + "-" + file.name + ".txt"))


def build(compiler):
    os.chdir(ROOT)
    subprocess.run(["npm.cmd", "--prefix", "frontend", "run", "build"], check=True)
    Path("dist").mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=ROOT / "dist") as tmp:
        dest = Path(tmp) / "payload"
        dest.mkdir()
        subprocess.run([r"backend\windows\build.cmd", dest / "CSU Companion.exe"], check=True)
        files = subprocess.check_output(["git", "ls-files", "-z", "backend", "frontend", "sources", "shared"])
        for name in files.decode().split("\0"):
            path = Path(name)
            if not name or "tests" in path.parts or "windows" in path.parts:
                continue
            if path.suffix == ".py" or path.parts[0] == "shared":
                (dest / path).parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(path, dest / path)
        shutil.copytree("frontend/dist", dest / "frontend/dist")
        stage_runtime(dest)
        stage_dependencies(dest)
        subprocess.run([dest / "runtime/python.exe", "-IB", "-c",
                        "import sys; sys.path[:0]=['backend','frontend','.']; "
                        "import launcher, qq_install, xlrd, rapidocr_onnxruntime, playwright, pypdf; "
                        "from sources.notice_export import Batch; from noticehub.qq import napcat_admin; "
                        "assert napcat_admin.bundled_package()"], cwd=dest, check=True)
        version = json.loads(Path("frontend/package.json").read_text(encoding="utf8"))["version"]
        subprocess.run([compiler, "/Q", "/DVersion=" + version, "/DPayload=" + str(dest),
                        "backend/windows/installer.iss"], check=True)


if __name__ == "__main__":
    build(sys.argv[1] if len(sys.argv) > 1 else "ISCC.exe")
