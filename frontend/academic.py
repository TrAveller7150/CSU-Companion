"""Keep legacy frontend entry points using the same backend module instance."""
import sys
from pathlib import Path

root = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(root / "backend"), str(root)]

from backend import academic

sys.modules[__name__] = academic
