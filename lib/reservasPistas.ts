import { gastoPistaClase } from "./economia";

export type ReservaPista = {
  id: string;
  fecha: string;
  hora_inicio: string;
  duracion_minutos: number;
  estado: string;
  coste_pista: number | string | null;
  coste_pista_cancelacion?: number | string | null;
  ubicacion_id: string | null;
  ubicaciones: { nombre: string } | null;
  pista_nombre?: string | null;
  concepto_clase?: string | null;
  nombre_grupo_libre?: string | null;
};

export type TotalesReservas = {
  cantidad: number;
  canceladas: number;
  minutos: number;
  registrado: number;
  previsto: number;
  total: number;
};

export type DiaReservas = TotalesReservas & { fecha: string; reservas: ReservaPista[] };
export type ClubReservas = TotalesReservas & { clave: string; nombre: string; dias: DiaReservas[] };

export function claveClub(reserva: ReservaPista) {
  return reserva.ubicacion_id || `nombre:${reserva.pista_nombre?.trim() || "Sin ubicación"}`;
}

export function estadoReserva(reserva: ReservaPista) {
  if (reserva.estado === "realizada") return "Realizada";
  if (reserva.estado === "cancelada") {
    if (reserva.coste_pista_cancelacion == null) return "Cancelada · coste sin registrar";
    return gastoPistaClase(reserva) > 0 ? "Cancelada · con coste" : "Cancelada · sin coste";
  }
  return "Prevista";
}

export function sumarReservas(reservas: readonly ReservaPista[]): TotalesReservas {
  let registrado = 0;
  let previsto = 0;
  let minutos = 0;
  let canceladas = 0;
  for (const reserva of reservas) {
    const coste = gastoPistaClase(reserva);
    const centimos = Number.isFinite(coste) ? Math.round(coste * 100) : 0;
    if (reserva.estado === "realizada" || reserva.estado === "cancelada") registrado += centimos;
    else previsto += centimos;
    if (reserva.estado === "cancelada") canceladas++;
    else minutos += Number(reserva.duracion_minutos || 0);
  }
  return { cantidad: reservas.length, canceladas, minutos,
    registrado: registrado / 100, previsto: previsto / 100, total: (registrado + previsto) / 100 };
}

export function agruparReservas(reservas: readonly ReservaPista[]): ClubReservas[] {
  const clubes = new Map<string, ReservaPista[]>();
  for (const reserva of reservas) {
    const clave = claveClub(reserva);
    const grupo = clubes.get(clave) || [];
    grupo.push(reserva);
    clubes.set(clave, grupo);
  }
  return Array.from(clubes, ([clave, grupo]) => {
    const porDia = new Map<string, ReservaPista[]>();
    for (const reserva of grupo) {
      const dia = porDia.get(reserva.fecha) || [];
      dia.push(reserva);
      porDia.set(reserva.fecha, dia);
    }
    return {
      clave, nombre: grupo[0].ubicaciones?.nombre || grupo[0].pista_nombre?.trim() || "Sin ubicación",
      ...sumarReservas(grupo),
      dias: Array.from(porDia, ([fecha, registros]) => ({
        fecha, ...sumarReservas(registros),
        reservas: [...registros].sort((a, b) => a.hora_inicio.localeCompare(b.hora_inicio) || a.id.localeCompare(b.id)),
      })).sort((a, b) => a.fecha.localeCompare(b.fecha)),
    };
  }).sort((a, b) => a.nombre.localeCompare(b.nombre, "es") || a.clave.localeCompare(b.clave));
}

export function formatearDuracion(minutos: number) {
  const horas = Math.floor(minutos / 60);
  const resto = minutos % 60;
  return `${horas} h${resto ? ` ${resto} min` : ""}`;
}

export function fechasMes(mes: string) {
  const [anio, numero] = mes.split("-").map(Number);
  return { desde: `${mes}-01`, hasta: `${mes}-${new Date(anio, numero, 0).getDate()}` };
}

export function fechaLocalMadrid() {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Madrid" }).format(new Date());
}
