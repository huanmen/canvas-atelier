"""Pure auto-stop / wake-admission rules. No I/O except gpu_down, which reads two state files:
the app feeds in a Snapshot and acts on the returned Decision, which keeps every rule unit-testable."""
from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

from .config import AutoStop, in_quiet_hours
from .state import State


@dataclass(frozen=True)
class Snapshot:
    now: float
    state: State
    state_since: float
    session_started: float | None
    last_activity: float  # last HTTP request or ws client message
    queue_busy: bool  # ComfyUI queue non-empty
    open_clients: int  # connected ws clients (tabs)
    clients_zero_since: float | None
    extends_used: int
    cu_today: float
    cu_month: float
    cu_balance: float | None


@dataclass(frozen=True)
class Decision:
    stop: bool
    reason: str = ""
    warn: str = ""
    remaining_s: float | None = None


def session_limit_s(cfg: AutoStop, extends_used: int) -> float:
    return (cfg.max_session_hours + extends_used * cfg.extend_hours) * 3600


def can_extend(cfg: AutoStop, extends_used: int) -> bool:
    return extends_used < cfg.extend_max_times


def admit_wake(cfg: AutoStop, now: float, cu_today: float, cu_month: float, cu_balance: float | None) -> tuple[bool, str]:
    t = datetime.fromtimestamp(now).time()
    if in_quiet_hours(cfg.quiet_hours, t):
        return False, "quiet_hours"
    if cfg.daily_cu_budget and cu_today >= cfg.daily_cu_budget:
        return False, "daily_budget"
    if cfg.monthly_cu_budget and cu_month >= cfg.monthly_cu_budget:
        return False, "monthly_budget"
    if cu_balance is not None and cu_balance < cfg.min_cu_balance:
        return False, "low_balance"
    return True, ""



NO_STOCK_WAIT_S = 300
WAKE_TRIES = 3


def _saved(state_dir, name: str) -> dict:
    try:
        found = json.loads((Path(state_dir) / name).read_text())
    except (OSError, ValueError):
        return {}
    return found if isinstance(found, dict) else {}


def last_allocation(state_dir) -> dict:
    """上一次向谷歌申请显卡的记录：refused 要等管理员处理，no_stock_at 是暂时没货的时间。"""
    return _saved(state_dir, "rest-allocation.json")


def gpu_down(session, state_dir, queued: int) -> dict | None:
    """显卡现在为什么用不了，以及还有多少秒会再试；能用时为 None。只看不改。"""
    state = session.machine.state
    if state not in (State.SLEEPING, State.ALLOCATING, State.FAILED, State.STOPPING):
        return None
    now, last = session.clock(), last_allocation(state_dir)
    if last.get("refused"):
        return {"reason": "refused", "retry_in": None}
    if state != State.ALLOCATING:
        ok, why = admit_wake(session.settings.auto_stop, now, session.ledger.today(), session.ledger.month(), session.ledger.balance)
        if not ok:
            return {"reason": why, "retry_in": None}
    since = now - last.get("no_stock_at", 0)
    # 有人排队时网关会一直替他们再试；没人排队时等够时间就放开，让下一个人来试
    if since < NO_STOCK_WAIT_S or (since < 3 * NO_STOCK_WAIT_S and (queued or state == State.ALLOCATING)):
        return {"reason": "no_stock", "retry_in": 0 if state == State.ALLOCATING else max(0, round(NO_STOCK_WAIT_S - since))}
    if queued and state == State.SLEEPING and _saved(state_dir, "queue-wake.json").get("attempts", 0) >= WAKE_TRIES:
        return {"reason": "stuck", "retry_in": None}
    return None


def evaluate(cfg: AutoStop, s: Snapshot) -> Decision:
    if s.state in (State.SLEEPING, State.STOPPING):
        return Decision(False)
    if s.state == State.FAILED:
        return Decision(True, "failed")
    boot_like = s.state in (State.ALLOCATING, State.INSTALLING, State.DOWNLOADING, State.BOOTING, State.SMOKE_TESTING)
    if boot_like and s.now - (s.session_started or s.state_since) > cfg.boot_timeout_min * 60:
        return Decision(True, "boot_timeout")
    t = datetime.fromtimestamp(s.now).time()
    if in_quiet_hours(cfg.quiet_hours, t):
        return Decision(True, "quiet_hours")
    if cfg.daily_cu_budget and s.cu_today >= cfg.daily_cu_budget:
        return Decision(True, "daily_budget")
    if cfg.monthly_cu_budget and s.cu_month >= cfg.monthly_cu_budget:
        return Decision(True, "monthly_budget")
    if s.cu_balance is not None and s.cu_balance < cfg.min_cu_balance:
        return Decision(True, "low_balance")
    remaining = None
    if s.session_started is not None:
        remaining = session_limit_s(cfg, s.extends_used) - (s.now - s.session_started)
        if remaining <= 0:
            return Decision(True, "max_session", remaining_s=0)
    if s.state != State.READY:
        return Decision(False, remaining_s=remaining)
    if not s.queue_busy:
        if cfg.idle_timeout_min and s.now - s.last_activity >= cfg.idle_timeout_min * 60:
            return Decision(True, "idle", remaining_s=remaining)
        if (cfg.stop_on_page_close_min and s.open_clients == 0 and s.clients_zero_since is not None
                and (s.now - s.state_since >= 180)
                and (s.now - s.last_activity >= 60)
                and s.now - s.clients_zero_since >= cfg.stop_on_page_close_min * 60):
            return Decision(True, "page_closed", remaining_s=remaining)
    warn = ""
    if remaining is not None and remaining <= cfg.warn_before_min * 60:
        warn = "session_ending"
    return Decision(False, warn=warn, remaining_s=remaining)
