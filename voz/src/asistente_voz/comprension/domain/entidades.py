"""Los datos que el usuario mencionó, ya normalizados.

Dos decisiones de diseño que conviene defender:

1. El vencimiento NO se guarda como fecha, se guarda como EXPRESIÓN. "Mañana"
   dicho un jueves y "mañana" dicho un domingo son la misma expresión y fechas
   distintas. Resolver la fecha en el momento de extraerla ata el resultado al
   instante en que corrió el modelo, que no siempre es el instante en que se
   ejecuta el comando.

2. La resolución recibe el día de hoy como PARÁMETRO. El dominio no llama a
   `date.today()` — no hace I/O, y el reloj es I/O. Un test que depende de qué
   día es hoy es un test que falla solo, algún día, sin que nadie toque nada.
"""

from __future__ import annotations

import unicodedata
from dataclasses import dataclass, field
from datetime import date, timedelta
from enum import Enum


def _sin_tildes(texto: str) -> str:
    """El reconocimiento de voz no siempre acentúa. Comparar sin tildes evita
    que "mañana" y "manana" sean cosas distintas para el sistema."""
    descompuesto = unicodedata.normalize("NFD", texto)
    return "".join(c for c in descompuesto if unicodedata.category(c) != "Mn")


def _normalizar(texto: str | None) -> str | None:
    """Recorta y descarta lo que queda vacío. Una cadena de espacios no es un
    título, es basura con forma de título."""
    if texto is None:
        return None
    limpio = texto.strip()
    return limpio or None


class Prioridad(Enum):
    BAJA = "baja"
    NORMAL = "normal"
    ALTA = "alta"

    @classmethod
    def desde_texto(cls, texto: str | None) -> Prioridad | None:
        """Devuelve `None` ante lo desconocido en vez de asumir NORMAL.

        Distinguir "no dijo prioridad" de "dijo prioridad normal" importa:
        lo primero deja que la política decida el default, lo segundo es una
        instrucción explícita del usuario que hay que respetar.
        """
        if texto is None:
            return None
        try:
            return cls(_sin_tildes(texto.strip().lower()))
        except ValueError:
            return None


# Cuántos días suma cada expresión relativa que el sistema entiende.
# Todo lo que no esté acá no se traduce a fecha: preferimos una tarea sin
# vencimiento a una tarea con el vencimiento equivocado.
_DESPLAZAMIENTOS = {
    "hoy": 0,
    "esta noche": 0,
    "manana": 1,
    "manana a la manana": 1,
    "pasado manana": 2,
    "proxima semana": 7,
    "la proxima semana": 7,
    "semana que viene": 7,
    "la semana que viene": 7,
}


@dataclass(frozen=True, slots=True)
class ExpresionTemporal:
    """Cuándo vence, dicho como lo dijo el usuario."""

    texto: str | None = None
    fecha_explicita: date | None = None

    @classmethod
    def ninguna(cls) -> ExpresionTemporal:
        return cls()

    @classmethod
    def relativa(cls, texto: str | None) -> ExpresionTemporal:
        return cls(texto=_normalizar(texto))

    @classmethod
    def explicita(cls, fecha: date) -> ExpresionTemporal:
        return cls(fecha_explicita=fecha)

    def resolver(self, hoy: date) -> date | None:
        """Traduce la expresión a una fecha concreta contra el día recibido."""
        if self.fecha_explicita is not None:
            return self.fecha_explicita
        if self.texto is None:
            return None
        clave = _sin_tildes(self.texto.strip().lower())
        desplazamiento = _DESPLAZAMIENTOS.get(clave)
        if desplazamiento is None:
            return None
        return hoy + timedelta(days=desplazamiento)


@dataclass(frozen=True, slots=True)
class Entidades:
    """Los datos extraídos del comando.

    `titulo` es texto NUEVO que el usuario quiere guardar.
    `referencia` es un puntero DIFUSO a algo que ya existe ("la de la reunión").
    Son campos distintos porque se resuelven distinto: el título se usa tal
    cual, la referencia hay que buscarla contra las tareas que hay.
    """

    titulo: str | None = None
    referencia: str | None = None
    prioridad: Prioridad | None = None
    vencimiento: ExpresionTemporal = field(default_factory=ExpresionTemporal.ninguna)

    def __post_init__(self) -> None:
        # `frozen=True` obliga a esta gimnasia para normalizar en construcción.
        object.__setattr__(self, "titulo", _normalizar(self.titulo))
        object.__setattr__(self, "referencia", _normalizar(self.referencia))

    @property
    def apunta_a_una_tarea(self) -> bool:
        """¿Hay con qué identificar una tarea existente?

        Vale tanto la referencia difusa como el título dicho completo:
        "completá la de la leche" y "completá comprar leche" apuntan igual.
        """
        return self.referencia is not None or self.titulo is not None
