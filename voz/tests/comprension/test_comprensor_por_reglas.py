"""El baseline determinista. Si esto no funciona, no hay contra qué medir el LLM."""

from datetime import date

import pytest

from asistente_voz.comprension.domain.entidades import Prioridad
from asistente_voz.comprension.domain.intencion import Intencion
from asistente_voz.comprension.infrastructure.comprensor_por_reglas import ComprensorPorReglas

JUEVES = date(2026, 8, 27)


@pytest.fixture
def comprensor():
    return ComprensorPorReglas()


class TestDeteccionDeIntencion:
    @pytest.mark.parametrize(
        "frase,esperada",
        [
            ("Anotá comprar leche", Intencion.CREAR_TAREA),
            ("agregá llamar al dentista", Intencion.CREAR_TAREA),
            ("recordame pagar el alquiler", Intencion.CREAR_TAREA),
            ("Completá la de la reunión", Intencion.COMPLETAR_TAREA),
            ("marcá como hecha la del dentista", Intencion.COMPLETAR_TAREA),
            ("Borrá la de comprar leche", Intencion.ELIMINAR_TAREA),
            ("eliminá la del informe", Intencion.ELIMINAR_TAREA),
            ("reabrí la de la reunión", Intencion.REABRIR_TAREA),
            ("qué tengo pendiente", Intencion.LISTAR_TAREAS),
            ("mostrame mis tareas", Intencion.LISTAR_TAREAS),
        ],
    )
    def test_reconoce_los_verbos_del_uso_real(self, comprensor, frase, esperada):
        assert comprensor.comprender_sincronico(frase).intencion is esperada

    @pytest.mark.parametrize(
        "frase", ["hola qué tal", "el clima está lindo hoy", "", "aaaah"]
    )
    def test_lo_que_no_es_un_comando_cae_en_desconocida(self, comprensor, frase):
        assert comprensor.comprender_sincronico(frase).intencion is Intencion.DESCONOCIDA

    def test_con_dos_verbos_manda_el_que_aparece_primero(self, comprensor):
        # "Borrá la que ya completé" es un borrado, no una completada.
        comando = comprensor.comprender_sincronico("borrá la que ya completé")
        assert comando.intencion is Intencion.ELIMINAR_TAREA


class TestExtraccionDeContenido:
    def test_crear_pone_el_contenido_en_titulo(self, comprensor):
        comando = comprensor.comprender_sincronico("Anotá comprar leche")
        assert comando.entidades.titulo == "comprar leche"
        assert comando.entidades.referencia is None

    def test_completar_pone_el_contenido_en_referencia(self, comprensor):
        # La misma cadena es un título nuevo o un puntero según la intención.
        comando = comprensor.comprender_sincronico("Completá la de la reunión")
        assert comando.entidades.referencia == "la de la reunión"
        assert comando.entidades.titulo is None

    def test_saca_las_muletillas_del_titulo(self, comprensor):
        comando = comprensor.comprender_sincronico("anotá que tengo que comprar leche")
        assert "que" not in comando.entidades.titulo.split()[:1]


class TestExtraccionDeVencimiento:
    def test_saca_manana_del_titulo_y_lo_pone_en_vencimiento(self, comprensor):
        comando = comprensor.comprender_sincronico("anotá comprar leche mañana")
        assert comando.entidades.titulo == "comprar leche"
        assert comando.entidades.vencimiento.resolver(JUEVES) == date(2026, 8, 28)

    def test_maneja_para_manana(self, comprensor):
        comando = comprensor.comprender_sincronico("anotá llamar al dentista para mañana")
        assert comando.entidades.titulo == "llamar al dentista"
        assert comando.entidades.vencimiento.resolver(JUEVES) == date(2026, 8, 28)

    def test_prefiere_la_expresion_mas_larga(self, comprensor):
        # "pasado mañana" contiene "mañana": si ganara la corta, sería un día menos.
        comando = comprensor.comprender_sincronico("anotá pagar el alquiler pasado mañana")
        assert comando.entidades.vencimiento.resolver(JUEVES) == date(2026, 8, 29)

    def test_sin_expresion_temporal_no_hay_vencimiento(self, comprensor):
        comando = comprensor.comprender_sincronico("anotá comprar leche")
        assert comando.entidades.vencimiento.resolver(JUEVES) is None


class TestExtraccionDePrioridad:
    def test_detecta_prioridad_alta(self, comprensor):
        comando = comprensor.comprender_sincronico("anotá llamar al banco prioridad alta")
        assert comando.entidades.prioridad is Prioridad.ALTA
        assert "alta" not in comando.entidades.titulo

    def test_urgente_es_prioridad_alta(self, comprensor):
        comando = comprensor.comprender_sincronico("anotá pagar la luz urgente")
        assert comando.entidades.prioridad is Prioridad.ALTA


class TestHonestidadDeLaConfianza:
    def test_las_reglas_no_reportan_confianza_de_llm(self, comprensor):
        # Acertar el verbo no es entender la frase. Reportar 0.95 acá le
        # mentiría a la política y le sacaría la chance de repreguntar.
        comando = comprensor.comprender_sincronico("anotá comprar leche")
        assert 0.7 <= comando.confianza.valor <= 0.85

    def test_un_verbo_sin_contenido_baja_la_confianza(self, comprensor):
        comando = comprensor.comprender_sincronico("anotá")
        assert comando.confianza.es_suficiente is False

    def test_lo_desconocido_reporta_confianza_nula(self, comprensor):
        assert comprensor.comprender_sincronico("hola").confianza.valor == 0.0


class TestContratoDelPuerto:
    async def test_cumple_la_interfaz_asincronica_del_puerto(self, comprensor):
        comando = await comprensor.comprender(
            "anotá comprar leche", __import__(
                "asistente_voz.comprension.domain.puertos", fromlist=["ContextoDeComprension"]
            ).ContextoDeComprension()
        )
        assert comando.intencion is Intencion.CREAR_TAREA

    def test_se_identifica_para_las_metricas(self, comprensor):
        assert comprensor.nombre == "reglas"
