"""Cliente del backend Node que ya existe.

El backend NO se tocó para este proyecto. Ni una línea. El asistente de voz se
enchufa como un cliente HTTP más, igual que el frontend React, y por eso los
384 tests del backend siguen siendo válidos sin revisar.

HALLAZGO ABIERTO — V-001: el sobre de respuesta del backend es inconsistente.
  GET    /tasks      -> {success, data: [...], pageInfo}
  POST   /tasks      -> la tarea cruda, sin sobre
  PATCH  /tasks/:id  -> la tarea cruda, sin sobre
  DELETE /tasks/:id  -> {success, data: {id}}
Este adaptador absorbe las dos formas en `_a_tarea` en vez de romperse. Se
documenta y no se arregla a propósito: cambiar el contrato del backend rompería
al frontend React, y ese cambio necesita su propia migración coordinada.
"""

from __future__ import annotations

from typing import Any

import httpx

from asistente_voz.tareas.domain.tarea import Tarea


class ErrorDelBackend(RuntimeError):
    """El backend contestó algo que no se puede usar."""


class RepositorioHttp:
    """Adaptador HTTP sobre `/tasks` del backend Node."""

    def __init__(
        self,
        base_url: str,
        token: str,
        cliente: httpx.AsyncClient | None = None,
        timeout_s: float = 10.0,
    ) -> None:
        self._base_url = base_url.rstrip("/")
        self._token = token
        self._propio = cliente is None
        self._cliente = cliente or httpx.AsyncClient(timeout=timeout_s)

    async def cerrar(self) -> None:
        if self._propio:
            await self._cliente.aclose()

    @property
    def _cabeceras(self) -> dict[str, str]:
        return {"Authorization": f"Bearer {self._token}", "Content-Type": "application/json"}

    async def listar(self) -> list[Tarea]:
        respuesta = await self._cliente.get(
            f"{self._base_url}/tasks", headers=self._cabeceras
        )
        cuerpo = self._cuerpo(respuesta)
        crudas = cuerpo.get("data", []) if isinstance(cuerpo, dict) else cuerpo
        return [self._a_tarea(t) for t in crudas]

    async def crear(self, texto: str) -> Tarea:
        respuesta = await self._cliente.post(
            f"{self._base_url}/tasks", headers=self._cabeceras, json={"text": texto}
        )
        return self._a_tarea(self._cuerpo(respuesta))

    async def marcar(self, id_tarea: str, hecha: bool) -> Tarea:
        respuesta = await self._cliente.patch(
            f"{self._base_url}/tasks/{id_tarea}", headers=self._cabeceras, json={"done": hecha}
        )
        return self._a_tarea(self._cuerpo(respuesta))

    async def eliminar(self, id_tarea: str) -> None:
        respuesta = await self._cliente.delete(
            f"{self._base_url}/tasks/{id_tarea}", headers=self._cabeceras
        )
        self._cuerpo(respuesta)

    def _cuerpo(self, respuesta: httpx.Response) -> Any:
        if respuesta.status_code >= 400:
            # El backend contesta el error en `error` y a veces en `message`.
            detalle = "sin detalle"
            try:
                cuerpo = respuesta.json()
                detalle = cuerpo.get("error") or cuerpo.get("message") or detalle
            except Exception:
                detalle = respuesta.text[:200]
            raise ErrorDelBackend(f"HTTP {respuesta.status_code}: {detalle}")
        return respuesta.json()

    def _a_tarea(self, cruda: dict[str, Any]) -> Tarea:
        """Absorbe el sobre inconsistente descrito en V-001."""
        if "data" in cruda and isinstance(cruda["data"], dict):
            cruda = cruda["data"]
        return Tarea(
            id=str(cruda.get("_id") or cruda.get("id") or ""),
            texto=cruda.get("text", ""),
            hecha=bool(cruda.get("done", False)),
        )
