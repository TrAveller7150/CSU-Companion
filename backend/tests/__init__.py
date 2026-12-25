"""Expose the desktop launcher and its integration adapters to backend tests."""
import sys
from pathlib import Path

sys.path.append(str(Path(__file__).resolve().parents[2] / "frontend"))
