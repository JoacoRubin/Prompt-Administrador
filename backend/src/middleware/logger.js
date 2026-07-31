import { sendEmail, getAdminEmail } from "../config/email.js"
import { errorEmailTemplate } from "../templates/email.js"

const getSafeRoute = req => {
  const routeTemplate = req.route?.path

  if (typeof routeTemplate === "string" && routeTemplate.length > 0) {
    return routeTemplate
  }

  return "<unmatched>"
}

const logger = (tokens, req, res) => {
  const status = Number(tokens.status(req, res))
  const responseTime = Number(tokens["response-time"](req, res))
  const logObject = {
    timestamp: tokens.date(req, res, "iso"),
    method: tokens.method(req, res),
    route: getSafeRoute(req),
    status: Number.isFinite(status) ? status : null,
    responseTime: Number.isFinite(responseTime) ? responseTime : null
  }

  if (status >= 500 && status < 600) {
    const adminEmail = getAdminEmail()

    if (adminEmail) {
      sendEmail({
        to: adminEmail,
        subject: "Error 5xx en API Tasks",
        html: errorEmailTemplate(logObject)
      }).catch(() => {
        console.error(JSON.stringify({
          timestamp: new Date().toISOString(),
          event: "error_alert_email_failed"
        }))
      })
    }
  }

  return JSON.stringify(logObject)
}

export { logger }
