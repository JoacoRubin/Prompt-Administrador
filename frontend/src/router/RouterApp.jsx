import { lazy, Suspense } from "react";
import { BrowserRouter as Router, Routes, Route } from "react-router-dom";
import { AuthPage } from "../pages/AuthPage";
import { ProtectedRoute } from "../components/auth/ProtectedRoute";

// F3-005: antes todo viajaba en un único bundle de 254 kB, así que quien abría
// la pantalla de login se bajaba también el dashboard, el tutorial y todo el
// pipeline de voz sin llegar a usarlos.
//
// `AuthPage` queda estática a propósito: es la pantalla de entrada, y hacerla
// perezosa sólo agregaría un salto visible en la primera carga, que es
// justamente la que hay que cuidar. El resto se baja recién al navegar.
const Home = lazy(() => import("../pages/Home").then((m) => ({ default: m.Home })));
const Tutorial = lazy(() => import("../pages/Tutorial").then((m) => ({ default: m.Tutorial })));
const Dashboard = lazy(() => import("../pages/Dashboard").then((m) => ({ default: m.Dashboard })));
const ForgotPassword = lazy(() => import("../pages/ForgotPassword"));
const ResetPassword = lazy(() => import("../pages/ResetPassword"));
const VerifyEmail = lazy(() => import("../pages/VerifyEmail"));

// Neutro y sin texto: en una red normal aparece por milisegundos, y un cartel
// de "Cargando…" parpadeando molesta más de lo que informa.
const CargandoPantalla = () => (
  <div className="route-loading" role="status" aria-label="Cargando" />
);

export function RouterApp() {
  return (
    <Router>
      <Suspense fallback={<CargandoPantalla />}>
        <Routes>
          <Route path="/" element={<AuthPage />} />
          <Route path="/auth" element={<AuthPage />} />
          <Route path="/forgot-password" element={<ForgotPassword />} />
          <Route path="/reset-password/:token" element={<ResetPassword />} />
          <Route path="/verify-email/:token" element={<VerifyEmail />} />
          <Route path="/mis-tareas"
            element={
              <ProtectedRoute>
                <Home />
              </ProtectedRoute>}
          />
          <Route path="/tutorial" element={<Tutorial />} />
          <Route path="/dashboard" element={<Dashboard />} />
        </Routes>
      </Suspense>
    </Router>
  );
}
