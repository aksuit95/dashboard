"""KRX trading-day policy shared with the TypeScript dashboard calendar."""
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from krx_calendar import KST, close_time, completed_session


def latest_session(now=None):
    return completed_session(now)
