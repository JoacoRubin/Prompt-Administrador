"""Empareja una referencia difusa contra las tareas que existen.

"Marcá como completada la de la reunión" obliga a resolver "la de la reunión"
contra el estado real. Eso es lo que separa un dictado de un asistente: el
dictado guarda lo que oye, el asistente entiende a qué se refiere.

Está resuelto SIN modelo de lenguaje a propósito. Emparejar una referencia
corta contra una lista corta de textos es solapamiento de tokens, un problema
resuelto hace décadas. Meterle un LLM sería pagar latencia, plata y
no-determinismo para hacer peor algo que ya se hace bien y se testea en
microsegundos. El LLM se reserva para lo que sí requiere lenguaje: la intención.

La regla que gobierna todo el módulo: ante la duda, NO adivinar. Un empate
devuelve ambigüedad para que el asistente repregunte. Elegir al azar entre dos
tareas parecidas es exactamente cómo se borra la equivocada.
"""

from __future__ import annotations

import unicodedata
from dataclasses import dataclass

from asistente_voz.tareas.domain.tarea import Tarea

# Palabras que no aportan identidad. Si contaran, "la de la reunión"
# emparejaría con cualquier tarea que tenga un "la" adentro, o sea, con todas.
_VACIAS = frozenset(
    """
    a al algo ante antes con contra de del desde donde e el ella ellas ellos en entre era eran
    es esa esas ese eso esos esta estan estas este esto estos fue fueron ha hasta hay la las le
    les lo los mas me mi mis mucho muy ni no nos o para pero poco por porque que quien se ser si
    sin sobre solo son su sus tambien tanto te tu tus un una uno unos y ya
    """.split()
)

# Cuánta ventaja necesita el primero sobre el segundo para no ser un empate.
# Por debajo de esto hay ambigüedad y el asistente pregunta en vez de adivinar.
_VENTAJA_MINIMA = 0.15

# Puntaje mínimo para considerar que una tarea es candidata.
_PUNTAJE_MINIMO = 0.34

# Cuántos caracteres del inicio de una palabra se comparan para tolerar
# plurales y género ("reunión" / "reuniones", "informe" / "informes").
_LARGO_DE_RAIZ = 5


def _sin_tildes(texto: str) -> str:
    descompuesto = unicodedata.normalize("NFD", texto)
    return "".join(c for c in descompuesto if unicodedata.category(c) != "Mn")


def _tokenizar(texto: str) -> set[str]:
    """Palabras con contenido, sin tildes, minúsculas y reducidas a su raíz."""
    limpio = _sin_tildes(texto.lower())
    palabras = "".join(c if c.isalnum() else " " for c in limpio).split()
    return {p[:_LARGO_DE_RAIZ] for p in palabras if p not in _VACIAS and len(p) > 1}


@dataclass(frozen=True, slots=True)
class Resolucion:
    """El resultado de buscar a qué tarea se refería el usuario.

    Tres desenlaces posibles, todos explícitos. No existe un cuarto caso donde
    se devuelva "la más o menos parecida" sin decir que era dudosa.
    """

    elegida: Tarea | None = None
    empatadas: tuple[Tarea, ...] = ()

    @property
    def esta_resuelta(self) -> bool:
        return self.elegida is not None

    @property
    def es_ambigua(self) -> bool:
        return self.elegida is None and len(self.empatadas) > 1

    @property
    def sin_coincidencias(self) -> bool:
        return self.elegida is None and not self.empatadas


class Emparejador:
    """Servicio de dominio: puro, sin I/O, determinista."""

    def puntuar(self, referencia: str, tarea: Tarea) -> float:
        """Qué proporción de las palabras con contenido de la referencia
        aparecen en la tarea.

        Se normaliza sobre la REFERENCIA y no sobre la tarea: al usuario le
        importa que se haya entendido lo que dijo, no que la tarea tenga
        palabras de más. "La de la reunión" identifica perfectamente a
        "Preparar la reunión del lunes con el equipo de producto".
        """
        buscadas = _tokenizar(referencia)
        if not buscadas:
            return 0.0
        presentes = _tokenizar(tarea.texto)
        return len(buscadas & presentes) / len(buscadas)

    def resolver(
        self,
        referencia: str,
        tareas: list[Tarea],
        *,
        solo_pendientes: bool = False,
        solo_hechas: bool = False,
    ) -> Resolucion:
        """Elige la tarea referida, o reporta ambigüedad, o reporta que no hay.

        El filtro por estado se aplica ANTES de puntuar, no después: ofrecer
        completar algo que ya está completo es un bug de producto, no un
        detalle de ordenamiento.
        """
        universo = [
            t
            for t in tareas
            if not (solo_pendientes and t.hecha) and not (solo_hechas and not t.hecha)
        ]

        puntuadas = [(self.puntuar(referencia, t), t) for t in universo]
        candidatas = sorted(
            (par for par in puntuadas if par[0] >= _PUNTAJE_MINIMO),
            key=lambda par: par[0],
            reverse=True,
        )

        if not candidatas:
            return Resolucion()

        mejor_puntaje, mejor_tarea = candidatas[0]

        empatadas = tuple(t for puntaje, t in candidatas if mejor_puntaje - puntaje < _VENTAJA_MINIMA)
        if len(empatadas) > 1:
            return Resolucion(empatadas=empatadas)

        return Resolucion(elegida=mejor_tarea)
