import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import type { jsPDF } from "jspdf";
import { crearPdfIQL, type DatosPdfIQL } from "../components/informes/generarPdfIQL";
import { crearPdfEconomico, type DatosPdfEconomico } from "../components/informes/generarPdfEconomico";
import type { Clase } from "../components/informes/tipos";
import {
  calcularEconomiaClase,
  esClaseConMovimiento,
  esClaseEconomica,
  recalcularImportesBonos,
  type BonoEconomico,
} from "./economia";

/** Datos de la misma consulta de clases y bonos de app/informes/page.tsx. */
export type EntradaInformesMensuales = {
  mes: string;
  clases: readonly (Clase & { facturable?: boolean | null; cobrada?: boolean | null; ingreso_extra?: number | null })[];
  bonos: readonly BonoEconomico[];
};

/** Reproduce el cálculo de las exportaciones actuales IQL (modelo actual) y Mensual.
 * No incluye pendientes, estadísticas ni meses diferentes, que no usa ningún PDF.
 * Se filtra por mes y se reproduce orden de fecha/hora de la consulta del navegador.
 */
export function calcularDatosInformesMensuales({ mes, clases, bonos }: EntradaInformesMensuales) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(mes)) {
    throw new Error("Mes no válido (AAAA-MM)");
  }
  const clasesMes = clases
    .filter((clase) => clase.fecha.startsWith(`${mes}-`))
    .sort((a, b) => a.fecha.localeCompare(b.fecha) || a.hora_inicio.localeCompare(b.hora_inicio))
    .map((clase) => recalcularImportesBonos(clase, bonos));
  const clasesEconomicas = clasesMes.filter(esClaseEconomica);
  const clasesConMovimiento = clasesMes.filter(esClaseConMovimiento);
  const clasesIQL = clasesConMovimiento.filter((clase) => clase.ubicaciones?.es_club_referencia === true);
  const clasesParaClub = clasesIQL.filter((clase) => clase.tipo === "club" && esClaseEconomica(clase));
  const clasesPropiasIQL = clasesIQL.filter((clase) => clase.tipo !== "club" || calcularEconomiaClase(clase).pistasPagadasClub > 0);
  const totalClub = clasesParaClub.reduce((total, clase) => total + calcularEconomiaClase(clase).clubGenerado, 0);
  const totalAlquiler = clasesPropiasIQL.reduce((total, clase) => total + calcularEconomiaClase(clase).gastoPista, 0);
  const saldoIQL = totalClub - totalAlquiler;
  const horasRealizadas = (lista: readonly Clase[]) => lista
    .filter((clase) => clase.estado === "realizada")
    .reduce((total, clase) => total + Number(clase.duracion_minutos || 0), 0) / 60;
  const totalHorasClub = horasRealizadas(clasesParaClub);
  const totalHorasPropias = horasRealizadas(clasesPropiasIQL);
  const totalIngresos = clasesEconomicas.reduce((total, clase) => total + calcularEconomiaClase(clase).ingresos, 0);
  const totalGastos = clasesConMovimiento.reduce((total, clase) => total + calcularEconomiaClase(clase).gasto, 0);
  const gastosPista = clasesConMovimiento.reduce((total, clase) => total + calcularEconomiaClase(clase).gastoPista, 0);
  const gastosMonitor = clasesConMovimiento.reduce((total, clase) => total + calcularEconomiaClase(clase).gastoMonitor, 0);
  const iql: DatosPdfIQL = { mes, clasesParaClub, clasesPropiasIQL, totalClub, totalAlquiler, saldoIQL, totalHorasClub, totalHorasPropias };
  const mensual: DatosPdfEconomico = { mes, clases: clasesConMovimiento, totalIngresos, totalGastos };
  return {
    iql, mensual,
    totales: {
      totalClub, totalAlquiler, saldoIQL, totalHorasClub, totalHorasPropias,
      totalIngresos, totalGastos, gastosPista, gastosMonitor,
      resultado: totalIngresos - totalGastos,
    },
  };
}

/** Las fechas e IDs aleatorios de jsPDF se fijan únicamente en servidor.
 * El identificador se calcula a partir de los datos renderizados, sin almacenar
 * datos adicionales ni modificar el documento visible. */
function bytesReproducibles(doc: jsPDF, mes: string, tipo: "iql" | "mensual", datos: unknown, logo: Buffer) {
  const [anio, numeroMes] = mes.split("-").map(Number);
  const finMes = new Date(Date.UTC(anio, numeroMes, 0, 23, 59, 59));
  const pad = (n: number) => String(n).padStart(2, "0");
  const fechaPdfUtc = `D:${anio}${pad(numeroMes)}${pad(finMes.getUTCDate())}235959+00'00'`;
  // jsPDF 4.2.1 valida cadenas de fecha únicamente entre 1970 y 2037.
  // El formato Date conserva el mismo instante UTC para los demás años.
  doc.setCreationDate(anio >= 1970 && anio <= 2037 ? fechaPdfUtc : finMes);
  // Ordenar las claves de cada objeto evita cambios por orden de columnas JSON;
  // no se reordena ningún array, que determina orden de filas/participantes.
  const json = JSON.stringify(datos, (_clave, valor: unknown) =>
    valor && typeof valor === "object" && !Array.isArray(valor)
      ? Object.fromEntries(Object.entries(valor).sort(([a], [b]) => a.localeCompare(b)))
      : valor
  );
  const id = createHash("sha256").update(mes).update("\0").update(tipo).update("\0").update(json).update("\0").update(logo).digest("hex").slice(0, 32);
  doc.setFileId(id);
  return new Uint8Array(doc.output("arraybuffer"));
}

/** Generación exclusiva del servidor: no accede al navegador ni guarda archivo.
 * El logotipo es el recurso estático original del Manager. La compresión de
 * streams de PDF y PNG es sin pérdida, no cambia el diseño de los informes.
 */
export async function generarInformesMensualesPdf(entrada: EntradaInformesMensuales) {
  const { iql, mensual, totales } = calcularDatosInformesMensuales(entrada);
  const logoPng = await readFile(join(process.cwd(), "public", "logo-espacio-padel.png"));
  const logo = `data:image/png;base64,${logoPng.toString("base64")}`;
  return {
    iql: {
      nombre: `Liquidacion_IQL_${entrada.mes}.pdf`,
      bytes: bytesReproducibles(crearPdfIQL(iql, logo, true), entrada.mes, "iql", iql, logoPng),
    },
    mensual: {
      nombre: `Informe_Mensual_Completo_${entrada.mes}.pdf`,
      bytes: bytesReproducibles(crearPdfEconomico(mensual, logo, true), entrada.mes, "mensual", mensual, logoPng),
    },
    totales,
  };
}
