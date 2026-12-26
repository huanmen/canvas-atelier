import asyncio
from pathlib import Path
from unittest.mock import AsyncMock
from types import SimpleNamespace
import pytest
from gate.config import AutoStop
from gate.state import State
from gate.stopper import Snapshot, evaluate
from gate.queue import JobManager


def manager(tmp_path):
    obj = object.__new__(JobManager)
    obj.settings = SimpleNamespace(queue_auto_wake=True, state_dir=str(tmp_path))
    obj.session = SimpleNamespace(machine=SimpleNamespace(state=State.SLEEPING), clock=lambda: 10000,
                                  wake=AsyncMock(return_value=SimpleNamespace(refused='')))
    obj.db = SimpleNamespace(list_jobs=lambda **kw: [dict(id='one', profile_id='tiny', created_at=1)])
    return obj


async def test_concurrent_pending_work_wakes_once_and_cooldown_survives_restart(tmp_path):
    m = manager(tmp_path)
    await asyncio.gather(*(m.wake_for_pending_jobs() for _ in range(20)))
    assert m.session.wake.await_count == 1
    other = manager(tmp_path)
    await other.wake_for_pending_jobs()
    other.session.wake.assert_not_awaited()


async def test_no_pending_or_already_booting_does_not_wake(tmp_path):
    m = manager(tmp_path)
    m.db.list_jobs = lambda **kw: []
    await m.wake_for_pending_jobs()
    m.session.wake.assert_not_awaited()
    m.session.machine.state = State.ALLOCATING
    await m.wake_for_pending_jobs()
    m.session.wake.assert_not_awaited()


def test_full_twenty_minutes_after_queue_drained_and_never_while_busy():
    cfg = AutoStop(idle_timeout_min=20, stop_on_page_close_min=0)
    base = dict(state=State.READY,state_since=0,session_started=0,last_activity=100,
                open_clients=0,clients_zero_since=None,extends_used=0,cu_today=0,cu_month=0,cu_balance=100)
    assert not evaluate(cfg,Snapshot(now=1299,queue_busy=False,**base)).stop
    assert evaluate(cfg,Snapshot(now=1300,queue_busy=False,**base)).reason == 'idle'
    assert not evaluate(cfg,Snapshot(now=1300,queue_busy=True,**base)).stop
