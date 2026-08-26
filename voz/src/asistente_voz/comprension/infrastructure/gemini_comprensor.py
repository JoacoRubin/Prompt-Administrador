"""Comprensor con Gemini a través de LangChain.

Tres decisiones que conviene poder defender:

1. SALIDA ESTRUCTURADA, no texto libre. Se le pide al modelo que llene un
   esquema tipado. Parsear JSON de una respuesta en prosa es la fuente número
   uno de fallas en producción de estos sistemas: anda el 95% de las veces y el
   5% restante rompe de noche.

2. TEMPERATURA 0. Esto no es escritura creativa, es clasificación. Que la misma
   frase produzca siempre el mismo comando es un requisito, no una preferencia:
   sin determinismo no hay evaluación reproducible.

3. EL MODELO NO EJECUTA NADA. Devuelve una propuesta. La política decide. Ver
   `dialogo/domain/politica.py`.

Se eligió Gemini porque tiene tier gratuito real, lo que permite que cualquiera
corra el banco de pruebas sin poner una tarjeta. El puerto `Comprensor` deja
cambiarlo por Claude o GPT tocando una línea del composition root.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

from asistente_voz.comprension.domain.comando import ComandoVoz
from asistente_voz.comprension.domain.confianza import Confianza
from asistente_voz.comprension.domain.entidades import Entidades, ExpresionTemporal, Prioridad
from asistente_voz.comprension.domain.intencion import Intencion
from asistente_voz.comprension.domain.puertos import ContextoDeComprension

_INSTRUCCIONES = """\
Sos el módulo de comprensión de un asistente de tareas por voz en español \
rioplatense. Recibís lo que transcribió el reconocimiento de voz y devolvés un \
comando estructurado.

REGLAS:

1. La intención SOLO puede ser una de: crear_tarea, completar_tarea, \
reabrir_tarea, eliminar_tarea, listar_tareas, desconocida.
   Si no encaja limpio en ninguna, es `desconocida`. NO fuerces una intención.

2. `titulo` es texto NUEVO que hay que guardar. `referencia` apunta a una tarea \
que YA EXISTE ("la de la reunión", "la del dentista").
   - "Anotá comprar leche"          -> titulo="comprar leche", referencia=null
   - "Completá la de la reunión"    -> titulo=null, referencia="la de la reunión"
   - "Borrá comprar leche"          -> titulo=null, referencia="comprar leche"
   Al operar sobre algo existente, va en `referencia`, aunque lo hayan dicho completo.

3. `vencimiento` se copia TAL CUAL lo dijo el usuario ("mañana", "el viernes"). \
No lo conviertas a fecha: no sabés en qué día se va a ejecutar esto.

4. `confianza` es cuán seguro estás de la INTENCIÓN, de 0 a 1. Si la \
transcripción viene cortada, tiene palabras raras o admite dos lecturas, bajala. \
Un 0.5 honesto sirve más que un 0.95 inventado: por debajo del umbral el \
asistente repregunta en vez de hacer macanas.

5. No inventes tareas que no estén en la lista de tareas actuales.

Tareas actuales del usuario:
{tareas}

Turnos previos de esta conversación:
{turnos}
"""


class _ComandoPropuesto(BaseModel):
    """Esquema que el modelo tiene que llenar.

    Es infraestructura, no dominio: existe para hablarle a Gemini. Se traduce a
    `ComandoVoz` antes de cruzar hacia adentro, y esa traducción es la aduana
    donde muere cualquier alucinación."""

    intencion: Literal[
        "crear_tarea",
        "completar_tarea",
        "reabrir_tarea",
        "eliminar_tarea",
        "listar_tareas",
        "desconocida",
    ] = Field(description="Qué quiere hacer el usuario.")
    titulo: str | None = Field(default=None, description="Texto NUEVO a guardar.")
    referencia: str | None = Field(default=None, description="Puntero a una tarea existente.")
    vencimiento: str | None = Field(default=None, description="Cuándo vence, textual.")
    prioridad: Literal["baja", "normal", "alta"] | None = Field(default=None)
    confianza: float = Field(default=0.0, ge=0.0, le=1.0)


class GeminiComprensor:
    """Adaptador sobre `langchain-google-genai`."""

    def __init__(self, modelo: str = "gemini-2.5-flash", api_key: str | None = None) -> None:
        from langchain_google_genai import ChatGoogleGenerativeAI

        parametros = {"model": modelo, "temperature": 0}
        if api_key:
            parametros["google_api_key"] = api_key

        self._modelo_id = modelo
        self._cliente = ChatGoogleGenerativeAI(**parametros).with_structured_output(
            _ComandoPropuesto
        )

    @property
    def nombre(self) -> str:
        return f"gemini:{self._modelo_id}"

    async def comprender(self, texto: str, contexto: ContextoDeComprension) -> ComandoVoz:
        instrucciones = _INSTRUCCIONES.format(
            tareas="\n".join(f"- {t}" for t in contexto.tareas_actuales) or "(ninguna)",
            turnos="\n".join(f"- {t}" for t in contexto.turnos_previos) or "(ninguno)",
        )

        try:
            propuesta = await self._cliente.ainvoke(
                [("system", instrucciones), ("human", texto)]
            )
        except Exception:
            # Un proveedor caído no puede tumbar al asistente. Degrada a
            # `DESCONOCIDA`, que la política ya sabe manejar: repregunta.
            # Es el mismo criterio que el proyecto original aplicó al navegador
            # sin soporte de voz — degradar explícito, nunca romper.
            return self._desconocido(texto)

        if propuesta is None:
            return self._desconocido(texto)

        return ComandoVoz(
            intencion=Intencion.desde_texto(propuesta.intencion),
            entidades=Entidades(
                titulo=propuesta.titulo,
                referencia=propuesta.referencia,
                prioridad=Prioridad.desde_texto(propuesta.prioridad),
                vencimiento=ExpresionTemporal.relativa(propuesta.vencimiento),
            ),
            confianza=Confianza(propuesta.confianza),
            transcripcion=texto,
        )

    def _desconocido(self, texto: str) -> ComandoVoz:
        return ComandoVoz(
            intencion=Intencion.DESCONOCIDA,
            entidades=Entidades(),
            confianza=Confianza.desconocida(),
            transcripcion=texto,
        )
