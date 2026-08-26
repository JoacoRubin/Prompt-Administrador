"""Lo que el asistente resolvió hacer con la propuesta del modelo."""

from __future__ import annotations

from dataclasses import dataclass
from enum import Enum, auto

from asistente_voz.comprension.domain.comando import ComandoVoz
from asistente_voz.tareas.domain.tarea import Tarea


class Accion(Enum):
    """Los cuatro desenlaces posibles. No hay un quinto."""

    EJECUTAR = auto()
    """Se hace, sin preguntar nada."""

    CONFIRMAR = auto()
    """Se entendió, pero tiene consecuencias: hace falta un sí explícito."""

    ACLARAR = auto()
    """Falta un dato o hay ambigüedad: hace falta más información."""

    RECHAZAR = auto()
    """No se entendió qué se quería. No hay nada que ejecutar ni que confirmar."""


@dataclass(frozen=True, slots=True)
class Decision:
    """Qué hacer, sobre qué, y qué decirle al usuario.

    El `mensaje` no es decoración: el asistente contesta hablando, así que toda
    decisión tiene que traer algo pronunciable. Una decisión sin mensaje es un
    silencio, y un asistente que se queda mudo parece roto aunque funcione.
    """

    accion: Accion
    mensaje: str
    comando: ComandoVoz
    objetivo: Tarea | None = None
    # Las candidatas en conflicto cuando hay que desambiguar. El canal decide
    # cómo mostrarlas: la voz las enumera, WhatsApp las manda como botones.
    opciones: tuple[Tarea, ...] = ()

    @property
    def requiere_respuesta_del_usuario(self) -> bool:
        return self.accion in (Accion.CONFIRMAR, Accion.ACLARAR)
