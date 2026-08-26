"""API HTTP del asistente.

Es una capa FINA a propósito: valida la entrada, arma los objetos de dominio,
delega en el caso de uso y serializa la salida. Cero lógica de negocio.

La prueba de que está bien: si mañana esto fuese un webhook de WhatsApp en vez
de HTTP, cambiaría este archivo y nada más. Ese es exactamente el camino que
tomaría integrar el asistente a otro canal.
"""

# OJO: este módulo NO puede llevar `from __future__ import annotations`.
# Con anotaciones diferidas, FastAPI recibe las firmas como cadenas y las
# resuelve contra el namespace del MÓDULO. Los handlers de acá se definen
# adentro de `crear_api`, así que `Depends(extraer_token)` —una closure— no
# existe en ese namespace: FastAPI no lo encuentra, se olvida de la dependencia
# y pasa a tratar `token` como parámetro de query. El síntoma es un 422
# pidiendo "token" en la URL, que no tiene nada que ver con la causa.

import base64
from typing import Annotated

from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from asistente_voz.dialogo.application.atender_turno import AtenderTurno, ResultadoTurno
from asistente_voz.dialogo.domain.estado import EstadoConversacion
from asistente_voz.plataforma.composicion import (
    Configuracion,
    construir_comprensor,
    construir_locutor,
    construir_politica,
    construir_repositorio,
    construir_transcriptor,
)

# Las conversaciones vivas, por hilo. En un despliegue real esto es el
# checkpointer de LangGraph sobre SQLite o Postgres (ver `dialogo/infrastructure/
# grafo.py`); acá alcanza un diccionario porque el proceso es uno solo.
_CONVERSACIONES: dict[str, EstadoConversacion] = {}


class RespuestaTurno(BaseModel):
    transcripcion: str
    mensaje: str
    accion: str | None
    intencion: str | None
    confianza: float
    se_ejecuto: bool
    espera_respuesta: bool
    opciones: list[str]
    latencias: dict[str, float]
    motor_transcripcion: str
    audio_respuesta_base64: str | None


def crear_api(config: Configuracion | None = None) -> FastAPI:
    config = config or Configuracion.desde_entorno()

    comprensor, degradacion = construir_comprensor(config)
    locutor = construir_locutor(config)
    politica = construir_politica()
    # Whisper se construye acá pero carga el modelo en la primera transcripción:
    # arrancar el servidor no tiene por qué bajar medio giga.
    transcriptor = construir_transcriptor(config)

    api = FastAPI(
        title="Asistente de voz",
        description="Transcribe, comprende, decide y contesta hablando.",
        version="0.1.0",
    )

    api.add_middleware(
        CORSMiddleware,
        allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
        allow_credentials=True,
        allow_methods=["GET", "POST"],
        allow_headers=["Authorization", "Content-Type"],
    )

    def armar_asistente(token: str) -> AtenderTurno:
        return AtenderTurno(
            transcriptor=transcriptor,
            comprensor=comprensor,
            repositorio=construir_repositorio(config, token),
            locutor=locutor,
            politica=politica,
        )

    def extraer_token(authorization: Annotated[str | None, Header()] = None) -> str:
        if not authorization or not authorization.startswith("Bearer "):
            raise HTTPException(401, "Falta el header Authorization: Bearer <token>")
        return authorization.removeprefix("Bearer ").strip()

    def serializar(resultado: ResultadoTurno, con_audio: bool) -> RespuestaTurno:
        decision = resultado.decision
        audio = None
        if con_audio and resultado.locucion and not resultado.locucion.esta_vacia:
            audio = base64.b64encode(resultado.locucion.audio).decode("ascii")

        return RespuestaTurno(
            transcripcion=resultado.transcripcion.texto,
            mensaje=resultado.mensaje,
            accion=decision.accion.name if decision else None,
            intencion=decision.comando.intencion.name if decision else None,
            confianza=decision.comando.confianza.valor if decision else 0.0,
            se_ejecuto=resultado.se_ejecuto,
            espera_respuesta=resultado.estado.esperando_confirmacion,
            opciones=[t.texto for t in decision.opciones] if decision else [],
            latencias=resultado.latencias.como_dict(),
            motor_transcripcion=resultado.transcripcion.motor,
            audio_respuesta_base64=audio,
        )

    @api.get("/salud")
    async def salud() -> dict:
        """Incluye la degradación activa: "anda peor" tiene que ser consultable."""
        return {
            "estado": "ok",
            "comprensor": comprensor.nombre,
            "locutor": locutor.nombre,
            "transcriptor": transcriptor.nombre,
            "backend": config.backend_url,
            "langsmith": config.langsmith_activo,
            "degradacion": degradacion,
            "conversaciones_vivas": len(_CONVERSACIONES),
        }

    @api.post("/turno/texto", response_model=RespuestaTurno)
    async def turno_texto(
        cuerpo: dict,
        token: Annotated[str, Depends(extraer_token)],
    ) -> RespuestaTurno:
        """Entrada por texto. Es también la puerta por la que entraría WhatsApp."""
        texto = (cuerpo.get("texto") or "").strip()
        if not texto:
            raise HTTPException(400, "Falta `texto`")

        hilo = cuerpo.get("hilo") or "default"
        estado = _CONVERSACIONES.get(hilo, EstadoConversacion.vacio())

        resultado = await armar_asistente(token).desde_texto(texto, estado)
        _CONVERSACIONES[hilo] = resultado.estado

        return serializar(resultado, con_audio=bool(cuerpo.get("con_audio", True)))

    @api.post("/turno/audio", response_model=RespuestaTurno)
    async def turno_audio(
        token: Annotated[str, Depends(extraer_token)],
        archivo: Annotated[UploadFile, File(description="Audio wav/mp3/webm")],
        hilo: Annotated[str, Form()] = "default",
    ) -> RespuestaTurno:
        from asistente_voz.transcripcion.domain.transcripcion import Audio

        contenido = await archivo.read()
        if not contenido:
            raise HTTPException(400, "El audio llegó vacío")

        estado = _CONVERSACIONES.get(hilo, EstadoConversacion.vacio())
        formato = (archivo.filename or "audio.wav").rsplit(".", 1)[-1]

        resultado = await armar_asistente(token).desde_audio(
            Audio(contenido=contenido, formato=formato), estado
        )
        _CONVERSACIONES[hilo] = resultado.estado

        return serializar(resultado, con_audio=True)

    @api.delete("/conversacion/{hilo}")
    async def olvidar(hilo: str) -> dict:
        _CONVERSACIONES.pop(hilo, None)
        return {"olvidado": hilo}

    return api


app = crear_api()
