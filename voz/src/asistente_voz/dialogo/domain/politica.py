"""Las reglas que deciden si un comando se ejecuta, se confirma o se aclara.

EL LLM PROPONE, EL DOMINIO DECIDE.

Ese es el principio que ordena todo el sistema. El modelo de lenguaje entra por
un único lugar —la comprensión— y sale convertido en un `ComandoVoz` tipado.
Desde ahí en adelante no hay más inferencia: hay reglas, en este archivo, que
se leen de arriba abajo y se testean sin red.

Por qué importa: un asistente que le delega la decisión de ejecutar al modelo
no se puede auditar. Cuando borra la tarea equivocada, la explicación es "el
modelo se confundió" y la corrección es tocar un prompt y rezar. Acá la
explicación es una línea de código y la corrección es un test.

EL ORDEN DE LAS REGLAS ES PARTE DEL CONTRATO. Está fijado con tests propios
(`TestOrdenDeLasReglas`) porque reordenar los `if` cambia el comportamiento del
asistente sin romper nada más.
"""

from __future__ import annotations

from asistente_voz.comprension.domain.comando import ComandoVoz
from asistente_voz.comprension.domain.intencion import Intencion
from asistente_voz.tareas.domain.tarea import Tarea

from .decision import Accion, Decision
from .emparejador import Emparejador

_PREGUNTA_POR_FALTANTE = {
    "titulo": "¿Qué tarea querés que anote?",
    "objetivo": "¿Cuál de tus tareas?",
    "intencion": "¿Qué querés que haga?",
}

_VERBO = {
    Intencion.CREAR_TAREA: "anotar",
    Intencion.COMPLETAR_TAREA: "completar",
    Intencion.REABRIR_TAREA: "reabrir",
    Intencion.ELIMINAR_TAREA: "eliminar",
    Intencion.LISTAR_TAREAS: "listar tus tareas",
}


class Politica:
    """Servicio de dominio. Puro, determinista, sin I/O."""

    def __init__(self, emparejador: Emparejador | None = None) -> None:
        self._emparejador = emparejador or Emparejador()

    def decidir(self, comando: ComandoVoz, tareas: list[Tarea]) -> Decision:
        # 1. Sin intención no hay nada que decidir. Va primero porque ninguna
        #    regla posterior tiene sentido si no sabemos qué se quiso hacer.
        if comando.intencion is Intencion.DESCONOCIDA:
            return Decision(
                accion=Accion.RECHAZAR,
                mensaje=f'No entendí qué querés hacer con "{comando.transcripcion}". ¿Me lo repetís?',
                comando=comando,
            )

        # 2. Falta un dato. Va antes que la confianza porque pedir el dato que
        #    falta es más útil que pedir que confirmen algo inejecutable.
        if faltantes := comando.faltantes():
            return Decision(
                accion=Accion.ACLARAR,
                mensaje=_PREGUNTA_POR_FALTANTE[faltantes[0]],
                comando=comando,
            )

        # 3. Resolver a qué tarea se refería, si la intención opera sobre una.
        #    Va antes que confianza e irreversibilidad: no se puede confirmar un
        #    borrado sin saber QUÉ se borra.
        objetivo: Tarea | None = None
        if comando.intencion.exige_objetivo:
            referencia = comando.entidades.referencia or comando.entidades.titulo or ""
            resolucion = self._emparejador.resolver(
                referencia,
                tareas,
                solo_pendientes=comando.intencion is Intencion.COMPLETAR_TAREA,
                solo_hechas=comando.intencion is Intencion.REABRIR_TAREA,
            )

            if resolucion.es_ambigua:
                listado = "; ".join(t.texto for t in resolucion.empatadas)
                return Decision(
                    accion=Accion.ACLARAR,
                    mensaje=f"Tengo más de una que coincide: {listado}. ¿Cuál?",
                    comando=comando,
                    opciones=resolucion.empatadas,
                )

            if resolucion.sin_coincidencias:
                return Decision(
                    accion=Accion.ACLARAR,
                    mensaje=f'No encontré ninguna tarea que coincida con "{referencia}". ¿Cuál es?',
                    comando=comando,
                )

            objetivo = resolucion.elegida

        # 4. Lo irreversible se confirma siempre, por más seguro que esté el
        #    modelo. Completar se revierte reabriendo; borrar no se revierte.
        if comando.intencion.es_irreversible:
            return Decision(
                accion=Accion.CONFIRMAR,
                mensaje=f'¿Elimino "{objetivo.texto}"?' if objetivo else "¿Confirmás?",
                comando=comando,
                objetivo=objetivo,
            )

        # 5. Poca confianza y consecuencias: confirmar. Si solo lee, adelante:
        #    molestar al usuario para una lectura es fricción sin contrapartida.
        if not comando.confianza.es_suficiente and comando.intencion.escribe:
            return Decision(
                accion=Accion.CONFIRMAR,
                mensaje=self._parafrasear(comando, objetivo),
                comando=comando,
                objetivo=objetivo,
            )

        return Decision(
            accion=Accion.EJECUTAR,
            mensaje=self._confirmacion_hablada(comando, objetivo),
            comando=comando,
            objetivo=objetivo,
        )

    def _parafrasear(self, comando: ComandoVoz, objetivo: Tarea | None) -> str:
        """Devuelve lo entendido para que el usuario lo corrija.

        Repetir el contenido, no la intención: "¿Anoto 'comprar leche'?" deja
        ver el error de transcripción; "¿Querés crear una tarea?" no."""
        que = objetivo.texto if objetivo else (comando.entidades.titulo or "eso")
        return f'Entendí {_VERBO[comando.intencion]}: "{que}". ¿Es así?'

    def _confirmacion_hablada(self, comando: ComandoVoz, objetivo: Tarea | None) -> str:
        if comando.intencion is Intencion.LISTAR_TAREAS:
            return "Te leo tus tareas."
        que = objetivo.texto if objetivo else (comando.entidades.titulo or "")
        hechos = {
            Intencion.CREAR_TAREA: f'Anoté "{que}".',
            Intencion.COMPLETAR_TAREA: f'Listo, completé "{que}".',
            Intencion.REABRIR_TAREA: f'Reabrí "{que}".',
        }
        return hechos[comando.intencion]
