"""Tracing seam. Agents only ever talk to the Tracer protocol in this file.

NullTracer is the default and does nothing. LangfuseTracer is opt-in (Langfuse v3 SDK, OTel based):
tracer_from_env() returns it only when LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY are set and the
SDK imports. Every Langfuse call is wrapped so a tracing problem can never break an agent turn.
Langfuse may start after the agents, so the health probe runs at the start of a turn (at most every 30 s) until the
first success; until then the tracer behaves as NullTracer and logs the first failure only.
"""

from __future__ import annotations

import logging
import os
import threading
import time
from contextlib import contextmanager
from typing import Any, Callable, ContextManager, Iterator, Protocol

import httpx

log = logging.getLogger("agent")
PROBE_EVERY = 30.0  # seconds between Langfuse health probes until the first success


class TurnTrace(Protocol):
    def generation(self, model: str, input: Any, output: Any, usage: dict | None) -> None: ...
    def tool(self, name: str, args: dict, result: dict) -> None: ...
    def event(self, name: str, data: dict) -> None: ...


class Tracer(Protocol):
    def turn(self, role: str, meta: dict) -> ContextManager[TurnTrace]: ...


class _NullTrace:
    def generation(self, model: str, input: Any, output: Any, usage: dict | None) -> None:
        pass

    def tool(self, name: str, args: dict, result: dict) -> None:
        pass

    def event(self, name: str, data: dict) -> None:
        pass


class NullTracer:
    @contextmanager
    def turn(self, role: str, meta: dict) -> Iterator[TurnTrace]:
        yield _NullTrace()


def _safe(fn: Callable[[], Any]) -> None:
    try:
        fn()
    except Exception as e:  # tracing must never break a turn
        log.debug("tracing call failed: %s", e)


class _LangfuseTrace:
    def __init__(self, client: Any, span: Any) -> None:
        self.client, self.span = client, span

    def generation(self, model: str, input: Any, output: Any, usage: dict | None) -> None:
        def go() -> None:
            with self.client.start_as_current_generation(
                    name="responses.create", model=model, input=input, output=output,
                    usage_details=usage or None):
                pass
        _safe(go)

    def tool(self, name: str, args: dict, result: dict) -> None:
        err = result.get("error") if isinstance(result, dict) else None
        code = err.get("code") if isinstance(err, dict) else None

        def go() -> None:
            with self.client.start_as_current_span(
                    name=f"tool:{name}", input=args, output=result,
                    metadata={"error_code": code} if code else None,
                    level="ERROR" if code else None):
                pass
        _safe(go)

    def event(self, name: str, data: dict) -> None:
        _safe(lambda: self.client.create_event(name=name, input=data))


class LangfuseTracer:
    def __init__(self, host: str, public_key: str, secret_key: str,
                 probe: Callable[[], bool] | None = None,
                 client_factory: Callable[..., Any] | None = None,
                 probe_every: float = PROBE_EVERY) -> None:
        self.probe_every = probe_every
        self.host, self.public_key, self.secret_key = host.rstrip("/"), public_key, secret_key
        self.probe = probe or self._health
        self.client_factory = client_factory or self._default_client
        self.client: Any = None
        self.warned = False
        self.next_probe = 0.0  # monotonic time of the next health probe while Langfuse is down

    def _health(self) -> bool:
        return httpx.get(f"{self.host}/api/public/health", timeout=2.0).status_code == 200

    def _default_client(self, host: str, public_key: str, secret_key: str) -> Any:
        from langfuse import Langfuse
        return Langfuse(public_key=public_key, secret_key=secret_key, host=host)

    def _ready(self) -> bool:
        if self.client is not None:
            return True
        # The probe blocks the turn (up to 2 s), so a down Langfuse is retried at most every probe_every seconds.
        now = time.monotonic()
        if now < self.next_probe:
            return False
        self.next_probe = now + self.probe_every
        try:
            ok = bool(self.probe())
            if ok:
                self.client = self.client_factory(self.host, self.public_key, self.secret_key)
                log.info("langfuse reachable at %s; tracing on", self.host)
                return True
            reason = "health check failed"
        except Exception as e:
            reason = str(e)
        if not self.warned:
            self.warned = True
            log.warning("langfuse not reachable at %s (%s); tracing off until it is", self.host, reason)
        return False

    @contextmanager
    def turn(self, role: str, meta: dict) -> Iterator[TurnTrace]:
        if not self._ready():
            yield _NullTrace()
            return
        client = self.client
        try:
            cm = client.start_as_current_span(name=f"turn:{role}", metadata=meta)
            span = cm.__enter__()
        except Exception as e:
            log.debug("langfuse turn start failed: %s", e)
            yield _NullTrace()
            return
        _safe(lambda: span.update_trace(name=f"turn:{role}", metadata=meta))
        exc: tuple = (None, None, None)
        try:
            yield _LangfuseTrace(client, span)
        except BaseException as e:
            exc = (type(e), e, e.__traceback__)
            raise
        finally:
            _safe(lambda: cm.__exit__(*exc))
            # flush() can block for ~30 s if Langfuse died; never let that stall a turn.
            threading.Thread(target=_safe, args=(client.flush,), name="langfuse-flush",
                             daemon=True).start()


def tracer_from_env() -> Tracer:
    public, secret = os.environ.get("LANGFUSE_PUBLIC_KEY", ""), os.environ.get("LANGFUSE_SECRET_KEY", "")
    if not (public and secret):
        return NullTracer()
    try:
        import langfuse  # noqa: F401  (guarded: agents work without the SDK)
    except ImportError:
        log.warning("LANGFUSE keys set but the langfuse SDK is not installed; tracing off")
        return NullTracer()
    host = os.environ.get("LANGFUSE_HOST", "http://127.0.0.1:3000")
    return LangfuseTracer(host, public, secret)
