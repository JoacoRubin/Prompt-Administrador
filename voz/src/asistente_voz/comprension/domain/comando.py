"""Lo que el modelo propuso, listo para que la política lo juzgue.

Un `ComandoVoz` NO es una orden: es una PROPUESTA. Existir no lo habilita a
ejecutarse. Quien decide si se ejecuta, se confirma o se aclara es la política
de `dialogo`, que además ve el estado de la conversación y las tareas reales.

Esa separación es deliberada. El modelo de lenguaje entra al sistema por un
solo lugar, produce un objeto tipado y cerrado, y a partir de ahí todo lo que
pasa es código determinista que se puede testear sin red.
"""

from __future__ import annotations

from dataclasses import dataclass

from .confianza import Confianza
from .entidades import Entidades
from .intencion import Intencion


@dataclass(frozen=True, slots=True)
class ComandoVoz:
    """Propuesta estructurada derivada de una transcripción."""

    intencion: Intencion
    entidades: Entidades
    confianza: Confianza
    # Se conserva para auditar por qué el asistente hizo lo que hizo, y para
    # alimentar el dataset de evaluación con los casos que salieron mal.
    transcripcion: str

    def faltantes(self) -> tuple[str, ...]:
        """Qué le falta para poder ejecutarse. Vacío significa completo.

        Devuelve nombres en vez de un booleano porque el asistente tiene que
        poder repreguntar con precisión: "¿qué tarea querés borrar?" es útil,
        "no entendí" no lo es.
        """
        if self.intencion is Intencion.DESCONOCIDA:
            return ("intencion",)
        if self.intencion.exige_titulo and self.entidades.titulo is None:
            return ("titulo",)
        if self.intencion.exige_objetivo and not self.entidades.apunta_a_una_tarea:
            return ("objetivo",)
        return ()

    @property
    def esta_completo(self) -> bool:
        return not self.faltantes()
