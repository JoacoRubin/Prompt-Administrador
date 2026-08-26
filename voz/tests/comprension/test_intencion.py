"""El vocabulario de intenciones es cerrado a propósito.

Un asistente que acepta cualquier intención que se le ocurra al modelo no es
auditable: no se puede escribir el test de "qué pasa si pide algo que no
soportamos". Por eso `DESCONOCIDA` es un miembro más del enum y no un `None`
suelto — obliga a que todo el sistema la trate explícitamente.
"""

import pytest

from asistente_voz.comprension.domain.intencion import Intencion


class TestVocabularioCerrado:
    def test_desde_texto_reconoce_los_nombres_del_contrato(self):
        assert Intencion.desde_texto("crear_tarea") is Intencion.CREAR_TAREA
        assert Intencion.desde_texto("completar_tarea") is Intencion.COMPLETAR_TAREA

    def test_desde_texto_es_indiferente_a_mayusculas_y_espacios(self):
        assert Intencion.desde_texto("  CREAR_TAREA  ") is Intencion.CREAR_TAREA

    @pytest.mark.parametrize("basura", ["volar", "", "   ", "crear tarea urgente ya"])
    def test_lo_que_no_esta_en_el_contrato_cae_en_desconocida(self, basura):
        # El modelo alucina. Cuando alucina, el sistema NO adivina.
        assert Intencion.desde_texto(basura) is Intencion.DESCONOCIDA

    def test_desde_texto_tolera_ausencia_de_valor(self):
        assert Intencion.desde_texto(None) is Intencion.DESCONOCIDA


class TestRequisitosDeCadaIntencion:
    """Qué necesita cada intención para poder ejecutarse.

    Esto es una regla de NEGOCIO, no de transporte: "borrar" sin decir qué
    borrar es incompleto en cualquier canal, sea voz, WhatsApp o un formulario.
    """

    def test_crear_exige_titulo(self):
        assert Intencion.CREAR_TAREA.exige_titulo is True
        assert Intencion.CREAR_TAREA.exige_objetivo is False

    @pytest.mark.parametrize(
        "intencion",
        [Intencion.COMPLETAR_TAREA, Intencion.REABRIR_TAREA, Intencion.ELIMINAR_TAREA],
    )
    def test_las_que_operan_sobre_una_tarea_existente_exigen_objetivo(self, intencion):
        assert intencion.exige_objetivo is True
        assert intencion.exige_titulo is False

    @pytest.mark.parametrize("intencion", [Intencion.LISTAR_TAREAS, Intencion.DESCONOCIDA])
    def test_las_que_no_tocan_una_tarea_puntual_no_exigen_nada(self, intencion):
        assert intencion.exige_objetivo is False
        assert intencion.exige_titulo is False


class TestEfectoSobreLosDatos:
    """Separar lectura de escritura habilita confirmar solo lo destructivo."""

    @pytest.mark.parametrize(
        "intencion",
        [Intencion.CREAR_TAREA, Intencion.COMPLETAR_TAREA, Intencion.REABRIR_TAREA, Intencion.ELIMINAR_TAREA],
    )
    def test_las_que_escriben_se_declaran_como_tales(self, intencion):
        assert intencion.escribe is True

    @pytest.mark.parametrize("intencion", [Intencion.LISTAR_TAREAS, Intencion.DESCONOCIDA])
    def test_las_que_solo_leen_no_escriben(self, intencion):
        assert intencion.escribe is False

    def test_eliminar_es_la_unica_irreversible(self):
        # Completar se revierte reabriendo. Borrar no se revierte con nada.
        assert Intencion.ELIMINAR_TAREA.es_irreversible is True
        assert Intencion.COMPLETAR_TAREA.es_irreversible is False
        assert Intencion.CREAR_TAREA.es_irreversible is False
