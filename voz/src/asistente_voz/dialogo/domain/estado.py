"""Memoria conversacional: lo que el asistente recuerda entre turnos.

Sin esto, "sí, dale" es ruido. Con esto, es la respuesta a la pregunta que el
asistente hizo hace dos segundos.

El estado es INMUTABLE. Cada turno produce un estado nuevo en vez de mutar el
anterior, lo que da tres cosas gratis: historial, tests triviales, y ausencia de
la clase de bug donde dos pedidos concurrentes del mismo usuario se pisan el
contexto mutuamente.
"""

from __future__ import annotations

import unicodedata
from dataclasses import dataclass, field
from enum import Enum, auto

from .decision import Decision


class Respuesta(Enum):
    AFIRMATIVA = auto()
    NEGATIVA = auto()
    OTRA = auto()
    """Ni sí ni no: una instrucción nueva, o una elección entre opciones."""


_AFIRMATIVAS = frozenset(
    """si sip sipi dale obvio correcto exacto eso confirmo ok oka okey afirmativo
    claro seguro perfecto listo bueno bien adelante""".split()
)

_NEGATIVAS = frozenset(
    """no nop nope cancela cancelar para parar negativo olvidate deja dejar
    nada mejorno""".split()
)


def _sin_tildes(texto: str) -> str:
    descompuesto = unicodedata.normalize("NFD", texto)
    return "".join(c for c in descompuesto if unicodedata.category(c) != "Mn")


def interpretar_respuesta(texto: str) -> Respuesta:
    """Clasifica un sí, un no, o algo distinto.

    Se resuelve con reglas y no con LLM a propósito: gastar una llamada de red
    para decidir si "dale" significa sí sería pagar latencia y plata por algo
    que una lista de palabras resuelve mejor y en microsegundos.

    La regla clave está en el límite de longitud: "no" es una negación, pero
    "no, borrá la del dentista" es una instrucción nueva que empieza con no.
    Clasificar la segunda como negativa haría que el asistente cancele en vez
    de obedecer.
    """
    limpio = _sin_tildes(texto.strip().lower())
    palabras = [p.strip(".,;:!¡?¿") for p in limpio.split()]
    palabras = [p for p in palabras if p]

    if not palabras:
        return Respuesta.OTRA

    # Más de dos palabras con contenido ya no es un sí o un no pelado.
    # Ojo con qué se descarta acá: "bien" NO va en esta lista aunque parezca
    # relleno, porque es la palabra que carga el significado en "está bien".
    significativas = [p for p in palabras if p not in {"esta", "pues", "y", "eh"}]
    if len(significativas) > 2:
        return Respuesta.OTRA

    conjunto = set(palabras)
    if conjunto & _AFIRMATIVAS:
        return Respuesta.AFIRMATIVA
    if conjunto & _NEGATIVAS:
        return Respuesta.NEGATIVA
    return Respuesta.OTRA


@dataclass(frozen=True, slots=True)
class Turno:
    usuario: str
    asistente: str


@dataclass(frozen=True, slots=True)
class EstadoConversacion:
    """Lo que se recuerda de esta conversación."""

    turnos: tuple[Turno, ...] = ()
    pendiente: Decision | None = None
    metadatos: dict[str, str] = field(default_factory=dict)

    # Cuántos turnos se conservan. Mandarle 300 turnos al modelo cuesta plata,
    # agrega latencia y empeora la respuesta: el contexto viejo distrae más de
    # lo que aporta.
    MAXIMO_TURNOS = 8

    @classmethod
    def vacio(cls) -> EstadoConversacion:
        return cls()

    @property
    def esperando_confirmacion(self) -> bool:
        return self.pendiente is not None

    def con_turno(self, usuario: str, asistente: str) -> EstadoConversacion:
        historial = (*self.turnos, Turno(usuario=usuario, asistente=asistente))
        return EstadoConversacion(
            turnos=historial[-self.MAXIMO_TURNOS :],
            pendiente=self.pendiente,
            metadatos=self.metadatos,
        )

    def con_pendiente(self, decision: Decision) -> EstadoConversacion:
        if not decision.requiere_respuesta_del_usuario:
            raise ValueError(
                f"La decisión {decision.accion.name} no espera respuesta: no puede quedar pendiente"
            )
        return EstadoConversacion(
            turnos=self.turnos, pendiente=decision, metadatos=self.metadatos
        )

    def sin_pendiente(self) -> EstadoConversacion:
        return EstadoConversacion(turnos=self.turnos, pendiente=None, metadatos=self.metadatos)

    def para_el_modelo(self) -> tuple[str, ...]:
        """Historial aplanado para meter en el prompt del comprensor."""
        return tuple(f"Usuario: {t.usuario} | Asistente: {t.asistente}" for t in self.turnos)
