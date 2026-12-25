"""Start the desktop server with backend modules first on the import path."""
import sys
from pathlib import Path

# The HTTP adapter and its plugins still live alongside the web build.
sys.path.append(str(Path(__file__).resolve().parents[1] / "frontend"))
from launcher import main

if __name__ == "__main__":
    raise SystemExit(main())
