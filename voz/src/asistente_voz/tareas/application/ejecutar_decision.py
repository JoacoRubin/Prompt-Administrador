"""Aplica sobre el repositorio una decisión que ya fue aprobada.

Este caso de uso NO decide nada. Cuando lo llaman, la política ya resolvió que
esto se ejecuta, y el objetivo ya está identificado. Su única responsabilidad
es traducir la decisión a llamadas del repositorio y devolver qué pasó.

Que no decida es el punto: si acá hubiera un `if confianza > X`, la lógica de
decisión estaría en dos lugares y el día que cambie una habría que acordarse
de la otra.
"""

from __future__ import annotations

from dataclasses import dataclass

from asistente_voz.comprension.domain.intencion import Intencion
from asistente_voz.dialogo.domain.decision import Accion, Decision
from asistente_voz.tareas.domain.puertos import RepositorioTareas
from asistente_voz.tareas.domain.tarea import Tarea


@dataclass(frozen=True, slots=True)
class ResultadoEjecucion:
    mensaje: str
    tareas_afectadas: tuple[Tarea, ...] = ()
    hubo_error: bool = False


class EjecutarDecision:
    def __init__(self, repositorio: RepositorioTareas) -> None:
        self._repositorio = repositorio

    async def ejecutar(self, decision: Decision) -> ResultadoEjecucion:
        if decision.accion is not Accion.EJECUTAR:
            raise ValueError(
                f"Solo se ejecutan decisiones EJECUTAR, llegó {decision.accion.name}. "
                "Confirmar y aclarar los resuelve el bucle de diálogo."
            )

        intencion = decision.comando.intencion

        try:
            if intencion is Intencion.CREAR_TAREA:
                titulo = decision.comando.entidades.titulo or ""
                creada = await self._repositorio.crear(titulo)
                return ResultadoEjecucion(f'Anoté "{creada.texto}".', (creada,))

            if intencion is Intencion.COMPLETAR_TAREA:
                actualizada = await self._repositorio.marcar(decision.objetivo.id, True)
                return ResultadoEjecucion(f'Listo, completé "{actualizada.texto}".', (actualizada,))

            if intencion is Intencion.REABRIR_TAREA:
                actualizada = await self._repositorio.marcar(decision.objetivo.id, False)
                return ResultadoEjecucion(f'Reabrí "{actualizada.texto}".', (actualizada,))

            if intencion is Intencion.ELIMINAR_TAREA:
                objetivo = decision.objetivo
                await self._repositorio.eliminar(objetivo.id)
                return ResultadoEjecucion(f'Eliminé "{objetivo.texto}".', (objetivo,))

            if intencion is Intencion.LISTAR_TAREAS:
                return await self._listar()

        except Exception as error:
            # El backend caído no puede dejar al asistente mudo. Se contesta
            # algo pronunciable y se marca el error para las métricas.
            return ResultadoEjecucion(
                f"No pude hacerlo: {error}", hubo_error=True
            )

        raise ValueError(f"Intención sin ejecutor: {intencion.name}")

    async def _listar(self) -> ResultadoEjecucion:
        tareas = await self._repositorio.listar()
        pendientes = [t for t in tareas if not t.hecha]

        if not pendientes:
            return ResultadoEjecucion("No tenés tareas pendientes.", tuple(tareas))

        # Se leen en voz alta: enumerar quince tareas por audio es inusable.
        # El corte a cinco es una decisión de producto, no una limitación técnica.
        a_leer = pendientes[:5]
        listado = "; ".join(t.texto for t in a_leer)
        resto = len(pendientes) - len(a_leer)
        sufijo = f" Y {resto} más." if resto > 0 else ""
        plural = "s" if len(pendientes) != 1 else ""

        return ResultadoEjecucion(
            f"Tenés {len(pendientes)} tarea{plural} pendiente{plural}: {listado}.{sufijo}",
            tuple(pendientes),
        )
