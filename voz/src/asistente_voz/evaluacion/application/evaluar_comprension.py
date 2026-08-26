"""Corre un comprensor contra el banco y reporta cómo le fue.

Sirve para CUALQUIER implementación del puerto `Comprensor`. Esa es la razón de
que exista: permite comparar el baseline por reglas contra Gemini contra lo que
venga, con el mismo banco y las mismas reglas de conteo.

Sin comparación no hay evaluación. Decir "el asistente acierta 88%" no dice
nada si nadie sabe cuánto acierta lo que no cuesta plata.
"""

from __future__ import annotations

import time
from dataclasses import dataclass, field

from asistente_voz.comprension.domain.puertos import Comprensor, ContextoDeComprension
from asistente_voz.evaluacion.domain.caso import CasoDeComprension
from asistente_voz.evaluacion.domain.metricas import Conteo


@dataclass(frozen=True, slots=True)
class Fallo:
    frase: str
    esperado: str
    obtenido: str
    proposito: str


@dataclass
class ReporteComprension:
    motor: str
    intencion: Conteo = field(default_factory=Conteo)
    contenido: Conteo = field(default_factory=Conteo)
    vencimiento: Conteo = field(default_factory=Conteo)
    latencias_ms: list[float] = field(default_factory=list)
    fallos: list[Fallo] = field(default_factory=list)
    # Se separan de los fallos de intención porque son problemas distintos:
    # errar la intención hace lo que no se pidió; errar el contenido hace lo
    # que se pidió sobre el texto equivocado. El segundo suele ser más sutil.
    fallos_contenido: list[Fallo] = field(default_factory=list)

    @property
    def latencia_mediana_ms(self) -> float:
        """Mediana y no promedio: una sola llamada lenta corre el promedio y
        deja de describir la experiencia típica."""
        if not self.latencias_ms:
            return 0.0
        ordenadas = sorted(self.latencias_ms)
        medio = len(ordenadas) // 2
        if len(ordenadas) % 2:
            return ordenadas[medio]
        return (ordenadas[medio - 1] + ordenadas[medio]) / 2

    @property
    def latencia_p95_ms(self) -> float:
        """El percentil 95 es lo que sufre el usuario desafortunado, y en un
        asistente de voz esa es la experiencia que se recuerda."""
        if not self.latencias_ms:
            return 0.0
        ordenadas = sorted(self.latencias_ms)
        indice = min(len(ordenadas) - 1, int(len(ordenadas) * 0.95))
        return ordenadas[indice]

    def como_tabla(self) -> str:
        lineas = [
            f"Motor                : {self.motor}",
            f"Acierto de intención : {self.intencion.porcentaje}  ({self.intencion.aciertos}/{self.intencion.total})",
            f"Acierto de contenido : {self.contenido.porcentaje}  ({self.contenido.aciertos}/{self.contenido.total})",
            f"Acierto de fecha     : {self.vencimiento.porcentaje}  ({self.vencimiento.aciertos}/{self.vencimiento.total})",
            f"Latencia mediana     : {self.latencia_mediana_ms:.1f} ms",
            f"Latencia p95         : {self.latencia_p95_ms:.1f} ms",
        ]
        return "\n".join(lineas)


class EvaluarComprension:
    def __init__(self, comprensor: Comprensor) -> None:
        self._comprensor = comprensor

    async def evaluar(self, casos: tuple[CasoDeComprension, ...]) -> ReporteComprension:
        reporte = ReporteComprension(motor=self._comprensor.nombre)

        for caso in casos:
            arranque = time.perf_counter()
            comando = await self._comprensor.comprender(caso.frase, ContextoDeComprension())
            reporte.latencias_ms.append((time.perf_counter() - arranque) * 1000)

            acerto_intencion = caso.acerto_intencion(comando)
            reporte.intencion = reporte.intencion.mas(acerto_intencion)

            if not acerto_intencion:
                reporte.fallos.append(
                    Fallo(
                        frase=caso.frase,
                        esperado=caso.intencion.name,
                        obtenido=comando.intencion.name,
                        proposito=caso.proposito,
                    )
                )

            # El contenido y la fecha solo se cuentan si la intención acertó.
            # Medir la extracción de entidades sobre una intención equivocada
            # mezcla dos errores distintos en un mismo número.
            if not acerto_intencion:
                continue

            acerto_contenido = caso.acerto_contenido(comando)
            reporte.contenido = reporte.contenido.mas(acerto_contenido)
            reporte.vencimiento = reporte.vencimiento.mas(caso.acerto_vencimiento(comando))

            if not acerto_contenido:
                obtenido = comando.entidades.referencia or comando.entidades.titulo
                reporte.fallos_contenido.append(
                    Fallo(
                        frase=caso.frase,
                        esperado=caso.contenido_esperado or "(nada)",
                        obtenido=obtenido or "(nada)",
                        proposito=caso.proposito,
                    )
                )

        return reporte
