"""Vocabulario de intenciones del asistente.

Es un enum cerrado y no una cadena libre por una razón concreta: el modelo de
lenguaje alucina. Si `Intencion` fuese `str`, un "crear_tarea_urgente" inventado
por el modelo viajaría intacto hasta el ejecutor y fallaría lejos del lugar
donde se originó. Cerrando el vocabulario, la alucinación muere en el borde y
se convierte en `DESCONOCIDA`, que es un estado que el sistema sabe manejar.

Las propiedades de cada intención (qué exige, si escribe, si es reversible) son
reglas de negocio y viven acá, no en el controlador HTTP: "borrar sin decir qué
borrar" está incompleto en voz, en WhatsApp y en un formulario por igual.
"""

from __future__ import annotations

from enum import Enum


class Intencion(Enum):
    """Lo que el usuario quiere hacer."""

    CREAR_TAREA = "crear_tarea"
    COMPLETAR_TAREA = "completar_tarea"
    REABRIR_TAREA = "reabrir_tarea"
    ELIMINAR_TAREA = "eliminar_tarea"
    LISTAR_TAREAS = "listar_tareas"
    DESCONOCIDA = "desconocida"

    @classmethod
    def desde_texto(cls, texto: str | None) -> Intencion:
        """Traduce la etiqueta cruda del modelo al vocabulario cerrado.

        Nunca levanta excepción: lo que no está en el contrato es `DESCONOCIDA`.
        Fallar acá con un error dejaría al asistente mudo ante una alucinación,
        cuando lo correcto es pedirle al usuario que reformule.
        """
        if texto is None:
            return cls.DESCONOCIDA
        etiqueta = texto.strip().lower()
        try:
            return cls(etiqueta)
        except ValueError:
            return cls.DESCONOCIDA

    @property
    def exige_titulo(self) -> bool:
        """¿Necesita un texto nuevo para poder ejecutarse?"""
        return self is Intencion.CREAR_TAREA

    @property
    def exige_objetivo(self) -> bool:
        """¿Necesita apuntar a una tarea que ya existe?"""
        return self in _OPERAN_SOBRE_TAREA_EXISTENTE

    @property
    def escribe(self) -> bool:
        """¿Modifica datos? Separar lectura de escritura permite confirmar
        solamente lo que tiene consecuencias."""
        return self in _MODIFICAN_DATOS

    @property
    def es_irreversible(self) -> bool:
        """Completar se revierte reabriendo. Eliminar no se revierte con nada,
        y por eso es la única que siempre pide confirmación."""
        return self is Intencion.ELIMINAR_TAREA


_OPERAN_SOBRE_TAREA_EXISTENTE = frozenset(
    {Intencion.COMPLETAR_TAREA, Intencion.REABRIR_TAREA, Intencion.ELIMINAR_TAREA}
)

_MODIFICAN_DATOS = frozenset(
    {
        Intencion.CREAR_TAREA,
        Intencion.COMPLETAR_TAREA,
        Intencion.REABRIR_TAREA,
        Intencion.ELIMINAR_TAREA,
    }
)
