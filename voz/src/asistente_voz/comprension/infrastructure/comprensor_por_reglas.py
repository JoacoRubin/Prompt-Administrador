"""Comprensor determinista basado en verbos y patrones.

Cumple tres funciones, y por eso justifica existir aunque haya un LLM:

1. BASELINE DE EVALUACIÓN. Sin un piso contra el cual comparar, decir "el LLM
   acierta 88%" no significa nada. Si las reglas aciertan 84% a costo cero y
   latencia cero, ese 88% hay que justificarlo. Medir contra un baseline es la
   diferencia entre evaluar y publicitar.

2. FALLBACK. Si Gemini se cae o se agota la cuota, el asistente sigue
   funcionando con menos precisión en vez de quedar mudo.

3. FAKE DE TESTS. Es una implementación real del puerto, no un mock: la suite
   ejercita la cadena completa sin red y sin API key.

Sus límites son reales y conocidos: no maneja frases raras, no desambigua por
contexto conversacional y se rompe con cualquier fraseo que no haya previsto.
Justamente por eso existe el LLM.
"""

from __future__ import annotations

import re
import unicodedata

from asistente_voz.comprension.domain.comando import ComandoVoz
from asistente_voz.comprension.domain.confianza import Confianza
from asistente_voz.comprension.domain.entidades import Entidades, ExpresionTemporal, Prioridad
from asistente_voz.comprension.domain.intencion import Intencion
from asistente_voz.comprension.domain.puertos import ContextoDeComprension


def _sin_tildes(texto: str) -> str:
    descompuesto = unicodedata.normalize("NFD", texto)
    return "".join(c for c in descompuesto if unicodedata.category(c) != "Mn")


# Se prueban EN ORDEN y gana el primero que coincide. El orden importa:
# "borrá la que completé ayer" tiene dos verbos y manda el primero de la frase.
_DISPARADORES: list[tuple[Intencion, tuple[str, ...]]] = [
    (
        Intencion.LISTAR_TAREAS,
        ("que tengo", "que tareas", "listame", "lista mis", "mostrame", "leeme", "cuales son",
         "decime mis", "enumera", "listar"),
    ),
    (
        Intencion.ELIMINAR_TAREA,
        ("borra", "borrar", "elimina", "eliminar", "saca", "sacar", "quita", "quitar",
         "descarta", "olvidate de"),
    ),
    (
        Intencion.REABRIR_TAREA,
        ("reabri", "reabrir", "volve a abrir", "desmarca", "destilda", "no la hice",
         "marca como pendiente"),
    ),
    (
        Intencion.COMPLETAR_TAREA,
        ("completa", "completar", "marca como hecha", "marca como completada", "termine",
         "ya hice", "dala por hecha", "tilda", "cerra"),
    ),
    (
        Intencion.CREAR_TAREA,
        ("anota", "anotar", "agrega", "agregar", "crea", "crear", "suma", "sumar",
         "nueva tarea", "recordame", "apunta", "apuntar", "tengo que", "necesito"),
    ),
]

# Muletillas que preceden al contenido y que hay que sacar del título.
_RELLENO = re.compile(
    r"^(?:que\s+|de\s+|a\s+|para\s+|la\s+tarea\s+|una\s+tarea\s+|lo\s+siguiente\s*[:,]?\s*)+",
    re.IGNORECASE,
)

_EXPRESIONES_TEMPORALES = (
    "pasado manana", "manana", "hoy", "esta noche", "la semana que viene",
    "semana que viene", "la proxima semana", "proxima semana",
)

_PRIORIDADES = {"alta": Prioridad.ALTA, "urgente": Prioridad.ALTA,
                "baja": Prioridad.BAJA, "normal": Prioridad.NORMAL}


class ComprensorPorReglas:
    """No usa red, no cuesta plata, y su latencia es del orden del microsegundo."""

    @property
    def nombre(self) -> str:
        return "reglas"

    async def comprender(self, texto: str, contexto: ContextoDeComprension) -> ComandoVoz:
        return self.comprender_sincronico(texto, contexto)

    def comprender_sincronico(
        self, texto: str, contexto: ContextoDeComprension | None = None
    ) -> ComandoVoz:
        contexto = contexto or ContextoDeComprension()
        normalizado = _sin_tildes(texto.strip().lower())

        intencion, resto = self._detectar_intencion(normalizado, texto)
        if intencion is Intencion.DESCONOCIDA:
            return self._comando(Intencion.DESCONOCIDA, Entidades(), 0.0, texto)

        vencimiento, resto = self._extraer_vencimiento(resto)
        prioridad, resto = self._extraer_prioridad(resto)
        contenido = _RELLENO.sub("", resto).strip(" ,.;:")

        entidades = self._armar_entidades(intencion, contenido, vencimiento, prioridad)

        # La confianza de las reglas es honesta y baja: acertaron el verbo, pero
        # no entienden la frase. Reportar 0.95 acá sería mentirle a la política.
        confianza = 0.80 if contenido or intencion is Intencion.LISTAR_TAREAS else 0.45
        return self._comando(intencion, entidades, confianza, texto)

    def _detectar_intencion(self, normalizado: str, original: str) -> tuple[Intencion, str]:
        """Devuelve la intención y lo que queda de la frase después del verbo."""
        mejor: tuple[int, Intencion, int] | None = None

        for intencion, disparadores in _DISPARADORES:
            for disparador in disparadores:
                posicion = normalizado.find(disparador)
                if posicion == -1:
                    continue
                candidato = (posicion, intencion, posicion + len(disparador))
                # Gana el verbo que aparece ANTES en la frase.
                if mejor is None or posicion < mejor[0]:
                    mejor = candidato

        if mejor is None:
            return Intencion.DESCONOCIDA, ""

        _, intencion, fin = mejor
        return intencion, original[fin:].strip()

    def _extraer_vencimiento(self, resto: str) -> tuple[ExpresionTemporal, str]:
        normalizado = _sin_tildes(resto.lower())
        for expresion in _EXPRESIONES_TEMPORALES:
            posicion = normalizado.find(expresion)
            if posicion == -1:
                continue
            limpio = (resto[:posicion] + resto[posicion + len(expresion):]).strip()
            limpio = re.sub(r"\s*\b(para|el|la|de)\s*$", "", limpio).strip(" ,.;:")
            return ExpresionTemporal.relativa(expresion), limpio
        return ExpresionTemporal.ninguna(), resto

    def _extraer_prioridad(self, resto: str) -> tuple[Prioridad | None, str]:
        normalizado = _sin_tildes(resto.lower())
        for palabra, prioridad in _PRIORIDADES.items():
            patron = re.compile(rf"\b(?:prioridad\s+)?{palabra}\b")
            if patron.search(normalizado):
                limpio = patron.sub("", normalizado).strip(" ,.;:")
                # Se devuelve el texto normalizado: perder las tildes del título
                # es aceptable frente a dejar la palabra de prioridad adentro.
                return prioridad, limpio
        return None, resto

    def _armar_entidades(
        self,
        intencion: Intencion,
        contenido: str,
        vencimiento: ExpresionTemporal,
        prioridad: Prioridad | None,
    ) -> Entidades:
        # Listar no tiene ni título ni referencia: no hay nada que nombrar. El
        # sobrante de "mostrame mis tareas" es relleno, y guardarlo como título
        # ensucia las métricas de extracción con ruido que nadie usa.
        if not intencion.exige_objetivo and not intencion.exige_titulo:
            return Entidades(vencimiento=vencimiento, prioridad=prioridad)

        # La misma cadena significa cosas distintas según la intención: para
        # crear es un título nuevo, para el resto es un puntero a algo que existe.
        if intencion.exige_objetivo:
            return Entidades(referencia=contenido or None, vencimiento=vencimiento,
                             prioridad=prioridad)
        return Entidades(titulo=contenido or None, vencimiento=vencimiento, prioridad=prioridad)

    def _comando(
        self, intencion: Intencion, entidades: Entidades, confianza: float, texto: str
    ) -> ComandoVoz:
        return ComandoVoz(
            intencion=intencion,
            entidades=entidades,
            confianza=Confianza(confianza),
            transcripcion=texto,
        )
