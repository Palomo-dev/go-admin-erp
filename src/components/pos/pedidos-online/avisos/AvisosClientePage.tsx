'use client';

import * as React from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Eye, Loader2, Save, Settings, SlidersHorizontal } from 'lucide-react';
import { cn } from '@/utils/Utils';
import { AvisoTonal, EmptyState, FormField, PageHeader } from '@/components/kit';
import { PhoneInput } from '@/components/kit/PhoneInput';
import { clasesBoton } from '@/components/kit/botonClases';
import { Checkbox } from '@/components/ui/checkbox';
import { useToast } from '@/components/ui/use-toast';
import { AJUSTES_POR_DEFECTO, MOMENTOS_AVISO, type AjustesAvisos, type CanalAviso, type MomentoAviso } from '@/lib/pos/pedidosWeb/avisosCliente';
import { AvisosError, guardarAjustes, leerAjustes } from './avisosClienteApi';
import { VistaPreviaAvisoDialog } from './VistaPreviaAvisoDialog';
import { AjustarRecordatorioDialog, horaLocal } from './AjustarRecordatorioDialog';
import type { AjusteRecordatorio, TipoRecordatorio } from '@/lib/correo/recordatoriosComprador';

/**
 * Recordatorios con fila propia (Figma 3336:98648, D1): «Tu compra quedó pendiente» sale del envío
 * fijo y tiene su interruptor, prendido por defecto para no quitar nada.
 */
const RECORDATORIOS_VISIBLES: readonly TipoRecordatorio[] = ['carrito', 'compra_pendiente'];

/**
 * Configuración › POS › Avisos al cliente (Figma 464:241318): seis momentos
 * del pedido online con interruptor por canal, la plantilla y su vista previa,
 * y los datos del remitente. Guardar exige administración (en el servidor).
 *
 * `incrustado`: dentro del diálogo de Configuración (ya pone título y migas),
 * sin cabecera de página ni márgenes; «Guardar» queda arriba a la derecha.
 */
export function AvisosClientePage({
  inicial,
  incrustado = false,
}: { inicial?: { ajustes: AjustesAvisos; puedeEditar: boolean; disponible: boolean }; incrustado?: boolean } = {}) {
  const t = useTranslations('posAvisosCliente');
  // Configuración › Ventas (el módulo del POS se llama «Ventas», Figma 24).
  const tNav = useTranslations('nav');
  const { toast } = useToast();
  const [ajustes, setAjustes] = React.useState<AjustesAvisos | null>(inicial?.ajustes ?? null);
  const [puedeEditar, setPuedeEditar] = React.useState(inicial?.puedeEditar ?? false);
  const [disponible, setDisponible] = React.useState(inicial?.disponible ?? true);
  const [error, setError] = React.useState(false);
  const [guardando, setGuardando] = React.useState(false);
  const [vista, setVista] = React.useState<MomentoAviso | null>(null);
  const [ajustando, setAjustando] = React.useState<TipoRecordatorio | null>(null);
  const [whatsappConectado, setWhatsappConectado] = React.useState(false);
  const [nombreTienda, setNombreTienda] = React.useState('');
  const locale = useLocale();
  const tR = useTranslations('posAvisosCliente.recordatorios');

  const cargar = React.useCallback(() => {
    setError(false);
    leerAjustes()
      .then((r) => {
        setAjustes(r.ajustes);
        setPuedeEditar(r.puedeEditar);
        setDisponible(r.disponible);
        setWhatsappConectado(!!r.whatsapp?.conectado);
        setNombreTienda(r.nombreTienda ?? '');
      })
      .catch(() => setError(true));
  }, []);
  React.useEffect(() => {
    if (!inicial) cargar();
  }, [cargar, inicial]);

    const alternar = (m: MomentoAviso, c: CanalAviso, v: boolean) =>
    setAjustes((a) => (a ? { ...a, momentos: { ...a.momentos, [m]: { ...a.momentos[m], [c]: v } } } : a));

  const cambiarRecordatorio = (tipo: TipoRecordatorio, cambio: Partial<AjusteRecordatorio>) =>
    setAjustes((x) => (x ? { ...x, recordatorios: { ...x.recordatorios, [tipo]: { ...x.recordatorios[tipo], ...cambio } } } : x));

  /** «2 horas después de vencer … Una vez, de 8:00 a. m. a 8:00 p. m.» con los ajustes de la pantalla. */
  const cuandoRecordatorio = (tipo: TipoRecordatorio, r: AjusteRecordatorio) =>
    tR(`${tipo}.cuando`, {
      espera: r.esperaMin < 60 ? tR('esperaCorta.minutos', { n: r.esperaMin }) : tR('esperaCorta.horas', { n: r.esperaMin / 60 }),
      veces: r.segundo24h ? 'dos' : 'una',
      desde: horaLocal(r.desde, locale),
      hasta: horaLocal(r.hasta, locale),
    });

  const guardar = async () => {
    if (!ajustes) return;
    setGuardando(true);
    try {
      await guardarAjustes(ajustes);
      toast({ title: t('guardado') });
    } catch (err) {
      const codigo = err instanceof AvisosError ? err.codigo : 'error';
      toast({
        title: t('errorGuardar'),
        description: codigo === 'no_disponible' ? t('pendienteMigracion') : codigo === 'sin_permiso' ? t('sinPermiso') : codigo === 'datos_invalidos' ? t('datosInvalidos') : undefined,
        variant: 'destructive',
      });
    } finally {
      setGuardando(false);
    }
  };

  const a = ajustes ?? AJUSTES_POR_DEFECTO;
  const bloqueado = !puedeEditar || !disponible;

  const botonGuardar = (
    <button type="button" disabled={guardando || bloqueado} onClick={() => void guardar()} className={clasesBoton({ variante: 'primario', tamano: 'md' })}>
      {guardando ? <Loader2 aria-hidden="true" className="size-4 animate-spin" /> : <Save aria-hidden="true" className="size-4" strokeWidth={1.5} />}
      {t('guardar')}
    </button>
  );

  return (
    <div className={cn('flex flex-col gap-4', !incrustado && 'bg-canvas px-4 pb-6 pt-4 sm:px-6 lg:pt-6')}>
      {incrustado ? (
        <div className="flex justify-end">{botonGuardar}</div>
      ) : (
        <PageHeader
          titulo={t('titulo')}
          subtitulo={t('subtitulo')}
          icono={Settings}
          cargando={!ajustes && !error}
          migas={[{ etiqueta: t('migaConfiguracion'), href: '/app/configuracion' }, { etiqueta: tNav('ventas'), href: '/app/configuracion?modulo=pos' }]}
          acciones={botonGuardar}
        />
      )}

      {error ? (
        <EmptyState variante="error" titulo={t('errorCargar')} onReintentar={cargar} />
      ) : (
        <>
          <AvisoTonal
            tono="informacion"
            titulo={!disponible ? t('pendienteMigracion') : !puedeEditar ? t('soloLectura') : t('comoSalen')}
            compacto
          />

          <div className="overflow-x-auto rounded-xl border border-line bg-surface">
            <table className="w-full min-w-[920px] text-sm">
              <thead className="bg-subtle text-left text-xs font-medium text-fg-secondary">
                <tr>
                  <th className="px-3 py-3.5 font-medium">{t('col.momento')}</th>
                  <th className="px-3 py-3.5 font-medium">{t('col.cuando')}</th>
                  <th className="w-24 px-3 py-3.5 font-medium">{t('col.correo')}</th>
                  <th className="w-28 px-3 py-3.5 font-medium">{t('col.whatsapp')}</th>
                  <th className="px-3 py-3.5 font-medium">{t('col.plantilla')}</th>
                  <th className="w-36 px-3 py-3.5"><span className="sr-only">{t('vistaPrevia')}</span></th>
                </tr>
              </thead>
              <tbody>
                {MOMENTOS_AVISO.map((m) => (
                  <tr key={m} className="border-t border-line">
                    <td className="px-3 py-3 font-semibold text-fg">{t(`momentos.${m}.nombre`)}</td>
                    <td className="px-3 py-3 text-xs text-fg-secondary">{t(`momentos.${m}.cuando`)}</td>
                    {(['email', 'whatsapp'] as const).map((c) => (
                      <td key={c} className="px-3 py-3">
                        <Checkbox
                          checked={a.momentos[m][c]}
                          disabled={bloqueado}
                          onCheckedChange={(v) => alternar(m, c, v === true)}
                          aria-label={t('alternar', { canal: t(`col.${c === 'email' ? 'correo' : 'whatsapp'}`), momento: t(`momentos.${m}.nombre`) })}
                        />
                      </td>
                    ))}
                    <td className="max-w-[200px] px-3 py-3 text-[11px] text-fg-muted">{t(`momentos.${m}.plantilla`)}</td>
                    <td className="px-3 py-3">
                      <button
                        type="button"
                        onClick={() => setVista(m)}
                        className="inline-flex items-center gap-2 whitespace-nowrap rounded-lg px-2 py-1 text-[13px] font-medium text-fg hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                      >
                        <Eye aria-hidden="true" className="size-4" strokeWidth={1.5} />
                        {t('vistaPrevia')}
                      </button>
                    </td>
                  </tr>
                ))}
                {RECORDATORIOS_VISIBLES.map((tipo) => {
                  const r = a.recordatorios[tipo];
                  return (
                    <tr key={tipo} className="border-t border-line bg-subtle/40">
                      <td className="px-3 py-3">
                        <span className="block font-semibold text-fg">{tR(`${tipo}.nombre`)}</span>
                        <span className="mt-1 inline-block rounded-full border border-line-info bg-info-subtle px-2 text-[11px] leading-5 text-info-text">
                          {tR(`${tipo}.insignia`)}
                        </span>
                      </td>
                      <td className="px-3 py-3 text-xs text-fg-secondary">{cuandoRecordatorio(tipo, r)}</td>
                      <td className="px-3 py-3">
                        <Checkbox
                          checked={r.email}
                          disabled={bloqueado}
                          onCheckedChange={(v) => cambiarRecordatorio(tipo, { email: v === true })}
                          aria-label={t('alternar', { canal: t('col.correo'), momento: tR(`${tipo}.nombre`) })}
                        />
                      </td>
                      <td className="px-3 py-3">
                        <Checkbox
                          checked={whatsappConectado && r.whatsapp}
                          disabled={bloqueado || !whatsappConectado}
                          title={whatsappConectado ? undefined : tR('sinCanal')}
                          onCheckedChange={(v) => cambiarRecordatorio(tipo, { whatsapp: v === true })}
                          aria-label={t('alternar', { canal: t('col.whatsapp'), momento: tR(`${tipo}.nombre`) })}
                        />
                        {!whatsappConectado && <span className="mt-1 block text-[11px] text-fg-muted">{tR('sinCanal')}</span>}
                      </td>
                      <td className="max-w-[200px] px-3 py-3 text-[11px] text-fg-muted">{tR('plantilla')}</td>
                      <td className="px-3 py-3">
                        <button
                          type="button"
                          onClick={() => setAjustando(tipo)}
                          className="inline-flex items-center gap-2 whitespace-nowrap rounded-lg px-2 py-1 text-[13px] font-medium text-fg hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                        >
                          <SlidersHorizontal aria-hidden="true" className="size-4" strokeWidth={1.5} />
                          {tR('ajustar')}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="grid gap-3 md:grid-cols-3">
            <FormField etiqueta={t('responderA')} ayuda={t('responderAAyuda')}>
              <input
                type="email"
                value={a.responderA ?? ''}
                disabled={bloqueado}
                onChange={(e) => setAjustes((x) => (x ? { ...x, responderA: e.target.value.trim() || null } : x))}
                placeholder="pedidos@mi-dominio.co"
                className="h-10 w-full rounded-lg border border-line-strong bg-surface px-3 text-sm text-fg placeholder:text-fg-muted focus-visible:border-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/20 disabled:opacity-60"
              />
            </FormField>
            <FormField etiqueta={t('nombreVisible')} ayuda={t('nombreVisibleAyuda')}>
              <input
                value={a.nombreVisible ?? ''}
                maxLength={80}
                disabled={bloqueado}
                onChange={(e) => setAjustes((x) => (x ? { ...x, nombreVisible: e.target.value || null } : x))}
                className="h-10 w-full rounded-lg border border-line-strong bg-surface px-3 text-sm text-fg placeholder:text-fg-muted focus-visible:border-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/20 disabled:opacity-60"
              />
            </FormField>
            <FormField etiqueta={t('numeroWhatsapp')} ayuda={t('numeroWhatsappAyuda')}>
              <PhoneInput
                value={a.whatsapp ?? ''}
                disabled={bloqueado}
                onChange={(v) => setAjustes((x) => (x ? { ...x, whatsapp: v || null } : x))}
              />
            </FormField>
          </div>

          <div className={cn('rounded-lg border border-line-warning bg-warning-subtle px-3 py-2.5 text-[13px] text-warning-text')}>
            {t('sinDatos')}
          </div>
        </>
      )}

      <VistaPreviaAvisoDialog momento={vista} onCerrar={() => setVista(null)} />
      <AjustarRecordatorioDialog
        tipo={ajustando}
        ajuste={ajustando ? a.recordatorios[ajustando] : null}
        bloqueado={bloqueado}
        nombreTienda={nombreTienda}
        onListo={(tipo, ajuste) => cambiarRecordatorio(tipo, ajuste)}
        onCerrar={() => setAjustando(null)}
      />
    </div>
  );
}
