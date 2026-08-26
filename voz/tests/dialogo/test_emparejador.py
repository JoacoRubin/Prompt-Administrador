"""Resolver "la de la reunión" contra las tareas que existen de verdad.

Esto NO usa modelo de lenguaje, y es a propósito. Emparejar una referencia
difusa contra una lista corta de textos es un problema resuelto desde hace
décadas: solapamiento de tokens. Meterle un LLM sería pagar latencia, plata y
no-determinismo para hacer peor algo que se hace bien con `set.intersection`.

El LLM se reserva para lo que sí requiere lenguaje: entender la intención.
"""

from asistente_voz.dialogo.domain.emparejador import Emparejador
from asistente_voz.tareas.domain.tarea import Tarea

REUNION = Tarea(id="1", texto="Preparar la reunión del lunes", hecha=False)
LECHE = Tarea(id="2", texto="Comprar leche", hecha=False)
INFORME = Tarea(id="3", texto="Mandar el informe de la reunión", hecha=False)
DENTISTA = Tarea(id="4", texto="Turno con el dentista", hecha=True)


class TestPuntaje:
    def test_una_palabra_de_contenido_compartida_puntua_alto(self):
        puntaje = Emparejador().puntuar("la de la reunión", REUNION)
        assert puntaje == 1.0

    def test_sin_palabras_en_comun_no_puntua(self):
        assert Emparejador().puntuar("la de la reunión", LECHE) == 0.0

    def test_ignora_las_palabras_vacias_del_español(self):
        # "la", "de", "del" no aportan: si contaran, todo emparejaría con todo.
        assert Emparejador().puntuar("de la del", REUNION) == 0.0

    def test_ignora_tildes(self):
        # El STT no siempre acentúa y el usuario no tiene por qué notarlo.
        assert Emparejador().puntuar("la de la reunion", REUNION) == 1.0

    def test_ignora_mayusculas(self):
        assert Emparejador().puntuar("LA DE LA REUNIÓN", REUNION) == 1.0

    def test_empareja_por_raiz_para_tolerar_plurales_y_genero(self):
        # "reuniones" y "reunión" son la misma cosa para el usuario.
        assert Emparejador().puntuar("la de las reuniones", REUNION) > 0.0

    def test_mas_palabras_compartidas_puntua_mas_que_menos(self):
        parcial = Emparejador().puntuar("la reunión del martes", REUNION)
        completo = Emparejador().puntuar("la reunión del lunes", REUNION)
        assert completo > parcial


class TestSeleccionDeCandidatos:
    def test_elige_la_unica_que_coincide(self):
        resolucion = Emparejador().resolver("la de la leche", [REUNION, LECHE, INFORME])
        assert resolucion.esta_resuelta is True
        assert resolucion.elegida is LECHE

    def test_dos_tareas_igual_de_parecidas_dan_ambiguedad_y_no_una_moneda_al_aire(self):
        # Dos tareas hablan de "reunión". Adivinar acá es como borrar la
        # equivocada: el asistente TIENE que preguntar.
        resolucion = Emparejador().resolver("la de la reunión", [REUNION, INFORME])
        assert resolucion.es_ambigua is True
        assert resolucion.elegida is None
        assert set(resolucion.empatadas) == {REUNION, INFORME}

    def test_una_ventaja_clara_rompe_el_empate(self):
        resolucion = Emparejador().resolver("la reunión del lunes", [REUNION, INFORME])
        assert resolucion.esta_resuelta is True
        assert resolucion.elegida is REUNION

    def test_sin_coincidencias_lo_dice_en_vez_de_devolver_cualquiera(self):
        resolucion = Emparejador().resolver("la del auto", [REUNION, LECHE])
        assert resolucion.sin_coincidencias is True
        assert resolucion.elegida is None

    def test_una_lista_vacia_de_tareas_no_rompe_nada(self):
        resolucion = Emparejador().resolver("la de la reunión", [])
        assert resolucion.sin_coincidencias is True

    def test_una_referencia_vacia_no_empareja_con_nada(self):
        resolucion = Emparejador().resolver("   ", [REUNION, LECHE])
        assert resolucion.sin_coincidencias is True


class TestFiltradoPorEstado:
    """Completar solo aplica a lo pendiente; reabrir solo a lo hecho.

    Filtrar ANTES de emparejar no es una optimización: evita que el asistente
    ofrezca completar algo que ya está completo."""

    def test_solo_considera_las_que_pasan_el_filtro(self):
        resolucion = Emparejador().resolver(
            "la del dentista", [REUNION, DENTISTA], solo_pendientes=True
        )
        assert resolucion.sin_coincidencias is True

    def test_sin_filtro_la_encuentra(self):
        resolucion = Emparejador().resolver("la del dentista", [REUNION, DENTISTA])
        assert resolucion.elegida is DENTISTA

    def test_filtrando_por_hechas_encuentra_solo_las_hechas(self):
        resolucion = Emparejador().resolver(
            "la del dentista", [REUNION, DENTISTA], solo_hechas=True
        )
        assert resolucion.elegida is DENTISTA
