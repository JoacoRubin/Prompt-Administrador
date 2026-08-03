// controllers/tasksController.js
import { Types } from "mongoose"
import { Task } from "../models/tasks.model.js"

// Sin tope, esta ruta devuelve la colección entera del usuario: a 250.000 tareas
// son 47 MB y ~4,4 s de proceso ocupado, que en Node bloquean a todos los demás.
// El tope es del servidor y no negociable por el cliente.
const MAX_TASKS_LIMIT = 500
const DEFAULT_TASKS_LIMIT = 200

const getAllTasks = async (req, res) => {
  try {
    const requested = Number.parseInt(req.query.limit, 10)
    const limit = Number.isInteger(requested) && requested > 0
      ? Math.min(requested, MAX_TASKS_LIMIT)
      : DEFAULT_TASKS_LIMIT

    // Se pide uno de más para saber si quedan tareas sin contar la colección.
    const found = await Task.find({ userId: req.user.id })
      .sort({ createdAt: -1 })
      .limit(limit + 1)
      .lean()

    const hasMore = found.length > limit
    const tasks = hasMore ? found.slice(0, limit) : found

    res.json({ success: true, data: tasks, pageInfo: { limit, hasMore } })
  } catch (e) {
    res.status(500).json({ success: false, error: e.message })
  }
}

const getTask = async (req, res) => {
  try {
    const { id } = req.params

    if (!Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        error: "ID inválido"
      })
    }

    // Buscar tarea del usuario logueado
    const foundTask = await Task.findOne({ _id: id, userId: req.user.id })

    if (!foundTask) {
      return res.status(404).json({ success: false, error: "Tarea no encontrada" })
    }

    res.json(foundTask)
  } catch (e) {
    res.status(500).json({ success: false, error: e.message })
  }
}

const addNewTask = async (req, res) => {
  try {
    const { text } = req.body

    // No alcanza con `!text`: "   " es una cadena con valor de verdad y pasaba
    // derecho. Se exige string con contenido real después de recortar (F1-006).
    if (typeof text !== "string" || text.trim().length === 0) {
      return res.status(400).json({ success: false, error: "Error en la petición, data invalida" })
    }

    // Asociar tarea al usuario logueado. Si es invitado, la tarea hereda el
    // vencimiento de su cuenta: el TTL de Mongo no cascadea, así que sin esto
    // las tareas sobrevivirían al usuario que las creó.
    const newTask = new Task({
      text,
      userId: req.user.id,
      expiresAt: req.user.guestExpiresAt ?? null
    })
    const savedTask = await newTask.save()
    res.status(201).json(savedTask)
  } catch (e) {
    res.status(500).json({ success: false, error: e.message })
  }
}

const updateTask = async (req, res) => {
  try {
    const { id } = req.params
    const { done, text } = req.body

    if (!Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        error: "ID inválido"
      })
    }

    // Validar que al menos uno de los campos esté presente
    if (done === undefined && text === undefined) {
      return res.status(400).json({ success: false, error: "Debe proporcionar done o text" })
    }

    // Validar done si está presente
    if (done !== undefined && typeof done !== "boolean") {
      return res.status(400).json({ success: false, error: "Error, done debe ser booleano" })
    }

    // Mismo criterio que el alta: un texto que queda vacío al recortar no es
    // una edición válida (F1-006).
    if (text !== undefined && (typeof text !== "string" || text.trim().length === 0)) {
      return res.status(400).json({ success: false, error: "Error, text debe ser un texto no vacío" })
    }

    // Construir el objeto de actualización
    const updateData = {}
    if (done !== undefined) updateData.done = done
    if (text !== undefined) updateData.text = text

    // Actualizar solo si la tarea pertenece al usuario.
    // `runValidators` no es opcional: sin él, findOneAndUpdate escribe saltándose
    // el schema y la base termina con documentos que el propio modelo declara
    // imposibles (F1-006).
    const updatedTask = await Task.findOneAndUpdate(
      { _id: id, userId: req.user.id },
      updateData,
      { new: true, runValidators: true }
    )

    if (!updatedTask) {
      return res.status(404).json({ success: false, error: "Tarea no encontrada" })
    }

    res.json(updatedTask)
  } catch (e) {
    res.status(500).json({ success: false, error: e.message })
  }
}

const deleteTask = async (req, res) => {
  try {
    const { id } = req.params

    if (!Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        error: "ID inválido"
      })
    }

    // Eliminar solo si la tarea pertenece al usuario
    const deletedTask = await Task.findOneAndDelete({ _id: id, userId: req.user.id })

    if (!deletedTask) {
      return res.status(404).json({ success: false, error: "Tarea no encontrada" })
    }

    res.json({ success: true, data: { id: deletedTask._id } })
  } catch (e) {
    res.status(500).json({ success: false, error: e.message })
  }
}

export { getAllTasks, getTask, addNewTask, updateTask, deleteTask }
