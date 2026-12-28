// Borrado seguro de las citas que pertenecen exactamente a una clase de Manager.
// No se usa un título, una fecha ni un eventId sin verificar su propiedad privada.
type Evento = {
  id?: string;
  status?: string;
  recurringEventId?: string;
  recurrence?: string[];
  extendedProperties?: { private?: Record<string, string> };
};

type Solicitar = (sufijo: string, opciones: RequestInit) => Promise<Response>;
type Comprobar = () => Promise<boolean>;
const PROP_CLASE = "espacioPadelManagerClaseId";

function propietario(evento: Evento) {
  return evento.extendedProperties?.private?.[PROP_CLASE];
}

function validarEventoIndividual(evento: Evento) {
  if (evento.recurringEventId || evento.recurrence?.length) {
    throw new Error("Se encontró un evento recurrente. No se puede borrar automáticamente.");
  }
}

export async function localizarEventosDeClase(
  claseId: string,
  solicitar: Solicitar
): Promise<Set<string>> {
  const ids = new Set<string>();
  const paginas = new Set<string>();
  let token: string | undefined;
  do {
    const parametros = new URLSearchParams({
      privateExtendedProperty: PROP_CLASE + "=" + claseId,
      showDeleted: "false",
      singleEvents: "false",
      maxResults: "250",
    });
    if (token) parametros.set("pageToken", token);
    const respuesta = await solicitar("?" + parametros.toString(), { method: "GET" });
    if (!respuesta.ok) throw new Error("No se pudo buscar la clase en Google Calendar (HTTP " + respuesta.status + ").");
    const datos = await respuesta.json();
    if (!Array.isArray(datos?.items)) {
      throw new Error("Google Calendar no devolvió una lista de eventos válida.");
    }
    for (const evento of datos.items as Evento[]) {
      if (evento.status === "cancelled") continue;
      if (!evento.id || propietario(evento) !== claseId) {
        throw new Error("Google Calendar devolvió un evento sin identidad de clase comprobable.");
      }
      validarEventoIndividual(evento);
      ids.add(evento.id);
    }
    token = datos.nextPageToken || undefined;
    if (token) {
      if (paginas.has(token)) throw new Error("Google Calendar repitió una página de eventos.");
      paginas.add(token);
    }
  } while (token);
  return ids;
}

async function leerEvento(
  eventId: string,
  solicitar: Solicitar
): Promise<Evento | null> {
  const respuesta = await solicitar("/" + encodeURIComponent(eventId), { method: "GET" });
  if (respuesta.status === 404 || respuesta.status === 410) return null;
  if (!respuesta.ok) throw new Error("No se pudo comprobar el evento guardado (HTTP " + respuesta.status + ").");
  const evento = (await respuesta.json()) as Evento;
  if (!evento || evento.id !== eventId) throw new Error("Google Calendar devolvió un identificador de evento inesperado.");
  return evento.status === "cancelled" ? null : evento;
}

export async function verificarYBorrarEventosDeClase(
  claseId: string,
  eventIdGuardado: string | null | undefined,
  solicitar: Solicitar,
  sigueBorrada: Comprobar
): Promise<{ eliminados: number; restaurada: boolean }> {
  if (!(await sigueBorrada())) return { eliminados: 0, restaurada: true };

  // Siempre localizar por la propiedad privada, incluso con un ID guardado.
  // Permite recuperar IDs ausentes/obsoletos y detectar eventos duplicados.
  const ids = await localizarEventosDeClase(claseId, solicitar);
  if (eventIdGuardado) {
    const guardado = await leerEvento(eventIdGuardado, solicitar);
    if (guardado && propietario(guardado) === claseId) {
      validarEventoIndividual(guardado);
      ids.add(eventIdGuardado);
    } else if (guardado && !propietario(guardado)) {
      // Un evento sin la propiedad privada no puede identificarse con seguridad.
      // No confirmar el borrado aunque la búsqueda por propiedad no lo encuentre.
      throw new Error("El evento guardado no tiene identificador de clase; necesita revisión.");
    }
    // Si pertenece expresamente a otra clase, el ID estaba obsoleto; no se toca.
  }

  let eliminados = 0;
  for (const id of ids) {
    if (!(await sigueBorrada())) return { eliminados, restaurada: true };
    const actual = await leerEvento(id, solicitar);
    if (!actual) continue;
    if (propietario(actual) !== claseId) {
      throw new Error("El evento cambió de propietario antes de borrarse; no se ha tocado.");
    }
    validarEventoIndividual(actual);
    const respuesta = await solicitar("/" + encodeURIComponent(id) + "?sendUpdates=none", {
      method: "DELETE",
    });
    if (respuesta.status === 404 || respuesta.status === 410) continue;
    if (!respuesta.ok) throw new Error("Google Calendar no pudo borrar el evento (HTTP " + respuesta.status + ").");
    eliminados++;
  }

  // Un 404/410 aislado no demuestra que la clase no tenga otros eventos.
  if ((await localizarEventosDeClase(claseId, solicitar)).size > 0) {
    throw new Error("Google Calendar todavía conserva eventos de esta clase.");
  }
  for (const id of ids) {
    const evento = await leerEvento(id, solicitar);
    if (evento && propietario(evento) === claseId) {
      throw new Error("Google Calendar todavía devuelve el evento borrado.");
    }
  }
  if (!(await sigueBorrada())) return { eliminados, restaurada: true };
  return { eliminados, restaurada: false };
}

const esperar = (ms: number) => new Promise<void>((resolver) => setTimeout(resolver, ms));

export async function conReintentoGoogle(
  solicitar: () => Promise<Response>,
  pausa: (ms: number) => Promise<void> = esperar
): Promise<Response> {
  for (let intento = 0; ; intento++) {
    try {
      const respuesta = await solicitar();
      if (intento >= 2 || !(respuesta.status === 408 || respuesta.status === 429 || respuesta.status >= 500)) {
        return respuesta;
      }
    } catch (error) {
      if (intento >= 2) throw error;
    }
    await pausa(250 * 2 ** intento);
  }
}

export function demoraReintentoMinutos(intentos: number) {
  return Math.min(60, 2 ** Math.min(Math.max(0, intentos), 6));
}
