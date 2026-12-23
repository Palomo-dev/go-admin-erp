'use client';

/**
 * Asistente «Mercado Pago con link» (Figma 3371:352724, 02 y 03): link, nombre que verá el comprador
 * y Access Token opcional. Valida y guarda en el SERVIDOR
 * (`POST /api/integrations/conexiones/mercadopago-link`). El token vive solo en el estado del
 * diálogo: se borra al guardar o cerrar.
 */
import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ExternalLink } from 'lucide-react';
import { AvisoTonal, CampoSecreto, FilaDato, FormField, ListaDatos } from '@/components/kit';
import { useFormatDate } from '@/lib/context/OrganizationTimezoneContext';
import { linkMercadoPago } from '@/lib/pagos/pagoLinkMercadoPago';
import { apiConexiones, ErrorApiConexiones } from '@/lib/services/integrations/conexiones/clienteConexiones';
import { MarcoAsistente } from './MarcoAsistente';

export const CLASE_CAMPO =
  'h-10 w-full rounded-lg border border-line-strong bg-surface px-3 text-sm text-fg placeholder:text-fg-tertiary focus-visible:border-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/30 aria-[invalid=true]:border-danger';

type Resultado = Awaited<ReturnType<typeof apiConexiones.guardarMercadoPagoLink>>;

export interface AsistenteMercadoPagoLinkProps {
  abierto: boolean;
  onCerrar: () => void;
  onConectado: (conexionId: string | null) => void;
  /** Editar esta conexión en lugar de crear una. */
  conexionId?: string;
  /** Nombre de la conexión nueva. */
  nombre?: string;
  onAtras?: () => void;
}

export function AsistenteMercadoPagoLink({ abierto, onCerrar, onConectado, conexionId, nombre, onAtras }: AsistenteMercadoPagoLinkProps) {
  const t = useTranslations('mercadoPagoLink');
  const tc = useTranslations('integracionesConexiones');
  const { formatDateTime } = useFormatDate();
  const [link, setLink] = useState('');
  const [nombreCobro, setNombreCobro] = useState('');
  const [token, setToken] = useState('');
  const [yaTieneToken, setYaTieneToken] = useState(false);
  const [errores, setErrores] = useState<{ link?: string; nombre?: string; token?: string }>({});
  const [aviso, setAviso] = useState<string | null>(null);
  const [cargando, setCargando] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const [resultado, setResultado] = useState<Resultado | null>(null);
  const [guardadoEn, setGuardadoEn] = useState<string | null>(null);

  const reiniciar = useCallback(() => {
    setLink('');
    setNombreCobro('');
    setToken('');
    setYaTieneToken(false);
    setErrores({});
    setAviso(null);
    setResultado(null);
    setGuardadoEn(null);
  }, []);

  useEffect(() => {
    if (!abierto) reiniciar();
  }, [abierto, reiniciar]);

  // Editar: se parte de lo guardado (el token nunca llega; solo si ya hay uno).
  useEffect(() => {
    if (!abierto || !conexionId) return;
    let vivo = true;
    setCargando(true);
    apiConexiones
      .detalle(conexionId)
      .then((d) => {
        if (!vivo) return;
        setLink(d.conexion.ajustes.linkPago ?? '');
        setNombreCobro(d.conexion.ajustes.nombreCobro ?? '');
        setYaTieneToken(d.credenciales.some((k) => k.proposito === 'access_token'));
      })
      .catch(() => vivo && setAviso(t('datos.errorCarga')))
      .finally(() => vivo && setCargando(false));
    return () => {
      vivo = false;
    };
  }, [abierto, conexionId, t]);

  const cerrar = () => {
    // Si ya quedó guardado, cerrar también refresca lo que hay detrás.
    const guardada = resultado ? resultado.conexionId : null;
    reiniciar();
    if (guardada && conexionId) onConectado(guardada);
    else onCerrar();
  };

  const linkValido = linkMercadoPago(link);

  const guardar = async () => {
    const nuevos = {
      link: linkValido ? undefined : t(link.trim() ? 'errores.link' : 'errores.linkVacio'),
      nombre: nombreCobro.trim() ? undefined : t('errores.nombre'),
    };
    setErrores(nuevos);
    setAviso(null);
    if (nuevos.link || nuevos.nombre) return;
    setGuardando(true);
    try {
      const r = await apiConexiones.guardarMercadoPagoLink({
        link,
        nombreCobro,
        accessToken: token.trim() || null,
        nombre: conexionId ? null : nombre ?? null,
        conexionId: conexionId ?? null,
      });
      if (r.prueba && r.prueba.resultado !== 'correcta') {
        setErrores({ token: t(r.prueba.resultado === 'rechazada' ? 'errores.tokenRechazado' : 'errores.tokenSinRespuesta') });
        return;
      }
      setToken('');
      setGuardadoEn(new Date().toISOString());
      setResultado(r);
    } catch (err) {
      const codigo = err instanceof ErrorApiConexiones ? err.codigo : '';
      if (codigo === 'LINK_INVALIDO') setErrores({ link: t('errores.link') });
      else if (codigo === 'NOMBRE_REQUERIDO') setErrores({ nombre: t('errores.nombre') });
      else if (codigo === 'AMBIENTE') setErrores({ token: t('errores.tokenDePrueba') });
      else if (codigo === 'YA_CONECTADO') setAviso(t('errores.yaConectado'));
      else if (codigo === 'METODO_EN_USO') setAviso(t('errores.metodoEnUso'));
      else setAviso(t('errores.guardar'));
    } finally {
      setGuardando(false);
    }
  };

  if (resultado) {
    const cuenta = resultado.prueba?.cuenta?.nombre;
    return (
      <MarcoAsistente
        abierto={abierto}
        onCerrar={cerrar}
        servicioId="mercadopago"
        titulo={t('listo.titulo')}
        subtitulo={guardadoEn ? t('listo.guardado', { fecha: formatDateTime(guardadoEn) }) : undefined}
        botones={[
          { etiqueta: tc('comun.cerrar'), onClick: cerrar },
          { etiqueta: t('listo.verConexion'), onClick: () => { const id = resultado.conexionId; reiniciar(); onConectado(id); } },
        ]}
      >
        <ListaDatos etiqueta={t('listo.titulo')}>
          <FilaDato etiqueta={t('filas.link')} valor={<span className="break-all">{resultado.link}</span>} />
          <FilaDato etiqueta={t('filas.nombre')} valor={resultado.nombreCobro} />
          <FilaDato
            etiqueta={t('filas.buscar')}
            valor={resultado.conToken ? (cuenta ? t('valores.buscarCuenta', { cuenta }) : t('valores.buscarSi')) : t('valores.buscarNo')}
          />
          <FilaDato etiqueta={t('filas.confirmacion')} valor={t(resultado.conToken ? 'valores.automatica' : 'valores.aMano')} />
          <FilaDato etiqueta={t('filas.usadoPor')} valor={t('valores.tiendaWeb')} />
        </ListaDatos>
        <AvisoTonal tono="informacion" titulo={t('listo.prueba.titulo')} descripcion={t('listo.prueba.descripcion')} />
      </MarcoAsistente>
    );
  }

  const ocupado = guardando || cargando;
  return (
    <MarcoAsistente
      abierto={abierto}
      onCerrar={cerrar}
      servicioId="mercadopago"
      titulo={t(conexionId ? 'datos.tituloEditar' : 'datos.titulo')}
      subtitulo={t('datos.subtitulo')}
      ocupado={guardando}
      botones={[
        onAtras
          ? { etiqueta: tc('comun.atras'), onClick: onAtras, deshabilitado: guardando }
          : { etiqueta: tc('comun.cancelar'), onClick: cerrar, deshabilitado: guardando },
        { etiqueta: t(conexionId ? 'datos.guardar' : 'datos.revisar'), onClick: () => void guardar(), cargando: guardando, deshabilitado: cargando },
      ]}
    >
      {aviso && <AvisoTonal tono="peligro" rol="alert" titulo={aviso} />}
      <FormField etiqueta={t('datos.link')} obligatorio ayuda={t('datos.linkAyuda')} error={errores.link ?? null}>
        <input
          type="url"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          maxLength={300}
          disabled={ocupado}
          placeholder="https://link.mercadopago.com.co/…"
          value={link}
          onChange={(e) => setLink(e.target.value)}
          className={CLASE_CAMPO}
        />
      </FormField>
      {linkValido && (
        <a href={linkValido} target="_blank" rel="noopener noreferrer" className="-mt-2 inline-flex items-center gap-1.5 self-start text-sm font-medium text-brand hover:underline">
          {t('datos.abrir')}
          <ExternalLink aria-hidden="true" className="size-4" />
        </a>
      )}
      <FormField etiqueta={t('datos.nombre')} obligatorio ayuda={t('datos.nombreAyuda')} error={errores.nombre ?? null}>
        <input
          type="text"
          autoComplete="off"
          maxLength={80}
          disabled={ocupado}
          placeholder={t('datos.nombreEjemplo')}
          value={nombreCobro}
          onChange={(e) => setNombreCobro(e.target.value)}
          className={CLASE_CAMPO}
        />
      </FormField>
      <FormField etiqueta={t('datos.token')} ayuda={t(yaTieneToken ? 'datos.tokenYaGuardado' : 'datos.tokenAyuda')} error={errores.token ?? null}>
        <CampoSecreto valor={token} onValor={setToken} disabled={ocupado} />
      </FormField>
    </MarcoAsistente>
  );
}
