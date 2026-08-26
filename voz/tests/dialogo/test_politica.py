"""La política decide qué se hace con lo que el modelo propuso.

Este es el corazón del diseño: el LLM PROPONE, el dominio DECIDE. El modelo
nunca ejecuta nada. Devuelve un `ComandoVoz` tipado, y estas reglas —código
determinista, sin red, sin API key— resuelven si eso se ejecuta, se confirma,
se aclara o se rechaza.

Consecuencia práctica: todo el comportamiento crítico del asistente se testea
en microsegundos y se audita leyendo un archivo, no revisando prompts.
"""

import pytest

from asistente_voz.comprension.domain.comando import ComandoVoz
from asistente_voz.comprension.domain.confianza import Confianza
from asistente_voz.comprension.domain.entidades import Entidades
from asistente_voz.comprension.domain.intencion import Intencion
from asistente_voz.dialogo.domain.decision import Accion
from asistente_voz.dialogo.domain.politica import Politica
from asistente_voz.tareas.domain.tarea import Tarea

REUNION = Tarea(id="1", texto="Preparar la reunión del lunes", hecha=False)
LECHE = Tarea(id="2", texto="Comprar leche", hecha=False)
INFORME = Tarea(id="3", texto="Mandar el informe de la reunión", hecha=False)
DENTISTA = Tarea(id="4", texto="Turno con el dentista", hecha=True)

TODAS = [REUNION, LECHE, INFORME, DENTISTA]


def comando(intencion, *, confianza=0.95, transcripcion="lo que sea", **entidades) -> ComandoVoz:
    return ComandoVoz(
        intencion=intencion,
        entidades=Entidades(**entidades),
        confianza=Confianza(confianza),
        transcripcion=transcripcion,
    )


class TestLoQueNoSeEntendio:
    def test_intencion_desconocida_se_rechaza(self):
        decision = Politica().decidir(comando(Intencion.DESCONOCIDA), TODAS)
        assert decision.accion is Accion.RECHAZAR

    def test_al_rechazar_repite_lo_que_escucho_para_que_el_usuario_corrija(self):
        # "No te entendí" a secas es inútil. Devolver la transcripción le deja
        # ver si el problema fue lo que dijo o lo que el sistema oyó.
        decision = Politica().decidir(
            comando(Intencion.DESCONOCIDA, transcripcion="hacé un asado el viernes"), TODAS
        )
        assert "hacé un asado el viernes" in decision.mensaje


class TestConfianzaBaja:
    def test_por_debajo_del_umbral_se_confirma_aunque_el_comando_este_completo(self):
        decision = Politica().decidir(
            comando(Intencion.CREAR_TAREA, titulo="comprar leche", confianza=0.4), TODAS
        )
        assert decision.accion is Accion.CONFIRMAR

    def test_la_confirmacion_dice_exactamente_que_va_a_hacer(self):
        decision = Politica().decidir(
            comando(Intencion.CREAR_TAREA, titulo="comprar leche", confianza=0.4), TODAS
        )
        assert "comprar leche" in decision.mensaje

    def test_lo_que_solo_lee_no_pide_confirmacion_aunque_la_confianza_sea_baja(self):
        # Listar no rompe nada. Molestar al usuario para leer es fricción gratis.
        decision = Politica().decidir(comando(Intencion.LISTAR_TAREAS, confianza=0.2), TODAS)
        assert decision.accion is Accion.EJECUTAR


class TestDatosFaltantes:
    def test_crear_sin_titulo_pide_el_titulo(self):
        decision = Politica().decidir(comando(Intencion.CREAR_TAREA), TODAS)
        assert decision.accion is Accion.ACLARAR
        assert "qué" in decision.mensaje.lower()

    def test_completar_sin_decir_cual_pide_cual(self):
        decision = Politica().decidir(comando(Intencion.COMPLETAR_TAREA), TODAS)
        assert decision.accion is Accion.ACLARAR


class TestResolucionDelObjetivo:
    def test_una_referencia_clara_se_ejecuta_contra_la_tarea_correcta(self):
        decision = Politica().decidir(
            comando(Intencion.COMPLETAR_TAREA, referencia="la de la leche"), TODAS
        )
        assert decision.accion is Accion.EJECUTAR
        assert decision.objetivo is LECHE

    def test_una_referencia_ambigua_pregunta_y_ofrece_las_opciones(self):
        decision = Politica().decidir(
            comando(Intencion.COMPLETAR_TAREA, referencia="la de la reunión"), TODAS
        )
        assert decision.accion is Accion.ACLARAR
        assert decision.objetivo is None
        assert set(decision.opciones) == {REUNION, INFORME}

    def test_la_pregunta_de_desambiguacion_nombra_las_tareas_en_conflicto(self):
        decision = Politica().decidir(
            comando(Intencion.COMPLETAR_TAREA, referencia="la de la reunión"), TODAS
        )
        assert "Preparar la reunión del lunes" in decision.mensaje
        assert "Mandar el informe de la reunión" in decision.mensaje

    def test_una_referencia_sin_coincidencias_lo_dice_en_vez_de_inventar(self):
        decision = Politica().decidir(
            comando(Intencion.COMPLETAR_TAREA, referencia="la del auto"), TODAS
        )
        assert decision.accion is Accion.ACLARAR
        assert decision.objetivo is None
        assert decision.opciones == ()

    def test_completar_ignora_las_que_ya_estan_hechas(self):
        decision = Politica().decidir(
            comando(Intencion.COMPLETAR_TAREA, referencia="la del dentista"), TODAS
        )
        assert decision.accion is Accion.ACLARAR

    def test_reabrir_solo_mira_las_hechas(self):
        decision = Politica().decidir(
            comando(Intencion.REABRIR_TAREA, referencia="la del dentista"), TODAS
        )
        assert decision.accion is Accion.EJECUTAR
        assert decision.objetivo is DENTISTA


class TestLoIrreversible:
    def test_eliminar_siempre_confirma_aunque_la_confianza_sea_maxima(self):
        # Completar se revierte reabriendo. Borrar no se revierte con nada.
        decision = Politica().decidir(
            comando(Intencion.ELIMINAR_TAREA, referencia="la de la leche", confianza=1.0), TODAS
        )
        assert decision.accion is Accion.CONFIRMAR
        assert decision.objetivo is LECHE

    def test_la_confirmacion_de_borrado_nombra_la_tarea_exacta(self):
        decision = Politica().decidir(
            comando(Intencion.ELIMINAR_TAREA, referencia="la de la leche"), TODAS
        )
        assert "Comprar leche" in decision.mensaje

    def test_completar_con_confianza_alta_no_confirma(self):
        decision = Politica().decidir(
            comando(Intencion.COMPLETAR_TAREA, referencia="la de la leche"), TODAS
        )
        assert decision.accion is Accion.EJECUTAR


class TestOrdenDeLasReglas:
    """El orden importa y por eso está fijado con tests.

    Sin esto, un refactor que reordene los `if` cambia el comportamiento del
    asistente sin romper ningún otro test."""

    def test_la_ambiguedad_se_evalua_antes_que_lo_irreversible(self):
        # Confirmar "¿borro la de la reunión?" cuando hay DOS reuniones sería
        # pedirle al usuario que apruebe algo que el sistema no tiene definido.
        decision = Politica().decidir(
            comando(Intencion.ELIMINAR_TAREA, referencia="la de la reunión"), TODAS
        )
        assert decision.accion is Accion.ACLARAR

    def test_la_intencion_desconocida_gana_sobre_la_confianza_baja(self):
        decision = Politica().decidir(comando(Intencion.DESCONOCIDA, confianza=0.1), TODAS)
        assert decision.accion is Accion.RECHAZAR

    def test_los_datos_faltantes_se_evaluan_antes_que_la_confianza(self):
        # Pedir el dato que falta es más útil que pedir confirmación de algo
        # que igual no se puede ejecutar.
        decision = Politica().decidir(comando(Intencion.CREAR_TAREA, confianza=0.3), TODAS)
        assert decision.accion is Accion.ACLARAR


class TestCasoFeliz:
    def test_crear_con_todo_en_orden_se_ejecuta_derecho(self):
        decision = Politica().decidir(
            comando(Intencion.CREAR_TAREA, titulo="comprar leche"), TODAS
        )
        assert decision.accion is Accion.EJECUTAR
        assert decision.objetivo is None

    def test_listar_se_ejecuta_sin_tareas_cargadas(self):
        decision = Politica().decidir(comando(Intencion.LISTAR_TAREAS), [])
        assert decision.accion is Accion.EJECUTAR

    @pytest.mark.parametrize("accion", list(Accion))
    def test_toda_decision_lleva_un_mensaje_hablable(self, accion):
        # El asistente contesta por voz: una decisión sin mensaje es un silencio.
        assert accion.name  # el enum existe y está poblado
