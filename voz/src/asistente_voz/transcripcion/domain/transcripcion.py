"""Lo que se entendió del audio, con qué seguridad y a qué costo.

La latencia y la duración del audio viajan DENTRO del resultado, no en un log
aparte. Un asistente de voz se juzga por el tiempo hasta la respuesta, así que
esa métrica es parte del resultado, no telemetría opcional que alguien recuerda
instrumentar después.
"""

from __future__ import annotations

from dataclasses import dataclass, field


@dataclass(frozen=True, slots=True)
class Transcripcion:
    texto: str
    # 0..1. Los motores que no la reportan mandan 0: quien no sabe decir cuánto
    # confía en su salida no se lleva el beneficio de la duda.
    confianza: float = 0.0
    idioma: str = "es"
    duracion_audio_s: float = 0.0
    latencia_ms: float = 0.0
    # Qué motor la produjo. Sin esto no se puede comparar Whisper contra Web
    # Speech contra lo que venga, que es justamente el punto de la evaluación.
    motor: str = "desconocido"

    @property
    def esta_vacia(self) -> bool:
        return not self.texto.strip()

    @property
    def factor_tiempo_real(self) -> float:
        """Cuántas veces más rápido que tiempo real transcribió.

        Mayor a 1 significa que procesa más rápido de lo que dura el audio, que
        es la condición mínima para pensar en streaming.
        """
        if self.latencia_ms <= 0 or self.duracion_audio_s <= 0:
            return 0.0
        return self.duracion_audio_s / (self.latencia_ms / 1000)


@dataclass(frozen=True, slots=True)
class Audio:
    """Audio crudo listo para transcribir."""

    contenido: bytes
    formato: str = "wav"
    metadatos: dict[str, str] = field(default_factory=dict)
