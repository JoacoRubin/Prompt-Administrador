import { Router } from "express"
import { login, register, createGuest, forgotPassword, resetPassword, verifyEmail } from "../controllers/authController.js"

const authRouter = Router()

authRouter.post("/register", register)
authRouter.post("/login", login)
authRouter.post("/guest", createGuest)
authRouter.get("/verify-email/:token", verifyEmail)
authRouter.post("/forgot-password", forgotPassword)
authRouter.post("/reset-password", resetPassword)

export { authRouter }