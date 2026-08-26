"""El contrato de "algo que entiende una frase".

Este es el ÚNICO punto del sistema donde entra un modelo de lenguaje. Todo lo
que pasa después —la política, el emparejador, la ejecución— es código
determinista.

Esa frontera es deliberada y es la decisión de arquitectura más importante del
proyecto. Se puede señalar un archivo y decir "acá entra la IA, de acá para
adentro no hay inferencia". Un sistema donde el LLM decide en cinco lugares
distintos no se puede razonar, ni testear, ni auditar cuando falla.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Protocol

from .comando import ComandoVoz


@dataclass(frozen=True, slots=True)
class ContextoDeComprension:
    """Lo que el comprensor necesita saber además de la frase.

    Los títulos de las tareas actuales se le pasan al modelo para que pueda
    distinguir un título nuevo de una referencia a algo que ya existe. Sin esa
    lista, "completá comprar leche" es ambiguo: ¿es una tarea nueva llamada
    "completá comprar leche" o una orden sobre una tarea que ya está?
    """

    tareas_actuales: tuple[str, ...] = ()
    # Los últimos turnos, para resolver frases que dependen de lo anterior:
    # "sí, esa", "la primera", "no, la otra".
    turnos_previos: tuple[str, ...] = ()
    metadatos: dict[str, str] = field(default_factory=dict)


class Comprensor(Protocol):
    """Convierte una frase en un comando estructurado."""

    @property
    def nombre(self) -> str: ...

    async def comprender(self, texto: str, contexto: ContextoDeComprension) -> ComandoVoz: ...
