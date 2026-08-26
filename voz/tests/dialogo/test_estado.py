"""Memoria conversacional: qué recuerda el asistente entre un turno y el siguiente.

Sin esto, "sí, dale" es una frase sin sentido. Con esto, es la respuesta a la
pregunta que el asistente hizo hace dos segundos.

El estado es INMUTABLE: cada turno produce un estado nuevo en vez de mutar el
anterior. Eso da historial gratis, hace los tests triviales y evita la clase de
bug donde dos pedidos concurrentes del mismo usuario se pisan el contexto.
"""

import pytest

from asistente_voz.comprension.domain.comando import ComandoVoz
from asistente_voz.comprension.domain.confianza import Confianza
from asistente_voz.comprension.domain.entidades import Entidades
from asistente_voz.comprension.domain.intencion import Intencion
from asistente_voz.dialogo.domain.decision import Accion, Decision
from asistente_voz.dialogo.domain.estado import EstadoConversacion, Respuesta, interpretar_respuesta

UN_COMANDO = ComandoVoz(
    intencion=Intencion.ELIMINAR_TAREA,
    entidades=Entidades(referencia="la de la leche"),
    confianza=Confianza(0.9),
    transcripcion="borrá la de la leche",
)

UNA_CONFIRMACION = Decision(
    accion=Accion.CONFIRMAR, mensaje='¿Elimino "Comprar leche"?', comando=UN_COMANDO
)


class TestInterpretacionDeRespuestas:
    """Sí y no se resuelven con reglas, no con LLM.

    Gastar una llamada de red para decidir si "dale" significa sí sería pagar
    latencia y plata por algo que una lista resuelve mejor."""

    @pytest.mark.parametrize(
        "frase",
        ["sí", "si", "dale", "obvio", "correcto", "exacto", "eso", "confirmo",
         "sí, dale", "sip", "ok", "está bien", "afirmativo", "SÍ"],
    )
    def test_reconoce_las_formas_de_decir_que_si(self, frase):
        assert interpretar_respuesta(frase) is Respuesta.AFIRMATIVA

    @pytest.mark.parametrize(
        "frase",
        ["no", "nop", "cancelá", "cancela", "pará", "para", "mejor no",
         "negativo", "olvidate", "no, dejá", "NO"],
    )
    def test_reconoce_las_formas_de_decir_que_no(self, frase):
        assert interpretar_respuesta(frase) is Respuesta.NEGATIVA

    @pytest.mark.parametrize("frase", ["la primera", "comprar pan", "no sé qué hacer", ""])
    def test_lo_que_no_es_si_ni_no_queda_sin_clasificar(self, frase):
        # Importante: NO se asume que no. Un "la primera" es una elección entre
        # opciones, no un rechazo, y el asistente tiene que poder distinguirlo.
        assert interpretar_respuesta(frase) is Respuesta.OTRA

    def test_no_confunde_una_negacion_adentro_de_una_frase_larga(self):
        # "No, borrá la del dentista" empieza con no pero trae una instrucción.
        assert interpretar_respuesta("no, borrá la del dentista") is Respuesta.OTRA


class TestEstadoInicial:
    def test_arranca_vacio_y_sin_nada_pendiente(self):
        estado = EstadoConversacion.vacio()
        assert estado.turnos == ()
        assert estado.esperando_confirmacion is False
        assert estado.pendiente is None


class TestAcumulacionDeTurnos:
    def test_registrar_un_turno_devuelve_un_estado_nuevo(self):
        inicial = EstadoConversacion.vacio()
        despues = inicial.con_turno("anotá comprar leche", "Anoté comprar leche.")
        assert inicial.turnos == ()  # el original no se tocó
        assert len(despues.turnos) == 1

    def test_el_turno_guarda_lo_que_dijo_el_usuario_y_lo_que_contesto_el_asistente(self):
        estado = EstadoConversacion.vacio().con_turno("anotá comprar leche", "Anoté comprar leche.")
        assert estado.turnos[0].usuario == "anotá comprar leche"
        assert estado.turnos[0].asistente == "Anoté comprar leche."

    def test_recorta_el_historial_para_que_el_contexto_no_crezca_sin_limite(self):
        # Mandarle 300 turnos al modelo cuesta plata, agrega latencia y empeora
        # la respuesta. Los últimos turnos son los que importan.
        estado = EstadoConversacion.vacio()
        for i in range(30):
            estado = estado.con_turno(f"dije {i}", f"contesté {i}")
        assert len(estado.turnos) == EstadoConversacion.MAXIMO_TURNOS
        assert estado.turnos[-1].usuario == "dije 29"

    def test_para_el_modelo_devuelve_el_historial_aplanado(self):
        estado = EstadoConversacion.vacio().con_turno("anotá pan", "Anoté pan.")
        aplanado = estado.para_el_modelo()
        assert "anotá pan" in aplanado[0]
        assert "Anoté pan." in aplanado[0]


class TestConfirmacionPendiente:
    def test_dejar_algo_pendiente_pone_al_asistente_a_esperar(self):
        estado = EstadoConversacion.vacio().con_pendiente(UNA_CONFIRMACION)
        assert estado.esperando_confirmacion is True
        assert estado.pendiente is UNA_CONFIRMACION

    def test_resolver_lo_pendiente_lo_limpia(self):
        estado = EstadoConversacion.vacio().con_pendiente(UNA_CONFIRMACION).sin_pendiente()
        assert estado.esperando_confirmacion is False
        assert estado.pendiente is None

    def test_un_turno_nuevo_no_borra_lo_pendiente_por_su_cuenta(self):
        # Limpiar lo pendiente es una decisión explícita del bucle de diálogo.
        # Que un turno cualquiera lo limpie solo haría que el "sí" del usuario
        # llegue cuando el asistente ya se olvidó de qué preguntó.
        estado = EstadoConversacion.vacio().con_pendiente(UNA_CONFIRMACION)
        assert estado.con_turno("eh", "¿cómo?").esperando_confirmacion is True

    def test_solo_se_puede_dejar_pendiente_algo_que_espera_respuesta(self):
        ejecutada = Decision(accion=Accion.EJECUTAR, mensaje="Listo.", comando=UN_COMANDO)
        with pytest.raises(ValueError, match="no espera respuesta"):
            EstadoConversacion.vacio().con_pendiente(ejecutada)
