"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { supabase } from "../../../lib/supabase";
import { gastoPistaClase } from "../../../lib/economia";
import { agruparReservas, claveClub, estadoReserva, fechaLocalMadrid, fechasMes, formatearDuracion, sumarReservas, type ReservaPista, type TotalesReservas } from "../../../lib/reservasPistas";
import { calcularHorario, formatearFecha } from "../../../components/informes/utils";

const moneda = new Intl.NumberFormat("es-ES", { style: "currency", currency: "EUR" });
const campo = "mt-1 block w-full min-w-0 rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-base text-[#17324D] focus:outline-none focus:ring-2 focus:ring-[#09a9a3]";
const boton = "inline-flex min-h-11 items-center justify-center rounded-xl bg-[#09a9a3] px-4 py-2.5 text-sm font-bold text-white disabled:opacity-50";

function Totales({ total }: { total: TotalesReservas }) {
  return <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm text-slate-600">
    <span>{total.cantidad} reservas · {total.canceladas} canceladas</span>
    <span>{formatearDuracion(total.minutos)} sin canceladas</span>
    <span>Registrado: <strong>{moneda.format(total.registrado)}</strong></span>
    <span>Previsto: <strong>{moneda.format(total.previsto)}</strong></span>
    <span className="font-bold text-[#17324D]">Total: {moneda.format(total.total)}</span>
  </div>;
}

export default function ReservasPistasPage() {
  const [mes, setMes] = useState(() => fechaLocalMadrid().slice(0, 7));
  const [desde, setDesde] = useState(() => fechasMes(mes).desde);
  const [hasta, setHasta] = useState(() => fechasMes(mes).hasta);
  const [periodo, setPeriodo] = useState(() => fechasMes(mes));
  const [club, setClub] = useState("");
  const [reservas, setReservas] = useState<ReservaPista[]>([]);
  const [ubicaciones, setUbicaciones] = useState<{ id: string; nombre: string }[]>([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState("");
  const [aviso, setAviso] = useState("");
  const [generando, setGenerando] = useState(false);
  const [recarga, setRecarga] = useState(0);

  useEffect(() => {
    let vigente = true;
    async function cargar() {
      setCargando(true);
      setError("");
      setReservas([]);
      try {
        const { data: clubes, error: errorClubes } = await supabase.from("ubicaciones").select("id,nombre").order("nombre");
        if (errorClubes) throw errorClubes;
        const registros: ReservaPista[] = [];
        // Supabase limita cada respuesta: recorrer todas las páginas evita totales incompletos.
        for (let inicio = 0; ; inicio += 500) {
          const { data, error: errorDatos } = await supabase.from("clases")
            .select("id,fecha,hora_inicio,duracion_minutos,estado,coste_pista,coste_pista_cancelacion,ubicacion_id,pista_nombre,concepto_clase,nombre_grupo_libre,ubicaciones(nombre)")
            .gte("fecha", periodo.desde).lte("fecha", periodo.hasta)
            .order("fecha").order("hora_inicio").order("id").range(inicio, inicio + 499);
          if (errorDatos) throw errorDatos;
          if (!vigente) return;
          registros.push(...(data || []).map((r) => ({
            ...r, ubicaciones: Array.isArray(r.ubicaciones) ? r.ubicaciones[0] || null : r.ubicaciones,
          })));
          if (!data || data.length < 500) break;
        }
        if (vigente) {
          setUbicaciones(clubes || []);
          setReservas(registros);
        }
      } catch (e) {
        if (vigente) setError(`No se pudieron cargar las reservas. ${e instanceof Error ? e.message : (e as { message?: string })?.message || "Inténtalo de nuevo."}`);
      } finally {
        if (vigente) setCargando(false);
      }
    }
    void cargar();
    return () => { vigente = false; };
  }, [periodo, recarga]);

  const opcionesClub = useMemo(() => {
    const opciones = new Map(ubicaciones.map((u) => [u.id, u.nombre]));
    for (const r of reservas) opciones.set(claveClub(r), r.ubicaciones?.nombre || r.pista_nombre?.trim() || "Sin ubicación");
    return [...opciones].sort((a, b) => a[1].localeCompare(b[1], "es"));
  }, [ubicaciones, reservas]);
  const visibles = reservas.filter((r) => !club || claveClub(r) === club);
  const clubes = agruparReservas(visibles);
  const total = sumarReservas(visibles);
  const filtrosPendientes = desde !== periodo.desde || hasta !== periodo.hasta;
  const retorno = `/informes/reservas?desde=${periodo.desde}&hasta=${periodo.hasta}&club=${encodeURIComponent(club)}`;
  const nuevaReserva = `/clases?fecha=${fechaLocalMadrid()}&modo=reserva&volver=${encodeURIComponent(retorno)}`;

  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const d = p.get("desde") || "";
    const h = p.get("hasta") || "";
    if (/^\d{4}-\d{2}-\d{2}$/.test(d) && /^\d{4}-\d{2}-\d{2}$/.test(h) && d <= h) {
      setDesde(d); setHasta(h); setPeriodo({ desde: d, hasta: h });
      setMes(d.slice(0, 7));
    }
    setClub(p.get("club") || "");
  }, []);

  async function descargarPdf() {
    setGenerando(true); setAviso("");
    try {
      const { generarPdfReservas } = await import("../../../components/informes/generarPdfReservas");
      generarPdfReservas(visibles, periodo.desde, periodo.hasta);
    } catch { setAviso("No se pudo generar el PDF. Inténtalo de nuevo."); }
    finally { setGenerando(false); }
  }

  return <main className="min-h-screen bg-[#F3F6F8] px-4 py-5 sm:px-6 lg:px-8">
    <div className="mx-auto max-w-[1540px] space-y-5">
      <header className="rounded-3xl bg-[#0F2742] p-5 text-white sm:p-8">
        <Link href="/informes" className="text-sm font-semibold text-[#4DD4CA] underline underline-offset-4">Informes</Link>
        <h1 className="mt-3 text-3xl font-bold">Reservas de pistas</h1>
        <p className="mt-2 text-base text-white/70">Horarios y costes por club, con el detalle y el total de cada día.</p>
        <div className="mt-5 flex flex-wrap gap-3">
          <Link href={nuevaReserva} className={boton}>Añadir reserva sin alumnos</Link>
          <button type="button" className="rounded-xl border border-white/30 px-4 py-2.5 text-sm font-bold disabled:opacity-50" disabled={cargando || !!error || !visibles.length || generando || filtrosPendientes} onClick={descargarPdf}>{generando ? "Generando PDF…" : "Descargar PDF"}</button>
        </div>
        <p className="mt-3 text-sm text-white/65">Las clases aparecen automáticamente. Para una reserva sin alumnos, utiliza el formulario habitual con un concepto y un ingreso de 0 €.</p>
      </header>

      <form className="rounded-2xl bg-white p-5 shadow-sm" onSubmit={(e) => {
        e.preventDefault();
        if (!desde || !hasta || desde > hasta) { setAviso("Revisa las fechas: el inicio debe ser anterior o igual al final."); return; }
        setAviso(""); setPeriodo({ desde, hasta });
      }}>
        <div className="grid items-end gap-4 sm:grid-cols-2 xl:grid-cols-5">
          <label className="min-w-0 text-sm font-semibold text-slate-600">Mes completo<input type="month" className={campo} value={mes} onChange={(e) => {
            setMes(e.target.value);
            if (e.target.value) { const fechas = fechasMes(e.target.value); setDesde(fechas.desde); setHasta(fechas.hasta); setPeriodo(fechas); setAviso(""); }
          }} /></label>
          <label className="min-w-0 text-sm font-semibold text-slate-600">Desde<input required type="date" className={campo} value={desde} onChange={(e) => setDesde(e.target.value)} /></label>
          <label className="min-w-0 text-sm font-semibold text-slate-600">Hasta<input required type="date" min={desde} className={campo} value={hasta} onChange={(e) => setHasta(e.target.value)} /></label>
          <label className="min-w-0 text-sm font-semibold text-slate-600">Club o ubicación<select className={campo} value={club} onChange={(e) => setClub(e.target.value)}><option value="">Todos los clubes</option>{opcionesClub.map(([id, nombre]) => <option key={id} value={id}>{nombre}</option>)}</select></label>
          <button className={boton} type="submit">Consultar periodo</button>
        </div>
        {filtrosPendientes && <p className="mt-3 text-sm text-amber-800">Pulsa «Consultar periodo» para aplicar las fechas.</p>}
      </form>

      {aviso && <p role="alert" className="rounded-xl bg-amber-50 p-4 text-amber-900">{aviso}</p>}
      {cargando ? <p role="status" className="rounded-2xl bg-white p-6 text-slate-600">Cargando reservas…</p> : error ? <div role="alert" className="rounded-2xl bg-red-50 p-5 text-red-800"><p>{error}</p><button className="mt-3 underline" onClick={() => setRecarga((r) => r + 1)}>Volver a intentar</button></div> : <>
        <section className="rounded-2xl bg-white p-5 shadow-sm" aria-label="Total del periodo">
          <h2 className="text-lg font-bold text-[#17324D]">{formatearFecha(periodo.desde)} a {formatearFecha(periodo.hasta)}</h2>
          <div className="mt-4 grid gap-4 sm:grid-cols-3">
            {[["Coste registrado", total.registrado], ["Coste previsto", total.previsto], ["Total del periodo", total.total]].map(([titulo, importe]) => <div key={titulo} className="rounded-xl bg-slate-50 p-4"><p className="text-sm text-slate-600">{titulo}</p><p className="mt-1 text-2xl font-bold text-[#17324D]">{moneda.format(Number(importe))}</p></div>)}
          </div>
          <p className="mt-4 text-sm text-slate-600">El coste registrado incluye las realizadas y las canceladas con coste. El previsto corresponde a las programadas; no indica si ya se ha pagado al club.</p>
          {visibles.some((r) => r.estado === "cancelada" && r.coste_pista_cancelacion == null) && <p className="mt-2 text-sm text-amber-800">Hay cancelaciones antiguas sin coste registrado. Figuran con 0 €; revisa su ficha si corresponde pagar la pista.</p>}
        </section>
        {clubes.length === 0 && <p className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center text-slate-600">No hay reservas para el club y el periodo seleccionados.</p>}
        {clubes.map((c) => <section key={c.clave} className="overflow-hidden rounded-2xl bg-white shadow-sm">
          <div className="bg-[#0F2742] p-5 text-white"><h2 className="text-xl font-bold">{c.nombre}</h2><p className="mt-1 text-lg font-bold text-[#4DD4CA]">{moneda.format(c.total)}</p></div>
          <div className="space-y-5 p-4 sm:p-5">
            {c.dias.map((dia) => <details key={dia.fecha} open className="overflow-hidden rounded-xl border border-slate-200">
              <summary className="cursor-pointer bg-slate-50 p-4 text-base font-bold text-[#17324D]">{formatearFecha(dia.fecha)} · {dia.cantidad} reservas · {moneda.format(dia.total)}</summary>
              <div className="divide-y divide-slate-100">
                {dia.reservas.map((r) => <div key={r.id} className="grid gap-2 p-4 sm:grid-cols-[1fr_1fr_auto] sm:items-center">
                  <div><p className="font-semibold text-[#17324D]">{calcularHorario(r.hora_inicio, r.duracion_minutos)}</p>{r.pista_nombre && <p className="mt-1 text-sm text-slate-600">Pista: {r.pista_nombre}</p>}</div>
                  <p className={`text-sm ${r.estado === "cancelada" ? "text-amber-800" : "text-slate-600"}`}>{estadoReserva(r)}</p>
                  <div className="flex items-center justify-between gap-5 sm:justify-end"><strong>{moneda.format(gastoPistaClase(r))}</strong><Link href={`/clases?editar=${encodeURIComponent(r.id)}&volver=${encodeURIComponent(retorno)}`} className="text-sm font-semibold text-[#078f8a] underline underline-offset-4" aria-label={`Ver reserva del ${formatearFecha(r.fecha)} a las ${r.hora_inicio.slice(0, 5)}`}>Ver ficha</Link></div>
                </div>)}
              </div>
              <div className="border-t border-slate-200 bg-slate-50 p-4"><Totales total={dia} /></div>
            </details>)}
            <div className="border-t border-slate-200 pt-4"><h3 className="mb-2 font-bold text-[#17324D]">Total {c.nombre}</h3><Totales total={c} /></div>
          </div>
        </section>)}
        {clubes.length > 0 && <section className="rounded-2xl bg-white p-5 shadow-sm"><h2 className="mb-3 text-lg font-bold text-[#17324D]">Total de los clubes seleccionados</h2><Totales total={total} /></section>}
      </>}
    </div>
  </main>;
}
