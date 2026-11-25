"""Thin async wrapper over Relate's HTTP Query API v2 (doc 7.6)."""

from __future__ import annotations

from typing import Any

import httpx


class RelateError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message


class RelateClient:
    def __init__(self, base_url: str, user: str, password: str, database: str = "neo4j",
                 transport: httpx.AsyncBaseTransport | None = None):
        self._url = f"{base_url.rstrip('/')}/db/{database}/query/v2"
        self._http = httpx.AsyncClient(auth=(user, password), timeout=10.0, transport=transport)

    async def run(self, statement: str, params: dict[str, Any] | None = None
                  ) -> tuple[list[dict[str, Any]], float]:
        """Run one statement. Returns (rows as dicts, Relate's elapsed_ms)."""
        resp = await self._http.post(
            self._url, json={"statement": statement, "parameters": params or {}}
        )
        if resp.status_code == 401:
            raise RelateError("unauthorized", "Relate rejected the credentials")
        body = resp.json()
        if body.get("errors"):
            err = body["errors"][0]
            raise RelateError(err.get("code", "unknown"), err.get("message", ""))
        data = body.get("data", {})
        fields = data.get("fields", [])
        rows = [dict(zip(fields, values)) for values in data.get("values", [])]
        return rows, float(body.get("timings", {}).get("elapsed_ms", 0.0))

    async def close(self) -> None:
        await self._http.aclose()
