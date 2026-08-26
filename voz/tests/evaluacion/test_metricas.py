"""Si la regla que mide está mal, todos los números que reporte están mal.

Por eso el WER se testea contra casos calculados a mano, con el desglose de
sustituciones, inserciones y borrados verificado uno por uno."""

import pytest

from asistente_voz.evaluacion.domain.metricas import Conteo, calcular_wer, normalizar_para_wer


class TestNormalizacion:
    def test_saca_puntuacion_mayusculas_y_tildes(self):
        assert normalizar_para_wer("¡Anotá, comprar LECHE!") == "anota comprar leche"

    def test_colapsa_espacios_repetidos(self):
        assert normalizar_para_wer("comprar    leche") == "comprar leche"

    def test_una_cadena_vacia_queda_vacia(self):
        assert normalizar_para_wer("   ") == ""


class TestWerPerfecto:
    def test_texto_identico_da_cero(self):
        assert calcular_wer("comprar leche", "comprar leche").wer == 0.0

    def test_solo_cambia_puntuacion_y_tildes_sigue_dando_cero(self):
        # El asistente normaliza igual: penalizar esto mediría ortografía,
        # no reconocimiento de voz.
        assert calcular_wer("Anotá comprar leche.", "anota comprar leche").wer == 0.0


class TestTiposDeError:
    def test_una_palabra_cambiada_es_una_sustitucion(self):
        resultado = calcular_wer("comprar leche", "comprar leches")
        assert resultado.sustituciones == 1
        assert resultado.inserciones == 0
        assert resultado.borrados == 0
        assert resultado.wer == 0.5  # 1 error sobre 2 palabras

    def test_una_palabra_de_mas_es_una_insercion(self):
        # Típico de Whisper alucinando sobre silencio.
        resultado = calcular_wer("comprar leche", "comprar leche ahora")
        assert resultado.inserciones == 1
        assert resultado.sustituciones == 0
        assert resultado.wer == 0.5

    def test_una_palabra_faltante_es_un_borrado(self):
        # Típico de audio cortado antes de tiempo.
        resultado = calcular_wer("anotá comprar leche", "comprar leche")
        assert resultado.borrados == 1
        assert resultado.wer == pytest.approx(1 / 3)

    def test_cuenta_los_aciertos(self):
        resultado = calcular_wer("anotá comprar leche mañana", "anota comprar leche")
        assert resultado.aciertos == 3
        assert resultado.palabras_referencia == 4


class TestCasosBorde:
    def test_puede_pasar_de_uno_si_inventa_mas_de_lo_que_habia(self):
        # Un WER mayor a 1 no es un bug: es un motor alucinando.
        resultado = calcular_wer("hola", "hola qué tal cómo andás todo bien")
        assert resultado.wer > 1.0

    def test_sin_referencia_todo_lo_que_aparece_es_insercion(self):
        resultado = calcular_wer("", "algo dijo")
        assert resultado.inserciones == 2
        assert resultado.wer == 1.0

    def test_sin_referencia_ni_hipotesis_no_hay_error(self):
        assert calcular_wer("", "").wer == 0.0

    def test_hipotesis_vacia_borra_todo(self):
        resultado = calcular_wer("comprar leche", "")
        assert resultado.borrados == 2
        assert resultado.wer == 1.0


class TestConteo:
    def test_arranca_en_cero_sin_dividir_por_cero(self):
        assert Conteo().tasa == 0.0

    def test_acumula_aciertos(self):
        conteo = Conteo().mas(True).mas(True).mas(False)
        assert conteo.aciertos == 2
        assert conteo.total == 3
        assert conteo.tasa == pytest.approx(2 / 3)

    def test_formatea_el_porcentaje_para_el_reporte(self):
        assert Conteo(aciertos=17, total=20).porcentaje == "85.0%"

    def test_es_inmutable(self):
        original = Conteo()
        original.mas(True)
        assert original.total == 0
