import { useState, useEffect, useLayoutEffect, useCallback, useRef } from "react";
import { Link } from "react-router-dom";
import { CheckCircle, XCircle, Trash2, Edit2 } from "lucide-react";
import { apiCall, logout } from "../utils/auth";
import { useSpeechRecognition } from "../hooks/useSpeechRecognition";
import { useAsistenteDeVoz } from "../hooks/useAsistenteDeVoz";
import { PanelDeVoz } from "../components/voz/PanelDeVoz";
import {
  completeVoiceOperation,
  recordVoicePerformanceEvent
} from "../utils/voicePerformance";

// Ventana de deduplicación. Dos altas con el MISMO texto más cerca que esto se
// leen como un rebote (doble evento del reconocedor, doble submit del formulario)
// y no como la intención real de crear dos veces la misma tarea. Es una red de
// contención: la causa raíz de la duplicación por voz se corrige en el hook.
const DUPLICATE_WINDOW_MS = 2000;

export function Home() {
  const [tasks, setTasks] = useState([]);
  const [newTaskText, setNewTaskText] = useState("");
  const [editingTask, setEditingTask] = useState(null);
  const [showDeleteAllModal, setShowDeleteAllModal] = useState(false);
  const [hasMoreTasks, setHasMoreTasks] = useState(false);
  // Alta que el servidor rechazó, con el texto intacto para poder reintentarla.
  // Antes esto sólo se logueaba y la tarea se perdía en silencio (F1-019).
  const [failedTask, setFailedTask] = useState(null);
  // Altas en vuelo. Es un contador y no un booleano porque dos altas pueden
  // solaparse: con un booleano, la primera en volver apagaría el aviso de la
  // segunda, que sigue viajando.
  const [savingCount, setSavingCount] = useState(0);
  const pendingVoiceCommitsRef = useRef(new WeakMap());
  const pendingVoiceOperationsRef = useRef(new Set());
  const voiceInstrumentationMountedRef = useRef(true);
  const lastCreatedRef = useRef({ text: null, at: 0 });

  const addTask = useCallback(async (text, voiceOperation) => {
    const trimmed = text.trim();
    if (!trimmed) return;

    // La marca se escribe ANTES del await a propósito: si dos altas idénticas
    // entran casi juntas, la segunda tiene que ver la marca de la primera
    // aunque su POST todavía esté en vuelo.
    const now = Date.now();
    const last = lastCreatedRef.current;
    if (last.text === trimmed && now - last.at < DUPLICATE_WINDOW_MS) {
      if (voiceOperation) completeVoiceOperation(voiceOperation, 'aborted');
      return;
    }
    lastCreatedRef.current = { text: trimmed, at: now };

    if (voiceOperation) {
      pendingVoiceOperationsRef.current.add(voiceOperation);
      recordVoicePerformanceEvent(voiceOperation, 'tasks_post_started');
    }

    setSavingCount((n) => n + 1);

    try {
      const newTask = await apiCall('/tasks', {
        method: 'POST',
        body: JSON.stringify({ text: trimmed })
      });

      if (voiceOperation) {
        recordVoicePerformanceEvent(
          voiceOperation,
          'tasks_post_finished'
        );

        const canCorrelateCommit = newTask !== null &&
          (typeof newTask === 'object' || typeof newTask === 'function');

        if (voiceInstrumentationMountedRef.current && canCorrelateCommit) {
          pendingVoiceCommitsRef.current.set(newTask, voiceOperation);
        } else {
          pendingVoiceOperationsRef.current.delete(voiceOperation);
          completeVoiceOperation(
            voiceOperation,
            voiceInstrumentationMountedRef.current ? 'error' : 'aborted'
          );
        }
      }

      setTasks((prev) => [...prev, newTask]);
      setNewTaskText("");
      setFailedTask(null);
    } catch (error) {
      if (voiceOperation) {
        recordVoicePerformanceEvent(
          voiceOperation,
          'tasks_post_finished',
          'error'
        );
        pendingVoiceOperationsRef.current.delete(voiceOperation);
        completeVoiceOperation(voiceOperation, 'error');
      }
      // La marca de deduplicación se escribió ANTES del await, así que sigue
      // puesta aunque el alta haya fracasado. Si no se borra, el reintento
      // inmediato del mismo texto cae dentro de la ventana y se descarta en
      // silencio: el usuario apretaría "Reintentar" y no pasaría nada.
      lastCreatedRef.current = { text: null, at: 0 };
      setFailedTask({ text: trimmed, message: error.message });
      console.error("Error al crear tarea:", error.message);
    } finally {
      setSavingCount((n) => n - 1);
    }
  }, []);

  const retryFailedTask = useCallback(() => {
    if (!failedTask) return;
    const { text } = failedTask;
    setFailedTask(null);
    addTask(text);
  }, [failedTask, addTask]);

  // Los dos motores conviven a propósito: la diferencia entre DICTAR y
  // CONVERSAR solo se entiende comparándolos. "Completá la de la reunión" con
  // el dictado crea una tarea llamada así; con el asistente, pregunta cuál.
  // Además el asistente depende de un servicio que puede no estar levantado,
  // y con el dictado como alternativa la app sigue siendo usable igual.
  const [motorDeVoz, setMotorDeVoz] = useState('navegador');

  const dictado = useSpeechRecognition({
    onResult: addTask,
    lang: 'es-AR'
  });

  // El asistente ya ejecutó la operación contra el backend por su cuenta: acá
  // solo hay que releer la lista. Volver a crear la tarea la duplicaría.
  const alTerminarTurno = useCallback((turno) => {
    if (turno.se_ejecuto) fetchingTasks();
  }, []);

  const asistente = useAsistenteDeVoz({
    onTurno: alTerminarTurno,
    hilo: 'web'
  });

  const voz = motorDeVoz === 'asistente' ? asistente : dictado;
  const {
    isListening,
    isSupported: isVoiceSupported,
    error: voiceError,
    clearError: clearVoiceError,
    toggle
  } = voz;

  const fetchingTasks = async () => {
    try {
      const data = await apiCall('/tasks');
      setTasks(data.data || data || []);
      // El servidor acota la respuesta: si truncó, el usuario tiene que saberlo
      // en vez de creer que esas son todas sus tareas.
      setHasMoreTasks(Boolean(data?.pageInfo?.hasMore));
    } catch (error) {
      console.error("Error al obtener tareas:", error.message);
    }
  };

  useEffect(() => {
    fetchingTasks();
  }, []);

  useEffect(() => {
    // El Set se crea una sola vez y nunca se reasigna, así que capturarlo acá
    // es equivalente a leer la ref en el cleanup y no arrastra la advertencia.
    const pendingVoiceOperations = pendingVoiceOperationsRef.current;
    voiceInstrumentationMountedRef.current = true;

    return () => {
      voiceInstrumentationMountedRef.current = false;
      for (const voiceOperation of pendingVoiceOperations) {
        completeVoiceOperation(voiceOperation, 'aborted');
      }
      pendingVoiceOperations.clear();
      pendingVoiceCommitsRef.current = new WeakMap();
    };
  }, []);

  useLayoutEffect(() => {
    for (const task of tasks) {
      const voiceOperation = pendingVoiceCommitsRef.current.get(task);
      if (!voiceOperation) continue;

      recordVoicePerformanceEvent(voiceOperation, 'ui_task_committed');
      completeVoiceOperation(voiceOperation, 'ok');
      pendingVoiceCommitsRef.current.delete(task);
      pendingVoiceOperationsRef.current.delete(voiceOperation);
    }
  }, [tasks]);

  const handleAddTask = (e) => {
    e.preventDefault();
    addTask(newTaskText);
  };

  const toggleTask = async (id, currentDone) => {
    try {
      const updatedTask = await apiCall(`/tasks/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ done: !currentDone })
      });
      setTasks((prev) =>
        prev.map((task) => (task._id === id ? updatedTask : task))
      );
    } catch (error) {
      console.error("Error al actualizar tarea:", error.message);
    }
  };

  const deleteTask = async (id) => {
    try {
      await apiCall(`/tasks/${id}`, { method: 'DELETE' });
      setTasks((prev) => prev.filter((task) => task._id !== id));
    } catch (error) {
      console.error("Error al eliminar tarea:", error.message);
    }
  };

  const deleteAllTasks = async () => {
    const targetIds = tasks.map((task) => task._id);
    const results = await Promise.allSettled(
      targetIds.map((id) => apiCall(`/tasks/${id}`, { method: 'DELETE' }))
    );
    const deletedIds = new Set(
      results.flatMap((result, index) =>
        result.status === 'fulfilled' ? [targetIds[index]] : []
      )
    );
    const failedCount = results.length - deletedIds.size;

    setTasks((prev) => prev.filter((task) => !deletedIds.has(task._id)));
    setShowDeleteAllModal(false);

    if (failedCount > 0) {
      console.error(`Fallaron ${failedCount} solicitudes de borrado de tareas.`);
      window.alert(
        `No se pudieron eliminar ${failedCount} de ${targetIds.length} tareas. Las tareas no eliminadas siguen visibles.`
      );
    }
  };

  const updateTask = async (id, newText) => {
    try {
      const updatedTask = await apiCall(`/tasks/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ text: newText })
      });
      setTasks((prev) =>
        prev.map((task) => (task._id === id ? updatedTask : task))
      );
      setEditingTask(null);
    } catch (error) {
      console.error("Error al actualizar tarea:", error.message);
    }
  };

  return (
    <div className="home-page">
      <header className="header">
        <nav className="nav">
          <Link to="/tutorial" className="nav-link">¿Cómo se usa?</Link>
          <Link to="/mis-tareas" className="nav-link">Mis tareas</Link>
          <Link to="/dashboard" className="nav-link">Dashboard</Link>
        </nav>
        <button onClick={logout} className="btn btn-secondary">
          Cerrar sesión
        </button>
      </header>
      
      <div className="home-header">
        <h1 className="home-title">🎯 Mis Tareas</h1>
        <p className="home-subtitle">Gestiona tus tareas de forma inteligente con voz o texto</p>
      </div>

      <div className="home-container">
        <div>
          <div className="input-section">
            <form onSubmit={handleAddTask} className="input-group">
              <input
                type="text"
                className="task-input"
                placeholder="Escribe una nueva tarea o usa el micrófono..."
                value={newTaskText}
                onChange={(e) => setNewTaskText(e.target.value)}
              />
              <button type="submit" className="btn-add">
                Agregar
              </button>
            </form>
          </div>

          {/* Un botón que no hace nada no explica nada: sin soporte se
              deshabilita y se dice por qué, en vez de dejar al usuario
              apretando (F1-020). El panel mantiene ese criterio para los dos
              motores. */}
          <PanelDeVoz
            motor={motorDeVoz}
            onCambiarMotor={setMotorDeVoz}
            escuchando={isListening}
            procesando={Boolean(asistente.procesando && motorDeVoz === 'asistente')}
            soportado={isVoiceSupported}
            onToggle={toggle}
            turno={asistente.ultimoTurno}
          />

          {savingCount > 0 && (
            <p className="saving-notice" role="status">
              Guardando tarea…
            </p>
          )}

          {/* Los dos avisos son independientes y pueden coexistir: un fallo de
              micrófono y un alta rechazada son problemas distintos. Por eso cada
              uno lleva su propio nombre accesible, y no quedan indistinguibles
              para quien usa lector de pantalla ni para los tests. */}
          {voiceError && (
            <div className="alert alert-warning" role="alert" aria-label="Aviso de dictado">
              <p className="alert-text">{voiceError.message}</p>
              <button
                type="button"
                onClick={clearVoiceError}
                className="alert-action alert-action-ghost"
                aria-label="Cerrar aviso"
              >
                Cerrar
              </button>
            </div>
          )}

          {failedTask && (
            <div className="alert alert-error" role="alert" aria-label="Aviso de tarea no guardada">
              <p className="alert-text">
                No se pudo guardar «{failedTask.text}». {failedTask.message}
              </p>
              <div className="alert-actions">
                <button
                  type="button"
                  onClick={retryFailedTask}
                  className="alert-action"
                >
                  Reintentar
                </button>
                <button
                  type="button"
                  onClick={() => setFailedTask(null)}
                  className="alert-action alert-action-ghost"
                >
                  Descartar
                </button>
              </div>
            </div>
          )}

          <div className="tasks-section">
          {hasMoreTasks && (
            <p className="tasks-truncated-notice">
              Mostrando las {tasks.length} tareas más recientes. Tenés más tareas
              guardadas que todavía no se muestran acá.
            </p>
          )}
          <div className="tasks-header">
            <h2 className="tasks-title">Tareas ({tasks.length})</h2>
            {tasks.length > 0 && (
              <button 
                onClick={() => setShowDeleteAllModal(true)} 
                className="btn-delete-all"
              >
                Eliminar Todas
              </button>
            )}
          </div>

          {tasks.length === 0 ? (
            <div className="no-tasks">
              <div className="no-tasks-icon">📝</div>
              <p className="no-tasks-text">No hay tareas aún. ¡Agrega una!</p>
            </div>
          ) : (
            <div className="tasks-list">
              {tasks.map((task) => (
                <div key={task._id} className={`task-card ${task.done ? 'completed' : ''}`}>
                  <div className="task-content">
                    <div className="task-info">
                      {editingTask === task._id ? (
                        <input
                          type="text"
                          defaultValue={task.text}
                          onBlur={(e) => updateTask(task._id, e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') updateTask(task._id, e.target.value);
                            if (e.key === 'Escape') setEditingTask(null);
                          }}
                          autoFocus
                          className="task-input"
                        />
                      ) : (
                        <>
                          <p className={`task-text ${task.done ? 'completed' : ''}`}>
                            {task.text}
                          </p>
                          <p className="task-date">
                            {new Date(task.createdAt).toLocaleDateString('es-AR', {
                              day: 'numeric',
                              month: 'long',
                              year: 'numeric',
                              hour: '2-digit',
                              minute: '2-digit'
                            })}
                          </p>
                        </>
                      )}
                    </div>
                    <div className="task-actions">
                      <button
                        onClick={() => toggleTask(task._id, task.done)}
                        className="btn-task btn-complete"
                        title={task.done ? "Marcar como pendiente" : "Marcar como completada"}
                      >
                        {task.done ? <XCircle size={20} /> : <CheckCircle size={20} />}
                      </button>
                      <button
                        onClick={() => setEditingTask(task._id)}
                        className="btn-task btn-edit"
                        title="Editar tarea"
                      >
                        <Edit2 size={20} />
                      </button>
                      <button
                        onClick={() => deleteTask(task._id)}
                        className="btn-task btn-delete"
                        title="Eliminar tarea"
                      >
                        <Trash2 size={20} />
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
          </div>
        </div>
      </div>

      {showDeleteAllModal && (
        <div className="modal-overlay" onClick={() => setShowDeleteAllModal(false)}>
          <div className="modal-content" onClick={(e) => e.stopPropagation()}>
            <h3 className="modal-title">⚠️ Confirmar eliminación</h3>
            <p className="modal-text">
              ¿Estás seguro que deseas eliminar todas las tareas? Esta acción no se puede deshacer.
            </p>
            <div className="modal-actions">
              <button
                onClick={() => setShowDeleteAllModal(false)}
                className="modal-button modal-button-cancel"
              >
                Cancelar
              </button>
              <button
                onClick={deleteAllTasks}
                className="modal-button modal-button-confirm"
              >
                Eliminar Todas
              </button>
            </div>
          </div>
        </div>
      )}

      <footer className="footer">
        <p>© 2026 JrubinsteinApp – Administrador de Tareas por Voz</p>
      </footer>
    </div>
  );
}
