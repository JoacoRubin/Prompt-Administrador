"""Un caso del banco de pruebas: qué se dice y qué debería entenderse."""

from __future__ import annotations

from dataclasses import dataclass

from asistente_voz.comprension.domain.comando import ComandoVoz
from asistente_voz.comprension.domain.intencion import Intencion


@dataclass(frozen=True, slots=True)
class CasoDeComprension:
    """Frase de entrada con su interpretación correcta.

    `contenido_esperado` es lo que debería quedar en el título o en la
    referencia, según la intención. Se compara normalizado: lo que importa es
    que se haya capturado la sustancia, no que coincida carácter por carácter.
    """

    frase: str
    intencion: Intencion
    contenido_esperado: str | None = None
    vencimiento_esperado: str | None = None
    # Por qué este caso está en el banco. Documenta qué se quiso cubrir y evita
    # que alguien lo borre en un refactor por parecer redundante.
    proposito: str = ""

    def acerto_intencion(self, comando: ComandoVoz) -> bool:
        return comando.intencion is self.intencion

    def acerto_contenido(self, comando: ComandoVoz) -> bool:
        from asistente_voz.evaluacion.domain.metricas import normalizar_para_wer

        obtenido = comando.entidades.referencia or comando.entidades.titulo
        if self.contenido_esperado is None:
            return obtenido is None
        if obtenido is None:
            return False
        return normalizar_para_wer(obtenido) == normalizar_para_wer(self.contenido_esperado)

    def acerto_vencimiento(self, comando: ComandoVoz) -> bool:
        from asistente_voz.evaluacion.domain.metricas import normalizar_para_wer

        obtenido = comando.entidades.vencimiento.texto
        if self.vencimiento_esperado is None:
            return obtenido is None
        if obtenido is None:
            return False
        return normalizar_para_wer(obtenido) == normalizar_para_wer(self.vencimiento_esperado)
