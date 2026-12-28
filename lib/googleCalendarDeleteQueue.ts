import {
  conReintentoGoogle,
  demoraReintentoMinutos,
  verificarYBorrarEventosDeClase,
} from "./googleCalendarDelete";

type Pendiente = {
  clase_id: string;
  google_calendar_event_id: string | null;
  generacion: string;
  estado: "pendiente" | "verificado" | "restaurada";
  intentos: number;
};

type SolicitarGoogle = (sufijo: string, opciones: RequestInit) => Promise<Response>;
const TABLA = "google_calendar_borrados_pendientes";

async function supabaseRest(
  authorization: string,
  tabla: string,
  parametros: Record<string, string>,
  opciones: RequestInit = {}
) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const clave = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !clave) throw new Error("Falta configuración de Supabase.");
  const respuesta = await fetch(url + "/rest/v1/" + tabla + "?" + new URLSearchParams(parametros), {
    ...opciones,
    headers: {
      Authorization: authorization,
      apikey: clave,
      "Content-Type": "application/json",
      ...(opciones.headers || {}),
    },
    cache: "no-store",
  });
  if (!respuesta.ok) throw new Error("No se pudo consultar o actualizar el borrado pendiente en Manager (HTTP " + respuesta.status + ").");
  return respuesta;
}

async function leerPendientes(
  authorization: string,
  parametros: Record<string, string>
): Promise<Pendiente[]> {
  const respuesta = await supabaseRest(authorization, TABLA, {
    select: "clase_id,google_calendar_event_id,generacion,estado,intentos",
    ...parametros,
  });
  const datos = await respuesta.json();
  if (!Array.isArray(datos)) throw new Error("Manager no devolvió una cola válida de borrados.");
  return datos;
}

async function actualizarPendiente(
  authorization: string,
  fila: Pendiente,
  campos: Record<string, unknown>
) {
  await supabaseRest(authorization, TABLA, {
    clase_id: "eq." + fila.clase_id,
    generacion: "eq." + fila.generacion,
    estado: "eq.pendiente",
  }, {
    method: "PATCH",
    body: JSON.stringify(campos),
  });
}

async function sigueBorrada(authorization: string, claseId: string) {
  const respuesta = await supabaseRest(authorization, "clases", {
    id: "eq." + claseId,
    select: "id",
    limit: "1",
  });
  const datos = await respuesta.json();
  if (!Array.isArray(datos)) throw new Error("No se pudo comprobar si la clase sigue borrada.");
  return datos.length === 0;
}

async function procesar(
  authorization: string,
  fila: Pendiente,
  obtenerSolicitarGoogle: () => Promise<SolicitarGoogle>
) {
  if (fila.estado !== "pendiente") {
    return { eliminado: false, verificado: fila.estado === "verificado", restaurada: fila.estado === "restaurada" };
  }
  try {
    const solicitarGoogle = await obtenerSolicitarGoogle();
    const resultado = await verificarYBorrarEventosDeClase(
      fila.clase_id, fila.google_calendar_event_id,
      (sufijo, opciones) => conReintentoGoogle(() => solicitarGoogle(sufijo, opciones)),
      () => sigueBorrada(authorization, fila.clase_id)
    );
    await actualizarPendiente(authorization, fila, {
      estado: resultado.restaurada ? "restaurada" : "verificado",
      resuelto_en: new Date().toISOString(),
      ultimo_error: null,
    });
    return { eliminado: resultado.eliminados > 0, verificado: !resultado.restaurada, restaurada: resultado.restaurada };
  } catch (error) {
    await actualizarPendiente(authorization, fila, {
      intentos: fila.intentos + 1,
      proximo_intento: new Date(Date.now() + demoraReintentoMinutos(fila.intentos) * 60_000).toISOString(),
      ultimo_error: (error instanceof Error ? error.message : "Error desconocido").slice(0, 300),
    });
    throw error;
  }
}

export async function procesarBorradoDeClase(
  authorization: string,
  claseId: string,
  obtenerSolicitarGoogle: () => Promise<SolicitarGoogle>
) {
  // La fuente de verdad es la fila creada por el RPC transaccional, no
  // el eventId recibido del navegador ni una solicitud de borrado arbitraria.
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(claseId)) {
    throw new Error("Identificador de clase no válido.");
  }
  const [fila] = await leerPendientes(authorization, { clase_id: "eq." + claseId, limit: "1" });
  if (!fila) throw new Error("No consta un borrado de esta clase en Manager; no se ha tocado Google Calendar.");
  if (fila.estado !== "pendiente") {
    return { eliminado: false, verificado: fila.estado === "verificado", restaurada: fila.estado === "restaurada" };
  }
  return procesar(authorization, fila, obtenerSolicitarGoogle);
}

export async function reintentarBorradosPendientes(
  authorization: string,
  obtenerSolicitarGoogle: () => Promise<SolicitarGoogle>
) {
  const filas = await leerPendientes(authorization, {
    estado: "eq.pendiente",
    proximo_intento: "lte." + new Date().toISOString(),
    order: "proximo_intento.asc,creado_en.asc",
    limit: "5",
  });
  if (filas.length) {
    let solicitar: Promise<SolicitarGoogle> | undefined;
    // Lote pequeño, con operaciones idempotentes: varios dispositivos
    // pueden reintentar la misma fila, pero solo se borran eventos comprobados.
    await Promise.allSettled(filas.map(fila => procesar(authorization, fila, () => (solicitar ??= obtenerSolicitarGoogle()))));
  }
  const respuesta = await supabaseRest(authorization, TABLA, {
    estado: "eq.pendiente",
    select: "clase_id",
  }, { method: "HEAD", headers: { Prefer: "count=exact", Range: "0-0" } });
  const total = Number(respuesta.headers.get("content-range")?.split("/").pop());
  if (!Number.isFinite(total)) throw new Error("No se pudo contar los borrados pendientes.");
  return { pendientes: total };
}
