"""Repositorio en memoria.

Implementación real del puerto, no un mock. Permite ejercitar la cadena entera
—transcribir, comprender, decidir, ejecutar, contestar— sin levantar Mongo ni
el backend Node, en milisegundos y sin flakiness.

Cuando el asistente falla en un test contra este repositorio, el problema está
en el asistente. Esa certeza es todo el valor de tener un doble determinista.
"""

from __future__ import annotations

from itertools import count

from asistente_voz.tareas.domain.tarea import Tarea


class RepositorioEnMemoria:
    def __init__(self, iniciales: list[Tarea] | None = None) -> None:
        self._tareas: dict[str, Tarea] = {t.id: t for t in (iniciales or [])}
        self._siguiente_id = count(len(self._tareas) + 1)

    async def listar(self) -> list[Tarea]:
        return list(self._tareas.values())

    async def crear(self, texto: str) -> Tarea:
        tarea = Tarea(id=str(next(self._siguiente_id)), texto=texto, hecha=False)
        self._tareas[tarea.id] = tarea
        return tarea

    async def marcar(self, id_tarea: str, hecha: bool) -> Tarea:
        anterior = self._tareas[id_tarea]
        # `Tarea` es inmutable: marcar produce una tarea nueva, no muta la vieja.
        actualizada = Tarea(id=anterior.id, texto=anterior.texto, hecha=hecha)
        self._tareas[id_tarea] = actualizada
        return actualizada

    async def eliminar(self, id_tarea: str) -> None:
        self._tareas.pop(id_tarea, None)
