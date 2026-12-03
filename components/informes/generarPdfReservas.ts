import jsPDF from "jspdf";
import autoTable, { type RowInput } from "jspdf-autotable";
import { gastoPistaClase } from "../../lib/economia";
import { agruparReservas, estadoReserva, formatearDuracion, sumarReservas, type ReservaPista } from "../../lib/reservasPistas";
import { calcularHorario, formatearFecha } from "./utils";

export function generarPdfReservas(reservas: ReservaPista[], desde: string, hasta: string) {
  const doc = new jsPDF();
  const euros = (valor: number) => `${valor.toFixed(2)} €`;
  doc.setFontSize(11);
  doc.setTextColor(9, 169, 163);
  doc.text("ESPACIO PÁDEL ACADEMY", 14, 17);
  doc.setTextColor(23, 50, 77);
  doc.setFontSize(19);
  doc.text("Reservas de pistas", 14, 28);
  doc.setFontSize(10);
  doc.text(`${formatearFecha(desde)} a ${formatearFecha(hasta)}`, 14, 36);
  const body: RowInput[] = [];
  const resumen = (nombre: string, total: ReturnType<typeof sumarReservas>): RowInput => [{
    content: `${nombre} · ${total.cantidad} reservas (${total.canceladas} canceladas) · ${formatearDuracion(total.minutos)} sin canceladas\nRegistrado: ${euros(total.registrado)} · Previsto: ${euros(total.previsto)} · Total: ${euros(total.total)}`,
    colSpan: 4, styles: { fillColor: [238, 246, 246], fontStyle: "bold" },
  }];
  for (const club of agruparReservas(reservas)) {
    body.push([{ content: club.nombre, colSpan: 4, styles: { fillColor: [23, 50, 77], textColor: [255, 255, 255], fontStyle: "bold" } }]);
    for (const dia of club.dias) {
      for (const reserva of dia.reservas) body.push([
        formatearFecha(reserva.fecha), calcularHorario(reserva.hora_inicio, reserva.duracion_minutos),
        [reserva.pista_nombre, estadoReserva(reserva)].filter(Boolean).join(" · "), euros(gastoPistaClase(reserva)),
      ]);
      body.push(resumen(`Total ${formatearFecha(dia.fecha)}`, dia));
    }
    body.push(resumen(`Total ${club.nombre}`, club));
  }
  body.push(resumen("TOTAL DEL PERIODO", sumarReservas(reservas)));
  autoTable(doc, {
    startY: 43, head: [["Día", "Horario", "Pista / estado", "Coste"]], body,
    styles: { fontSize: 9, cellPadding: 3, overflow: "linebreak" },
    headStyles: { fillColor: [23, 50, 77] }, columnStyles: { 3: { halign: "right" } },
    margin: { bottom: 20 },
    didDrawPage: () => {
      doc.setFontSize(8);
      doc.setTextColor(100, 116, 139);
      doc.text(`Registrado = realizadas y canceladas con coste. Previsto = programadas. · Página ${doc.getNumberOfPages()}`, 14, 287);
    },
  });
  doc.save(`Reservas_pistas_${desde}_${hasta}.pdf`);
}
