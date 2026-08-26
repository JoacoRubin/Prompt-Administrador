"""El comando es lo que el modelo PROPONE, ya normalizado y validado.

Nada de esto ejecuta nada todavía. Acá solo vive la pregunta "¿esto que dijo el
usuario está completo?", que se contesta sin red, sin modelo y sin base de datos.
"""

from datetime import date

import pytest

from asistente_voz.comprension.domain.comando import ComandoVoz
from asistente_voz.comprension.domain.confianza import Confianza
from asistente_voz.comprension.domain.entidades import Entidades, ExpresionTemporal, Prioridad
from asistente_voz.comprension.domain.intencion import Intencion


class TestConfianza:
    def test_rechaza_valores_fuera_del_rango(self):
        with pytest.raises(ValueError, match="entre 0 y 1"):
            Confianza(1.4)
        with pytest.raises(ValueError, match="entre 0 y 1"):
            Confianza(-0.1)

    def test_por_encima_del_umbral_alcanza_para_actuar_sin_preguntar(self):
        assert Confianza(0.91).es_suficiente is True

    def test_el_umbral_es_inclusivo(self):
        assert Confianza(Confianza.UMBRAL).es_suficiente is True

    def test_por_debajo_del_umbral_obliga_a_confirmar(self):
        assert Confianza(0.4).es_suficiente is False

    def test_la_ausencia_de_confianza_reportada_se_trata_como_nula(self):
        # Un modelo que no reporta confianza no es un modelo confiable.
        # El default seguro es 0, no 1.
        assert Confianza.desconocida().valor == 0.0
        assert Confianza.desconocida().es_suficiente is False


class TestExpresionTemporal:
    """Se resuelve contra un reloj INYECTADO. El dominio no llama a `date.today()`:
    un test que depende de qué día es hoy es un test que falla solo algún día."""

    JUEVES = date(2026, 8, 27)

    def test_ninguna_no_resuelve_a_fecha(self):
        assert ExpresionTemporal.ninguna().resolver(self.JUEVES) is None

    def test_hoy_resuelve_al_dia_del_reloj(self):
        assert ExpresionTemporal.relativa("hoy").resolver(self.JUEVES) == date(2026, 8, 27)

    def test_manana_suma_un_dia(self):
        assert ExpresionTemporal.relativa("mañana").resolver(self.JUEVES) == date(2026, 8, 28)

    def test_manana_sin_tilde_tambien(self):
        # El STT no siempre acentúa. La normalización es parte del contrato.
        assert ExpresionTemporal.relativa("manana").resolver(self.JUEVES) == date(2026, 8, 28)

    def test_pasado_manana_suma_dos_dias(self):
        assert ExpresionTemporal.relativa("pasado mañana").resolver(self.JUEVES) == date(2026, 8, 29)

    def test_proxima_semana_suma_siete_dias(self):
        assert ExpresionTemporal.relativa("próxima semana").resolver(self.JUEVES) == date(2026, 9, 3)

    def test_cruza_el_fin_de_mes_sin_romperse(self):
        fin_de_mes = date(2026, 8, 31)
        assert ExpresionTemporal.relativa("mañana").resolver(fin_de_mes) == date(2026, 9, 1)

    def test_una_fecha_explicita_ignora_el_reloj(self):
        explicita = ExpresionTemporal.explicita(date(2026, 12, 25))
        assert explicita.resolver(self.JUEVES) == date(2026, 12, 25)

    def test_una_expresion_que_no_entendemos_no_inventa_una_fecha(self):
        # Preferimos una tarea sin vencimiento a una tarea con el vencimiento
        # equivocado. Un recordatorio en el día que no es, no sirve.
        assert ExpresionTemporal.relativa("cuando pueda").resolver(self.JUEVES) is None


class TestEntidades:
    def test_normaliza_el_titulo_recortando_espacios(self):
        assert Entidades(titulo="  comprar leche  ").titulo == "comprar leche"

    def test_un_titulo_en_blanco_equivale_a_no_tener_titulo(self):
        assert Entidades(titulo="   ").titulo is None

    def test_prioridad_desde_texto_con_vocabulario_cerrado(self):
        assert Prioridad.desde_texto("alta") is Prioridad.ALTA
        assert Prioridad.desde_texto("urgentísimo") is None

    def test_sin_datos_queda_todo_vacio(self):
        vacias = Entidades()
        assert vacias.titulo is None
        assert vacias.referencia is None
        assert vacias.prioridad is None
        assert vacias.vencimiento.resolver(date(2026, 8, 27)) is None


def _comando(intencion, *, confianza=0.95, **kwargs) -> ComandoVoz:
    return ComandoVoz(
        intencion=intencion,
        entidades=Entidades(**kwargs),
        confianza=Confianza(confianza),
        transcripcion="da igual para estos tests",
    )


class TestCompletitudDelComando:
    def test_crear_con_titulo_esta_completo(self):
        assert _comando(Intencion.CREAR_TAREA, titulo="comprar leche").faltantes() == ()

    def test_crear_sin_titulo_reporta_que_falta_el_titulo(self):
        assert _comando(Intencion.CREAR_TAREA).faltantes() == ("titulo",)

    def test_completar_apuntando_por_referencia_esta_completo(self):
        assert _comando(Intencion.COMPLETAR_TAREA, referencia="la de la reunión").faltantes() == ()

    def test_completar_apuntando_por_titulo_exacto_tambien_esta_completo(self):
        # "Completá comprar leche" apunta igual de bien que "completá la de la leche".
        assert _comando(Intencion.COMPLETAR_TAREA, titulo="comprar leche").faltantes() == ()

    def test_eliminar_sin_decir_que_eliminar_reporta_que_falta_el_objetivo(self):
        assert _comando(Intencion.ELIMINAR_TAREA).faltantes() == ("objetivo",)

    def test_listar_no_necesita_nada(self):
        assert _comando(Intencion.LISTAR_TAREAS).faltantes() == ()

    def test_desconocida_nunca_esta_completa_por_mas_datos_que_traiga(self):
        # Aunque el modelo haya extraído entidades perfectas, si no sabemos qué
        # quiso hacer, no hay nada que ejecutar.
        comando = _comando(Intencion.DESCONOCIDA, titulo="comprar leche")
        assert comando.faltantes() == ("intencion",)
        assert comando.esta_completo is False

    def test_esta_completo_es_el_reverso_de_faltantes(self):
        assert _comando(Intencion.CREAR_TAREA, titulo="algo").esta_completo is True
        assert _comando(Intencion.CREAR_TAREA).esta_completo is False


class TestTrazabilidad:
    def test_el_comando_conserva_la_transcripcion_que_lo_origino(self):
        # Sin esto no se puede auditar por qué el asistente hizo lo que hizo,
        # ni armar un dataset de evaluación con los casos que fallaron.
        comando = ComandoVoz(
            intencion=Intencion.CREAR_TAREA,
            entidades=Entidades(titulo="comprar leche"),
            confianza=Confianza(0.9),
            transcripcion="anotá comprar leche para mañana",
        )
        assert comando.transcripcion == "anotá comprar leche para mañana"

    def test_el_comando_es_inmutable(self):
        comando = _comando(Intencion.CREAR_TAREA, titulo="algo")
        with pytest.raises(Exception):
            comando.intencion = Intencion.ELIMINAR_TAREA  # type: ignore[misc]
