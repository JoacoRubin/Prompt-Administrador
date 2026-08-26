"""El contrato de "dónde viven las tareas".

Detrás de este puerto está el backend Node que ya existe. El asistente no sabe
que es Express, ni Mongo, ni que hay JWT: pide tareas y las modifica.

Esto es lo que permite decir en una revisión de arquitectura que el plano de
voz y el plano de negocio están separados de verdad. El backend Node siguió
intacto —no se le tocó una línea— y el asistente se enchufa como un cliente más.
"""

from __future__ import annotations

from typing import Protocol

from .tarea import Tarea


class RepositorioTareas(Protocol):
    async def listar(self) -> list[Tarea]: ...

    async def crear(self, texto: str) -> Tarea: ...

    async def marcar(self, id_tarea: str, hecha: bool) -> Tarea: ...

    async def eliminar(self, id_tarea: str) -> None: ...
