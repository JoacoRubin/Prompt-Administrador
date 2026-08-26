"""Cuánto se cree lo que el modelo propuso."""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True, slots=True)
class Confianza:
    """Valor entre 0 y 1 que decide si el asistente actúa o pregunta.

    El umbral vive acá y no en el prompt ni en el controlador porque es una
    decisión de producto: cuánto riesgo de equivocarse se acepta antes de
    molestar al usuario con una repregunta. Subirlo hace al asistente más
    cauto y más molesto; bajarlo lo hace más ágil y más peligroso.
    """

    valor: float

    UMBRAL = 0.75

    def __post_init__(self) -> None:
        if not 0.0 <= self.valor <= 1.0:
            raise ValueError(f"La confianza debe estar entre 0 y 1, llegó {self.valor}")

    @classmethod
    def desconocida(cls) -> Confianza:
        """Para cuando el modelo no reporta confianza.

        El default es 0 y no 1 a propósito: un proveedor que no sabe decir
        cuánto confía en su respuesta no gana el beneficio de la duda.
        """
        return cls(0.0)

    @property
    def es_suficiente(self) -> bool:
        return self.valor >= self.UMBRAL
