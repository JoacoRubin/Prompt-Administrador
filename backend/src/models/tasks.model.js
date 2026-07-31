// definir contrato en tanto backend con base de datos

import mongoose from 'mongoose'

const taskSchema = new mongoose.Schema({
  text: { type: String, required: true, },
  userId: { type: mongoose.Schema.Types.ObjectId, required: true },
  done: { type: Boolean, default: false }
},
  {
    versionKey: false,
    timestamps: true
  });

// Compuesto: sirve el filtro por userId y además entrega el orden de createdAt,
// evitando la etapa SORT en memoria. El prefijo { userId: 1 } queda cubierto.
taskSchema.index({ userId: 1, createdAt: -1 });

const Task = mongoose.model('Task', taskSchema);

export { Task }