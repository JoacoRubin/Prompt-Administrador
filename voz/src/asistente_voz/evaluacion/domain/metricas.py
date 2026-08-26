"""Las métricas con las que se juzga al asistente.

Cálculo LOCAL y determinista. LangSmith sirve para ver trazas y versionar
datasets, pero los números salen de acá: una métrica que solo existe en el
dashboard de un proveedor es una métrica que no se puede correr en CI, ni
reproducir seis meses después, ni verificar si el proveedor cambió algo.

Sobre el WER (Word Error Rate): es la métrica estándar para reconocimiento de
voz. Cuenta sustituciones, inserciones y borrados sobre el total de palabras de
la referencia. 0.08 significa que se equivoca en 8 de cada 100 palabras. Menos
es mejor, y puede pasar de 1.0 si el motor inventa más palabras de las que había.
"""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass


def _sin_tildes(texto: str) -> str:
    descompuesto = unicodedata.normalize("NFD", texto)
    return "".join(c for c in descompuesto if unicodedata.category(c) != "Mn")


def normalizar_para_wer(texto: str) -> str:
    """Deja el texto comparable antes de medir.

    Qué se descarta y por qué: puntuación, mayúsculas y tildes. Penalizar a un
    motor por escribir "reunion" en vez de "reunión" mide ortografía, no
    reconocimiento — y para el asistente las dos formas se entienden igual,
    porque el emparejador también normaliza.

    Esta decisión INFLA el WER hacia abajo respecto de una medición estricta.
    Se declara para que los números se comparen contra otros medidos igual.
    """
    limpio = _sin_tildes(texto.lower())
    limpio = re.sub(r"[^\w\s]", " ", limpio)
    return " ".join(limpio.split())


@dataclass(frozen=True, slots=True)
class ResultadoWer:
    wer: float
    sustituciones: int
    inserciones: int
    borrados: int
    palabras_referencia: int

    @property
    def aciertos(self) -> int:
        return self.palabras_referencia - self.sustituciones - self.borrados


def calcular_wer(referencia: str, hipotesis: str) -> ResultadoWer:
    """Distancia de edición a nivel palabra, normalizada por el largo de la referencia.

    Implementado a mano (Levenshtein) en vez de delegar en jiwer para que el
    desglose de sustituciones, inserciones y borrados quede disponible. Saber
    QUÉ tipo de error comete el motor vale más que el número solo: muchas
    inserciones son alucinación sobre silencio, muchos borrados son audio
    cortado, muchas sustituciones son vocabulario.
    """
    esperadas = normalizar_para_wer(referencia).split()
    obtenidas = normalizar_para_wer(hipotesis).split()

    if not esperadas:
        # Sin referencia no hay tasa que calcular. Todo lo que aparezca es inserción.
        return ResultadoWer(
            wer=1.0 if obtenidas else 0.0,
            sustituciones=0,
            inserciones=len(obtenidas),
            borrados=0,
            palabras_referencia=0,
        )

    filas, columnas = len(esperadas) + 1, len(obtenidas) + 1
    costo = [[0] * columnas for _ in range(filas)]
    # (sustituciones, inserciones, borrados) acumulados en cada celda.
    rastro = [[(0, 0, 0)] * columnas for _ in range(filas)]

    for i in range(1, filas):
        costo[i][0] = i
        rastro[i][0] = (0, 0, i)
    for j in range(1, columnas):
        costo[0][j] = j
        rastro[0][j] = (0, j, 0)

    for i in range(1, filas):
        for j in range(1, columnas):
            if esperadas[i - 1] == obtenidas[j - 1]:
                costo[i][j] = costo[i - 1][j - 1]
                rastro[i][j] = rastro[i - 1][j - 1]
                continue

            sustituir = costo[i - 1][j - 1] + 1
            insertar = costo[i][j - 1] + 1
            borrar = costo[i - 1][j] + 1
            minimo = min(sustituir, insertar, borrar)
            costo[i][j] = minimo

            if minimo == sustituir:
                s, ins, b = rastro[i - 1][j - 1]
                rastro[i][j] = (s + 1, ins, b)
            elif minimo == insertar:
                s, ins, b = rastro[i][j - 1]
                rastro[i][j] = (s, ins + 1, b)
            else:
                s, ins, b = rastro[i - 1][j]
                rastro[i][j] = (s, ins, b + 1)

    sustituciones, inserciones, borrados = rastro[-1][-1]
    return ResultadoWer(
        wer=costo[-1][-1] / len(esperadas),
        sustituciones=sustituciones,
        inserciones=inserciones,
        borrados=borrados,
        palabras_referencia=len(esperadas),
    )


@dataclass(frozen=True, slots=True)
class Conteo:
    """Aciertos sobre total, con el detalle de qué falló."""

    aciertos: int = 0
    total: int = 0

    @property
    def tasa(self) -> float:
        return self.aciertos / self.total if self.total else 0.0

    @property
    def porcentaje(self) -> str:
        return f"{self.tasa * 100:.1f}%"

    def mas(self, acerto: bool) -> Conteo:
        return Conteo(aciertos=self.aciertos + int(acerto), total=self.total + 1)
