"""La tarea, vista desde el asistente.

Es un espejo mínimo de lo que guarda el backend Node: identificador, texto y si
está hecha. El asistente no necesita saber nada más, y cuanto menos sepa, menos
se rompe cuando el backend cambie.
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True, slots=True)
class Tarea:
    id: str
    texto: str
    hecha: bool = False
