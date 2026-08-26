"""Transcriptor determinista para tests y para correr sin modelo descargado.

No es un mock de librería: es una implementación real del puerto, con
comportamiento propio y predecible. La diferencia importa — un mock verifica
que se llamó a alguien, esto verifica que el sistema hace lo correcto con lo
que recibe.

Es también el adaptador que permite ejercitar la cadena completa en CI, donde
no hay micrófono ni tiene sentido bajar un modelo de varios cientos de megas.
"""

from __future__ import annotations

from asistente_voz.transcripcion.domain.transcripcion import Audio, Transcripcion


class TranscriptorFalso:
    """Devuelve textos preprogramados, en orden.

    Se le puede dar una lista para simular una conversación de varios turnos.
    """

    def __init__(
        self,
        textos: list[str] | str,
        confianza: float = 0.95,
        latencia_ms: float = 120.0,
    ) -> None:
        self._textos = [textos] if isinstance(textos, str) else list(textos)
        self._confianza = confianza
        self._latencia_ms = latencia_ms
        self.llamadas: list[Audio] = []

    @property
    def nombre(self) -> str:
        return "transcriptor-falso"

    async def transcribir(self, audio: Audio) -> Transcripcion:
        self.llamadas.append(audio)
        # Al agotar la lista repite el último: evita que un test que hace un
        # turno de más explote con IndexError en vez de fallar por su aserción.
        indice = min(len(self.llamadas) - 1, len(self._textos) - 1)
        texto = self._textos[indice] if self._textos else ""
        return Transcripcion(
            texto=texto,
            confianza=self._confianza,
            duracion_audio_s=2.0,
            latencia_ms=self._latencia_ms,
            motor=self.nombre,
        )
