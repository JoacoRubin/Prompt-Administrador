"""Transcriptor con Whisper corriendo en esta máquina.

Por qué local y no la API de OpenAI:

1. Es GRATIS y no tiene límite de rate. Un banco de pruebas que cuesta plata
   por corrida es un banco de pruebas que se corre una vez y nunca más.
2. El audio no sale de la máquina. En una fintech eso no es un lujo.
3. Es DEFENDIBLE. La crítica original al proyecto era "la IA la pone Google, no
   vos". Un modelo que corre acá, cuyo tamaño y parámetros elegís vos, y cuyo
   WER medís vos, no admite esa objeción.

Usa faster-whisper (CTranslate2), no el paquete original de OpenAI: mismo
modelo, sin arrastrar PyTorch, y anda en CPU a velocidad razonable.
"""

from __future__ import annotations

import asyncio
import io
import time

from asistente_voz.transcripcion.domain.transcripcion import Audio, Transcripcion

# ── SESGO DIALECTAL MEDIDO ──────────────────────────────────────────────────
# Whisper convierte SISTEMÁTICAMENTE el imperativo voseante rioplatense a
# infinitivo. Medido, no supuesto:
#
#     «Anotá comprar leche»          →  «Anotar comprar leche»
#     «Agregá llamar al dentista»    →  «Agregar llamar al dentista»
#     «Sumá revisar el presupuesto»  →  «Sumar revisar el presupuesto»
#
# La causa es de datos: el corpus de español de Whisper está dominado por
# variantes peninsular y neutra, donde el imperativo de vos no existe. Las
# formas «anotá», «agregá», «completá» le quedan fuera de distribución.
#
# El `initial_prompt` de Whisper condiciona el decoder: se le dan las formas
# esperadas como contexto previo y sesga el vocabulario hacia ellas. Son
# ejemplos concretos y no una descripción («hablá en rioplatense» no le dice
# nada al decoder; «Anotá comprar leche» sí).
#
# El delta medido de este prompt está en el README.
# Las confirmaciones sueltas van INCLUIDAS, y no es un detalle: una palabra
# sola no le da contexto al decoder para apoyarse, así que es donde más se
# equivoca. Medido con whisper-tiny:
#
#     «Dale»  →  «Dali»   ← el pintor. La confirmación se pierde.
#
# Y es justo el turno más caro del sistema: el "dale" es lo que aprueba un
# borrado. Un error ahí no molesta, rompe.
PROMPT_RIOPLATENSE = (
    "Anotá comprar leche. Agregá llamar al dentista. Completá la de la reunión. "
    "Borrá la del informe. Reabrí la del alquiler. Mostrame mis tareas. "
    "Sumá revisar el presupuesto. Recordame pagar el alquiler mañana. "
    "Dale. Sí. No. Confirmo. Cancelá."
)


class WhisperLocal:
    """Adaptador sobre faster-whisper.

    El modelo se carga PEREZOSAMENTE, en la primera transcripción. Cargarlo en
    el constructor haría que importar este módulo —cosa que hace la suite de
    tests— baje cientos de megabytes.
    """

    def __init__(
        self,
        tamano: str = "small",
        dispositivo: str = "cpu",
        tipo_computo: str = "int8",
        idioma: str = "es",
        prompt_inicial: str | None = None,
    ) -> None:
        self._tamano = tamano
        self._dispositivo = dispositivo
        self._tipo_computo = tipo_computo
        self._idioma = idioma
        self._prompt_inicial = (
            PROMPT_RIOPLATENSE if prompt_inicial is None else prompt_inicial
        )
        self._modelo = None

    @property
    def nombre(self) -> str:
        return f"whisper-local:{self._tamano}"

    def _cargar(self):
        if self._modelo is None:
            from faster_whisper import WhisperModel

            self._modelo = WhisperModel(
                self._tamano, device=self._dispositivo, compute_type=self._tipo_computo
            )
        return self._modelo

    async def transcribir(self, audio: Audio) -> Transcripcion:
        # faster-whisper es síncrono y usa CPU intensivamente. Sin este
        # `to_thread` bloquearía el event loop de FastAPI y el servidor dejaría
        # de responder a cualquier otro pedido mientras transcribe.
        return await asyncio.to_thread(self._transcribir_sincronico, audio)

    def _transcribir_sincronico(self, audio: Audio) -> Transcripcion:
        modelo = self._cargar()
        arranque = time.perf_counter()

        segmentos, info = modelo.transcribe(
            io.BytesIO(audio.contenido),
            language=self._idioma,
            # Recorta el silencio antes de transcribir. Sin esto, Whisper
            # alucina texto sobre el silencio: es su falla más conocida.
            vad_filter=True,
            # Corrige el sesgo dialectal documentado arriba. Ver PROMPT_RIOPLATENSE.
            initial_prompt=self._prompt_inicial or None,
        )

        piezas = list(segmentos)
        latencia_ms = (time.perf_counter() - arranque) * 1000

        texto = " ".join(p.text.strip() for p in piezas).strip()

        # faster-whisper reporta log-probabilidad promedio por segmento.
        # Se convierte a 0..1 para cumplir el contrato del dominio, que no
        # tiene por qué saber que existe algo llamado log-probabilidad.
        confianza = 0.0
        if piezas:
            import math

            promedio = sum(p.avg_logprob for p in piezas) / len(piezas)
            confianza = max(0.0, min(1.0, math.exp(promedio)))

        return Transcripcion(
            texto=texto,
            confianza=confianza,
            idioma=info.language,
            duracion_audio_s=info.duration,
            latencia_ms=latencia_ms,
            motor=self.nombre,
        )
