import mongoose from "mongoose"
import bcrypt from "bcryptjs"

const userSchema = new mongoose.Schema(
  {
    username: {
      type: String,
      required: true,
      unique: true,
      trim: true
    },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true
    },
    // Un invitado no tiene contraseña porque nunca vuelve a autenticarse: recibe
    // su token en el mismo acto de creación. La cuenta sin hash es inalcanzable
    // desde /auth/login, que la rechaza explícitamente.
    password: {
      type: String,
      required: function () { return !this.isGuest }
    },
    resetPasswordToken: {
      type: String,
      default: null
    },
    resetPasswordExpires: {
      type: Date,
      default: null
    },
    isVerified: {
      type: Boolean,
      default: false
    },
    verificationToken: {
      type: String,
      default: null
    },
    isGuest: {
      type: Boolean,
      default: false
    },
    // Sólo lo llevan los invitados. Un usuario registrado lo deja en null y el
    // TTL lo ignora: Mongo sólo vence documentos donde el campo ES una fecha.
    expiresAt: {
      type: Date,
      default: null
    }
  },
  {
    timestamps: true,
    versionKey: false
  }
)

// TTL: Mongo borra el documento cuando `expiresAt` queda en el pasado. Es lo que
// evita que las pruebas anónimas se acumulen en la base para siempre.
userSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 })

const User = mongoose.model("User", userSchema)

export { User }
