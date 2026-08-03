// definir contrato en tanto backend con base de datos

import mongoose from 'mongoose'

const taskSchema = new mongoose.Schema({
  // `trim` normaliza en un solo lugar, y el validador rechaza lo que queda
  // vacío después de recortar: "   " no es una tarea, es basura con forma de
  // tarea. El `required` solo no alcanzaba porque la cadena no está vacía (F1-006).
  text: {
    type: String,
    required: true,
    trim: true,
    validate: {
      validator: (valor) => typeof valor === 'string' && valor.trim().length > 0,
      message: 'El texto de la tarea no puede estar vacío'
    }
  },
  userId: { type: mongoose.Schema.Types.ObjectId, required: true },
  done: { type: Boolean, default: false },
  // Copia del vencimiento del invitado dueño de la tarea. El TTL de Mongo NO
  // cascadea: si sólo venciera el User, estas tareas quedarían huérfanas para
  // siempre. Las de un usuario registrado quedan en null y no vencen nunca.
  expiresAt: { type: Date, default: null }
},
  {
    versionKey: false,
    timestamps: true
  });

// Compuesto: sirve el filtro por userId y además entrega el orden de createdAt,
// evitando la etapa SORT en memoria. El prefijo { userId: 1 } queda cubierto.
taskSchema.index({ userId: 1, createdAt: -1 });

taskSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const Task = mongoose.model('Task', taskSchema);

export { Task }