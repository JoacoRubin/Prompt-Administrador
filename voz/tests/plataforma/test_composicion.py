"""El composition root: el único lugar donde se elige la tecnología concreta.

Se testea porque es el archivo donde un error no rompe nada visible — arranca
igual, con el proveedor equivocado o con un modelo que no era el que se decidió.
"""

import pytest

from asistente_voz.comprension.infrastructure.comprensor_por_reglas import ComprensorPorReglas
from asistente_voz.plataforma.composicion import (
    Configuracion,
    construir_comprensor,
    construir_transcriptor,
)


class TestDefaults:
    def test_el_modelo_por_defecto_es_el_que_gano_la_medicion(self):
        # `base` le gana a `small` en WER corriendo 3,9× más rápido, y es el
        # único junto a `tiny` que llega a tiempo real. Ver la tabla del README.
        assert Configuracion().modelo_whisper == "base"

    def test_desde_entorno_respeta_los_defaults_declarados(self, monkeypatch):
        # Regresión: `desde_entorno` repetía los defaults como segundo argumento
        # de `os.environ.get`, así que cambiar el campo de la clase no cambiaba
        # nada si la configuración se construía desde el entorno. Dos fuentes de
        # verdad para el mismo valor, y una quedaba fantasma.
        monkeypatch.delenv("MODELO_WHISPER", raising=False)
        assert Configuracion.desde_entorno().modelo_whisper == Configuracion().modelo_whisper

    def test_el_entorno_puede_sobreescribir(self, monkeypatch):
        monkeypatch.setenv("MODELO_WHISPER", "tiny")
        assert Configuracion.desde_entorno().modelo_whisper == "tiny"

    def test_el_transcriptor_montado_usa_el_modelo_configurado(self):
        assert construir_transcriptor(Configuracion()).nombre == "whisper-local:base"


class TestDegradacion:
    def test_sin_api_key_cae_al_baseline_por_reglas(self):
        comprensor, motivo = construir_comprensor(Configuracion(google_api_key=None))
        assert isinstance(comprensor, ComprensorPorReglas)
        assert motivo is not None

    def test_el_motivo_de_la_degradacion_dice_como_arreglarla(self):
        _, motivo = construir_comprensor(Configuracion(google_api_key=None))
        # "anda peor" tiene que ser accionable, no un lamento.
        assert "GOOGLE_API_KEY" in motivo
        assert "aistudio.google.com" in motivo

    def test_nunca_levanta_excepcion_por_falta_de_key(self):
        # Un asistente que no arranca sin API key es un asistente que se cae
        # entero el día que se agota la cuota.
        try:
            construir_comprensor(Configuracion(google_api_key=None))
        except Exception as error:  # pragma: no cover
            pytest.fail(f"La composición no debe fallar sin key: {error}")
