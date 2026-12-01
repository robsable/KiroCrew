"""The preference-only pass keeps its position across a gateway restart.

``_threshold_pass`` records each completed window's end on the transcript's
metadata line (``prefs_consolidated``) and reads it back on its first pass in a
new process. A failed window records nothing and is retried from the same row.
A transcript with no recorded position re-reads at most ``_PREFS_RESEED_MAX_ROWS``
rows past the marker instead of everything after it.
"""

from __future__ import annotations

import asyncio
import time
from unittest.mock import AsyncMock, patch

import pytest
from history_consolidation_retry_helpers import KEY, _make_consolidator, _off_loop

from kiro_crew import history as history_mod
from kiro_crew import history_consolidation as consolidation_facade
from kiro_crew.history import ConversationLog
from kiro_crew.history_consolidation import _PREFS_RESEED_MAX_ROWS

THRESHOLD = history_mod._CONSOLIDATION_THRESHOLD
DONE = {"noop": True}


class _Clock:
    """The ``time`` module with a ``time()`` the test sets, so deadlines are exact."""

    def __init__(self, now: float) -> None:
        self.now = now

    def time(self) -> float:
        return self.now

    def __getattr__(self, name: str):
        return getattr(time, name)


@pytest.fixture
def clock(monkeypatch) -> _Clock:
    fake = _Clock(1_000_000.0)
    monkeypatch.setattr(consolidation_facade, "_time", fake)
    return fake


def _row(i: int) -> str:
    return f"row-{i:04d}"


def _new_log(tmp_path) -> ConversationLog:
    log = ConversationLog(base_dir=tmp_path / "sessions")
    log.init()
    return log


def _append(log: ConversationLog, start: int, count: int) -> None:
    with history_mod.allow_on_loop_persist():
        for i in range(start, start + count):
            log.append(KEY, "user", _row(i))


async def _run_threshold(c) -> None:
    c.maybe_consolidate(KEY)
    await asyncio.gather(*list(c._tasks), return_exceptions=True)


def _prompts(spy: AsyncMock) -> list[str]:
    return [call.args[0] for call in spy.await_args_list]


@pytest.mark.asyncio
async def test_a_restart_resumes_at_the_recorded_window_end(tmp_path, clock):
    log = _new_log(tmp_path)
    _append(log, 0, THRESHOLD)
    before = _make_consolidator(log)
    with patch.object(before, "_call_llm", AsyncMock(return_value=DONE)) as spy:
        await _run_threshold(before)
    spy.assert_awaited_once()
    assert log.prefs_position(KEY) == (THRESHOLD, 0)

    _append(log, THRESHOLD, THRESHOLD)
    after = _make_consolidator(log)  # a new process: nothing in memory
    with patch.object(after, "_call_llm", AsyncMock(return_value=DONE)) as spy:
        await _run_threshold(after)

    (prompt,) = _prompts(spy)
    assert _row(THRESHOLD) in prompt
    assert _row(0) not in prompt and _row(THRESHOLD - 1) not in prompt
    assert log.prefs_position(KEY) == (2 * THRESHOLD, 0)


@pytest.mark.asyncio
async def test_a_failed_window_keeps_the_recorded_position_and_is_retried(tmp_path, clock):
    log = _new_log(tmp_path)
    _append(log, 0, THRESHOLD)
    c = _make_consolidator(log)
    with patch.object(c, "_call_llm", AsyncMock(return_value=DONE)):
        await _run_threshold(c)
    _append(log, THRESHOLD, THRESHOLD)

    with patch.object(c, "_call_llm", AsyncMock(return_value=None)) as failed:
        await _run_threshold(c)
    failed.assert_awaited_once()
    assert log.prefs_position(KEY) == (THRESHOLD, 0)
    assert c._prefs_offset[KEY] == THRESHOLD

    # Retried once the in-memory backoff is over, from the same row.
    clock.now = c._prefs_retry[KEY][1]
    with patch.object(c, "_call_llm", AsyncMock(return_value=DONE)) as retried:
        await _run_threshold(c)
    (prompt,) = _prompts(retried)
    assert _row(THRESHOLD) in prompt and _row(THRESHOLD - 1) not in prompt
    assert log.prefs_position(KEY) == (2 * THRESHOLD, 0)


@pytest.mark.asyncio
async def test_a_failed_window_is_retried_after_a_restart(tmp_path, clock):
    log = _new_log(tmp_path)
    _append(log, 0, THRESHOLD)
    c = _make_consolidator(log)
    with patch.object(c, "_call_llm", AsyncMock(return_value=DONE)):
        await _run_threshold(c)
    _append(log, THRESHOLD, THRESHOLD)
    with patch.object(c, "_call_llm", AsyncMock(return_value=None)):
        await _run_threshold(c)

    restarted = _make_consolidator(log)
    with patch.object(restarted, "_call_llm", AsyncMock(return_value=DONE)) as spy:
        await _run_threshold(restarted)
    (prompt,) = _prompts(spy)
    assert _row(THRESHOLD) in prompt and _row(THRESHOLD - 1) not in prompt


@pytest.mark.asyncio
async def test_no_window_is_prompted_twice_across_a_restart(tmp_path, clock):
    log = _new_log(tmp_path)
    prompts: list[str] = []
    for start in range(0, 3 * THRESHOLD, THRESHOLD):
        _append(log, start, THRESHOLD)
        c = _make_consolidator(log)  # every window in a fresh process
        with patch.object(c, "_call_llm", AsyncMock(return_value=DONE)) as spy:
            await _run_threshold(c)
        prompts += _prompts(spy)

    assert len(prompts) == 3
    for i in range(3 * THRESHOLD):
        assert sum(_row(i) in p for p in prompts) == 1, _row(i)


@pytest.mark.asyncio
async def test_a_late_older_window_end_does_not_move_the_position_back(tmp_path):
    log = _new_log(tmp_path)
    _append(log, 0, 3)
    await _off_loop(lambda: log.mark_prefs_consolidated(KEY, 3, 0))
    await _off_loop(lambda: log.mark_prefs_consolidated(KEY, 1, 0))
    assert log.prefs_position(KEY) == (3, 0)
    # An end counted under another generation describes replaced rows.
    await _off_loop(lambda: log.mark_prefs_consolidated(KEY, 3, 7))
    assert log.prefs_position(KEY) == (3, 0)


@pytest.mark.asyncio
@pytest.mark.parametrize("marker", [0, 250])
async def test_a_transcript_with_no_recorded_position_rereads_a_bounded_tail(
    tmp_path, clock, marker
):
    total = 300
    log = _new_log(tmp_path)
    _append(log, 0, total)
    if marker:
        await _off_loop(lambda: log.mark_consolidated(KEY, marker, 0))
    assert log.prefs_position(KEY) is None

    c = _make_consolidator(log)
    with patch.object(c, "_call_llm", AsyncMock(return_value=DONE)) as spy:
        await _run_threshold(c)

    start = max(marker, total - _PREFS_RESEED_MAX_ROWS)
    (prompt,) = _prompts(spy)
    assert _row(start) in prompt and _row(total - 1) in prompt
    assert _row(start - 1) not in prompt
    assert log.prefs_position(KEY) == (total, 0)
    # The rows before ``start`` stay for the history pass.
    assert log.consolidated_offset(KEY) == marker


@pytest.mark.asyncio
async def test_a_position_from_another_generation_rereads_a_bounded_tail(tmp_path, clock):
    total = 300
    log = _new_log(tmp_path)
    _append(log, 0, total)
    await _off_loop(lambda: log.mark_prefs_consolidated(KEY, total, 0))
    # A rotation or rewrite moved the generation: the recorded end counts replaced rows.
    await _off_loop(lambda: log.update_metadata(KEY, {"rotation_generation": 1}))

    c = _make_consolidator(log)
    with patch.object(c, "_call_llm", AsyncMock(return_value=DONE)) as spy:
        await _run_threshold(c)

    start = max(log.consolidated_offset(KEY), total - _PREFS_RESEED_MAX_ROWS)
    (prompt,) = _prompts(spy)
    assert _row(start) in prompt and _row(total - 1) in prompt
    assert _row(start - 1) not in prompt
    assert log.prefs_position(KEY) == (total, 1)
