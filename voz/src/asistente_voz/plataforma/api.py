# OJO: este módulo NO puede llevar `from __future__ import annotations`.
# Con anotaciones diferidas, FastAPI recibe las firmas como cadenas y las
# resuelve contra el namespace del MÓDULO. Los handlers de acá se definen
# adentro de `crear_api`, así que `Depends(extraer_token)` —una closure— no
# existe en ese namespace: FastAPI no lo encuentra, se olvida de la dependencia
# y pasa a tratar `token` como parámetro de query. El síntoma es un 422
# pidiendo "token" en la URL, que no tiene nada que ver con la causa.

import base64
from contextlib import asynccontextmanager
from typing import Annotated, Any

from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from asistente_voz.dialogo.domain.estado import EstadoConversacion
from asistente_voz.dialogo.infrastructure.grafo import construir_grafo
from asistente_voz.plataforma.composicion import (
    Configuracion,
    construir_comprensor,
    construir_locutor,
    construir_politica,
    construir_repositorio,
    construir_transcriptor,
)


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
    hilo: str
    audio_respuesta_base64: str | None


def crear_api(config: Configuracion | None = None) -> FastAPI:
    config = config or Configuracion.desde_entorno()

    comprensor, degradacion = construir_comprensor(config)
    locutor = construir_locutor(config)
    politica = construir_politica()
    # Whisper se construye acá pero carga el modelo en la primera transcripción:
    # arrancar el servidor no tiene por qué bajar medio giga.
    transcriptor = construir_transcriptor(config)

    # El checkpointer vive mientras vive la app. Se abre en el lifespan y no en
    # el import: un `SqliteSaver` global crearía el archivo con solo importar el
    # módulo, cosa que hacen los tests de otras suites.
    estado_app: dict[str, Any] = {"checkpointer": None, "cerrar": None}

    @asynccontextmanager
    async def ciclo_de_vida(_: FastAPI):
        # V-005 CERRADO. Antes las conversaciones vivían en un diccionario del
        # proceso: con más de una instancia, un pedido que cayera en otro worker
        # no encontraba su contexto, y un reinicio borraba toda confirmación
        # pendiente. Ahora el estado se persiste por `thread_id` en SQLite, así
        # que el "sí" del usuario encuentra su pregunta aunque el proceso se
        # haya reiniciado en el medio.
        #
        # SQLite alcanza para una instancia con varios workers sobre el mismo
        # disco. Para varias máquinas hay que cambiarlo por Postgres, que es un
        # cambio de una línea: `AsyncPostgresSaver` cumple la misma interfaz.
        from langgraph.checkpoint.sqlite.aio import AsyncSqliteSaver

        gestor = AsyncSqliteSaver.from_conn_string(config.checkpoints_sqlite)
        checkpointer = await gestor.__aenter__()
        estado_app["checkpointer"] = checkpointer
        estado_app["cerrar"] = gestor
        try:
            yield
        finally:
            await gestor.__aexit__(None, None, None)
            estado_app["checkpointer"] = None

    api = FastAPI(
        title="Asistente de voz",
        description="Transcribe, comprende, decide y contesta hablando.",
        version="0.2.0",
        lifespan=ciclo_de_vida,
    )

    api.add_middleware(
        CORSMiddleware,
        allow_origins=[
            "http://localhost:5173",
            "http://127.0.0.1:5173",
            "http://localhost:4701",
        ],
        allow_credentials=True,
        allow_methods=["GET", "POST", "DELETE"],
        allow_headers=["Authorization", "Content-Type"],
    )

    def armar_grafo(token: str):
        """Un grafo por pedido, porque el repositorio lleva el token del usuario.

        Compilar el grafo es barato —es armar un diccionario de nodos—; lo caro
        es el modelo de Whisper, que se comparte porque `transcriptor` es el
        mismo objeto y carga perezosamente una sola vez.
        """
        return construir_grafo(
            transcriptor=transcriptor,
            comprensor=comprensor,
            repositorio=construir_repositorio(config, token),
            locutor=locutor,
            politica=politica,
            checkpointer=estado_app["checkpointer"],
        )

    def extraer_token(authorization: Annotated[str | None, Header()] = None) -> str:
        if not authorization or not authorization.startswith("Bearer "):
            raise HTTPException(401, "Falta el header Authorization: Bearer <token>")
        return authorization.removeprefix("Bearer ").strip()

    async def correr_turno(token: str, entrada: dict, hilo: str, con_audio: bool) -> RespuestaTurno:
        grafo = armar_grafo(token)
        configuracion = {"configurable": {"thread_id": hilo}}

        # El estado inicial solo se manda si el hilo es nuevo. Si ya existe, el
        # checkpointer trae `conversacion` y mandarla de nuevo la pisaría con una
        # vacía, borrando justamente la confirmación que se está esperando.
        instantanea = await grafo.aget_state(configuracion)
        if not instantanea.values:
            entrada = {**entrada, "conversacion": EstadoConversacion.vacio()}

        final = await grafo.ainvoke(entrada, configuracion)

        decision = final.get("decision")
        conversacion = final.get("conversacion") or EstadoConversacion.vacio()

        audio = None
        respuesta_audio = final.get("audio_respuesta")
        if con_audio and respuesta_audio:
            audio = base64.b64encode(respuesta_audio).decode("ascii")

        from asistente_voz.dialogo.domain.decision import Accion

        latencias = {k: round(v, 1) for k, v in (final.get("latencias") or {}).items()}
        latencias["total_ms"] = round(sum(latencias.values()), 1)
        # Lo que el usuario espera antes de escuchar algo. Excluye la síntesis
        # porque el audio se puede empezar a reproducir mientras se genera: es
        # la métrica honesta de percepción, no la suma de todas las etapas.
        latencias["hasta_la_respuesta_ms"] = round(
            latencias["total_ms"] - latencias.get("locucion_ms", 0.0), 1
        )

        return RespuestaTurno(
            transcripcion=final.get("texto", ""),
            mensaje=final.get("mensaje", ""),
            accion=decision.accion.name if decision else None,
            intencion=decision.comando.intencion.name if decision else None,
            confianza=decision.comando.confianza.valor if decision else 0.0,
            se_ejecuto=bool(decision and decision.accion is Accion.EJECUTAR),
            espera_respuesta=conversacion.esperando_confirmacion,
            opciones=[t.texto for t in decision.opciones] if decision else [],
            latencias=latencias,
            hilo=hilo,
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
            "persistencia": (
                f"sqlite:{config.checkpoints_sqlite}"
                if estado_app["checkpointer"]
                else "sin checkpointer"
            ),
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

        return await correr_turno(
            token=token,
            entrada={"texto": texto, "audio": None},
            hilo=cuerpo.get("hilo") or "default",
            con_audio=bool(cuerpo.get("con_audio", True)),
        )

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

        formato = (archivo.filename or "audio.wav").rsplit(".", 1)[-1]

        return await correr_turno(
            token=token,
            entrada={"audio": Audio(contenido=contenido, formato=formato), "texto": ""},
            hilo=hilo,
            con_audio=True,
        )

    @api.delete("/conversacion/{hilo}")
    async def olvidar(hilo: str) -> dict:
        """Borra el historial persistido de un hilo.

        Que exista este endpoint no es un detalle: si el estado se persiste en
        disco, tiene que haber una forma de borrarlo. Un sistema que guarda
        conversaciones y no ofrece cómo eliminarlas es un problema, no una feature.
        """
        checkpointer = estado_app["checkpointer"]
        if checkpointer is None:
            return {"olvidado": hilo, "nota": "sin checkpointer activo"}

        await checkpointer.adelete_thread(hilo)
        return {"olvidado": hilo}

    return api


app = crear_api()
