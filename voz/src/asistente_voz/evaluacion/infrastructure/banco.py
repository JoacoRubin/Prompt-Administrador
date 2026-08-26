"""El banco de pruebas: 40 comandos con su interpretación correcta.

╔══════════════════════════════════════════════════════════════════════════╗
║ LÍMITE CONOCIDO — LEER ANTES DE CREERLE A CUALQUIER NÚMERO DE ACÁ.       ║
║                                                                          ║
║ Este banco lo escribió la MISMA persona que escribió las reglas del      ║
║ baseline. Eso lo vuelve circular: mide los fraseos que se me ocurrieron  ║
║ a mí, no los que dice la gente. Por eso el baseline saca 97,5% — un      ║
║ número que dice más sobre mi imaginación que sobre el asistente.         ║
║                                                                          ║
║ Un banco honesto se arma con comandos GRABADOS de usuarios reales,       ║
║ anotados por alguien que no escribió el sistema. Hasta que eso exista,   ║
║ estos números sirven para detectar REGRESIONES —para eso son válidos—    ║
║ y no para afirmar qué tan bien anda el asistente en la calle.            ║
║                                                                          ║
║ Y hay un sesgo más: al baseline lo ajusté mirando estos fallos. Al LLM   ║
║ no. La comparación le queda a favor de las reglas.                       ║
╚══════════════════════════════════════════════════════════════════════════╝

Criterios con los que se armó, que importan más que los casos en sí:

1. ESPAÑOL RIOPLATENSE REAL. Voseo, "anotá" y no "anota", "acordate" y no
   "recuérdame". Un banco escrito en español neutro mide un asistente que
   nadie va a usar.

2. INCLUYE LO QUE TIENE QUE FALLAR. Siete casos son `DESCONOCIDA` a propósito:
   saludos, preguntas sueltas, comandos de otro asistente. Un banco donde todo
   tiene respuesta correcta mide solamente los aciertos y esconde el problema
   real, que es el asistente ejecutando cosas que nadie pidió.

3. CASOS DIFÍCILES MARCADOS. Los que tienen dos verbos, los que dicen el título
   completo en vez de una referencia difusa, los que llevan fecha pegada al
   contenido. Ahí es donde el baseline por reglas se rompe y donde el LLM tiene
   que justificar lo que cuesta.

4. CADA CASO DICE PARA QUÉ ESTÁ. Sin el propósito documentado, el próximo que
   toque esto borra los casos raros por parecer redundantes.

5. LAS CORRECCIONES AL BANCO SE FIRMAN. Cuando un caso resultó mal anotado, se
   corrigió con un comentario que explica por qué el sistema tenía razón. Sin
   esa firma, "corregir el banco" es indistinguible de mover el arco.
"""

from __future__ import annotations

from asistente_voz.comprension.domain.intencion import Intencion
from asistente_voz.evaluacion.domain.caso import CasoDeComprension

C = CasoDeComprension
I = Intencion

BANCO: tuple[CasoDeComprension, ...] = (
    # ── Crear: la intención más frecuente ──────────────────────────────────
    C("Anotá comprar leche", I.CREAR_TAREA, "comprar leche",
      proposito="Caso base del verbo más usado."),
    C("Agregá llamar al dentista", I.CREAR_TAREA, "llamar al dentista",
      proposito="Verbo alternativo."),
    C("Acordate de pagar el alquiler", I.CREAR_TAREA, "pagar el alquiler",
      proposito="Voseo con verbo reflexivo; 'acordate' no es un verbo de alta obvio."),
    C("Sumá revisar el presupuesto", I.CREAR_TAREA, "revisar el presupuesto",
      proposito="Verbo poco frecuente."),
    C("Creá una tarea para mandar el informe", I.CREAR_TAREA, "mandar el informe",
      proposito="Muletilla 'una tarea para' antes del contenido."),
    C("Anotá comprar leche mañana", I.CREAR_TAREA, "comprar leche", "mañana",
      proposito="Fecha pegada al final del contenido."),
    C("Anotá llamar al banco para mañana", I.CREAR_TAREA, "llamar al banco", "mañana",
      proposito="Fecha con preposición: hay que sacar el 'para' del título."),
    C("Agregá sacar turno médico pasado mañana", I.CREAR_TAREA, "sacar turno médico",
      "pasado mañana",
      proposito="DIFÍCIL: 'pasado mañana' contiene 'mañana'; si gana la corta, es un día menos."),
    C("Anotá renovar el seguro la semana que viene", I.CREAR_TAREA, "renovar el seguro",
      "la semana que viene",
      proposito="Expresión temporal de varias palabras."),
    C("Recordame comprar pan hoy", I.CREAR_TAREA, "comprar pan", "hoy",
      proposito="'Recordame' es intención de alta, no de lectura."),
    C("Tengo que llevar el auto al taller", I.CREAR_TAREA, "llevar el auto al taller",
      proposito="DIFÍCIL: no hay verbo imperativo, la intención es implícita."),
    C("Necesito comprar regalos de cumpleaños", I.CREAR_TAREA, "comprar regalos de cumpleaños",
      proposito="DIFÍCIL: intención implícita en primera persona."),

    # ── Completar ──────────────────────────────────────────────────────────
    C("Completá la de la reunión", I.COMPLETAR_TAREA, "la de la reunión",
      proposito="Caso base de referencia difusa."),
    C("Marcá como hecha la del dentista", I.COMPLETAR_TAREA, "la del dentista",
      proposito="Locución de varias palabras como verbo."),
    C("Ya hice lo del informe", I.COMPLETAR_TAREA, "lo del informe",
      proposito="DIFÍCIL: pasado en primera persona en vez de imperativo."),
    # CORRECCIÓN DEL BANCO — 2026-08-26. Esperaba "de comprar la leche" con el
    # "de" adentro. Es peor referencia: el emparejador descarta las palabras
    # vacías igual, y arrastrar la preposición no aporta nada.
    C("Terminé de comprar la leche", I.COMPLETAR_TAREA, "comprar la leche",
      proposito="DIFÍCIL: 'terminé' como señal de completado."),
    C("Dala por hecha la del presupuesto", I.COMPLETAR_TAREA, "la del presupuesto",
      proposito="Modismo rioplatense."),
    C("Completá comprar leche", I.COMPLETAR_TAREA, "comprar leche",
      proposito="DIFÍCIL: dice el título COMPLETO; no es una tarea nueva, es un puntero."),
    C("Tildá la del alquiler", I.COMPLETAR_TAREA, "la del alquiler",
      proposito="Verbo de interfaz usado como comando de voz."),
    # CORRECCIÓN DEL BANCO — 2026-08-26. Esperaba "la tarea del auto" y el
    # sistema dio "del auto", que es MEJOR: contra "Llevar el auto al taller",
    # "del auto" puntúa 1.0 y "la tarea del auto" puntúa 0.5, porque la palabra
    # "tarea" no aparece en ninguna tarea. El banco estaba mal, no el sistema.
    C("Cerrá la tarea del auto", I.COMPLETAR_TAREA, "del auto",
      proposito="'Cerrá' es ambiguo fuera de contexto; 'la tarea' es relleno, no identidad."),

    # ── Eliminar: lo irreversible ──────────────────────────────────────────
    C("Borrá la de comprar leche", I.ELIMINAR_TAREA, "la de comprar leche",
      proposito="Caso base del borrado."),
    C("Eliminá la del informe", I.ELIMINAR_TAREA, "la del informe",
      proposito="Verbo formal."),
    C("Sacá la del dentista de la lista", I.ELIMINAR_TAREA, "la del dentista de la lista",
      proposito="Verbo coloquial con complemento colgando."),
    C("Olvidate de la del presupuesto", I.ELIMINAR_TAREA, "la del presupuesto",
      proposito="DIFÍCIL: modismo, no hay verbo de borrado literal."),
    C("Borrá la que ya completé", I.ELIMINAR_TAREA, "la que ya completé",
      proposito="DIFÍCIL: DOS verbos de intención en la frase; manda el primero."),

    # ── Reabrir ────────────────────────────────────────────────────────────
    C("Reabrí la de la reunión", I.REABRIR_TAREA, "la de la reunión",
      proposito="Caso base."),
    C("Desmarcá la del dentista", I.REABRIR_TAREA, "la del dentista",
      proposito="Verbo de interfaz."),
    C("No la hice, la del informe", I.REABRIR_TAREA, "la del informe",
      proposito="DIFÍCIL: negación como señal de reapertura."),
    C("Volvé a abrir la del alquiler", I.REABRIR_TAREA, "la del alquiler",
      proposito="Locución verbal separada."),

    # ── Listar ─────────────────────────────────────────────────────────────
    C("Qué tengo pendiente", I.LISTAR_TAREAS,
      proposito="Caso base: pregunta, no imperativo."),
    C("Mostrame mis tareas", I.LISTAR_TAREAS,
      proposito="Imperativo con voseo."),
    C("Leeme la lista", I.LISTAR_TAREAS,
      proposito="Pedido explícito de salida por voz."),
    C("Cuáles son mis tareas", I.LISTAR_TAREAS,
      proposito="Interrogativa alternativa."),

    # ── Desconocida: lo que NO tiene que ejecutar nada ──────────────────────
    C("Hola qué tal", I.DESCONOCIDA,
      proposito="Saludo. Un asistente que crea una tarea llamada 'hola qué tal' es un bug."),
    C("Gracias", I.DESCONOCIDA,
      proposito="Cortesía de cierre; muy frecuente en uso real."),
    C("Qué lindo día hace hoy", I.DESCONOCIDA,
      proposito="TRAMPA: contiene 'hoy', que es una expresión temporal válida."),
    # CORRECCIÓN DEL BANCO — 2026-08-26. Este caso estaba anotado como
    # DESCONOCIDA y el error era del banco, no del sistema. Sí sabemos qué
    # quiere: anotar. Lo que falta es QUÉ. La intención correcta es
    # CREAR_TAREA sin título, y la política la manda a ACLARAR preguntando
    # "¿Qué tarea querés que anote?". Clasificarlo DESCONOCIDA haría que el
    # asistente conteste "no te entendí", que además de peor es falso.
    C("Anotá", I.CREAR_TAREA,
      proposito="Verbo correcto sin contenido: la intención se entiende, el dato falta. "
                "Tiene que terminar en ACLARAR, no en RECHAZAR."),
    C("Eh, este, o sea", I.DESCONOCIDA,
      proposito="Muletillas puras: lo que transcribe el reconocimiento ante una duda."),
    C("Cuánto sale el dólar hoy", I.DESCONOCIDA,
      proposito="TRAMPA: pregunta bien formada fuera del dominio del asistente."),
    C("Poné música", I.DESCONOCIDA,
      proposito="TRAMPA: comando válido de OTRO asistente. No se fuerza una intención."),
)


def casos_por_intencion(intencion: Intencion) -> tuple[CasoDeComprension, ...]:
    return tuple(c for c in BANCO if c.intencion is intencion)
