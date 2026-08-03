// middleware/errorContract.js — La API promete JSON. Estos dos middlewares
// hacen que lo cumpla también cuando algo sale mal, que es justo cuando antes
// dejaba de cumplirlo (F1-004, F1-005).

/**
 * Garantiza que `req.body` sea siempre un objeto.
 *
 * Sin body —o sin Content-Type que el parser reconozca— Express deja `req.body`
 * en undefined, y el primer `const { text } = req.body` del controlador lanza un
 * TypeError que sale como 500. Un 500 dice "el servidor se rompió"; acá el
 * servidor está perfecto y lo que vino mal es la petición (F1-004).
 */
export const ensureBodyObject = (req, _res, next) => {
  if (req.body === undefined || req.body === null) req.body = {}
  next()
}

/**
 * Convierte los fallos de parseo del body en la misma forma de error que usa
 * el resto de la API.
 *
 * El handler por defecto de Express responde una página HTML. Un cliente que
 * hace `response.json()` recibe un error de parseo y nunca llega a enterarse de
 * cuál era el problema real (F1-005).
 *
 * El mensaje es fijo a propósito: el de body-parser puede incluir un fragmento
 * del cuerpo recibido, y si ahí venía una credencial dentro de un JSON roto,
 * devolverla la deja escrita en logs y en la consola del navegador.
 */
export const jsonErrorHandler = (err, _req, res, next) => {
  if (!err) return next()

  const esFalloDeParseo =
    err.type === "entity.parse.failed" ||
    (err instanceof SyntaxError && "body" in err)

  if (esFalloDeParseo) {
    return res.status(400).json({
      success: false,
      error: "El cuerpo de la petición no es JSON válido"
    })
  }

  if (err.type === "entity.too.large") {
    return res.status(413).json({
      success: false,
      error: "El cuerpo de la petición es demasiado grande"
    })
  }

  return next(err)
}
