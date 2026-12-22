"use client";

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Copy, Percent, Pencil, Plus } from 'lucide-react';
import { AvisoTonal, Dialogo, FormField, SettingGroup, SettingRow } from '@/components/kit';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { supabase } from '@/lib/supabase/config';
import { useToast } from '@/components/ui/use-toast';
import { useTranslations } from 'next-intl';
import { esRetencion, type ClaseImpuesto } from '@/lib/services/taxResolverCore';
import { baseMinimaEnMoneda, type BaseCalculoRetencion } from '@/lib/services/compras/logica';
import { esCuentaDeTitulo } from '@/lib/finanzas/cuentasTitulo';
import { esImpuestoIva } from '@/lib/finanzas/mapeoImpuesto';
import { codigoDian, tipoImpuesto } from './impuestosLogica';
import { ComboboxCuentaContable } from './ComboboxCuentaContable';
import { PREFIJOS_CUENTA, sugerirCuentaDetalle } from './comboboxCuentaLogica';
import {
  configurarRetencion,
  cuentasDeActivo,
  cuentasDePasivo,
  vincularCuentaImpuesto,
  type CuentaActivo,
  type CuentaPasivo,
  type RetencionConfigurada,
  type UvtVigente,
} from '@/lib/services/compras/retenciones';

const ERRORES_CONFIGURACION = [
  'cuenta_no_existe',
  'cuenta_no_es_pasivo',
  'cuenta_ventas_no_es_activo',
  'cuenta_inactiva',
  'cuenta_de_titulo',
  'cuenta_requerida',
  'cuenta_ventas_requerida',
  'base_calculo_invalida',
  'impuesto_no_encontrado',
  'base_minima_invalida',
  'retencion_no_encontrada',
] as const;

interface TaxTemplate {
  id: number;
  country: string;
  code: string;
  name: string;
  rate: number;
  description: string | null;
  /** Clase de la plantilla (get_tax_templates_by_organization_country la devuelve). */
  kind?: string | null;
}

interface OrganizationTax {
  id: string;
  organization_id: number;
  template_id: number | null;
  name: string;
  rate: number;
  description: string | null;
  is_default: boolean;
  is_active: boolean;
  tax_included?: boolean;
}

interface TaxFormProps {
  open: boolean;
  onClose: (refreshData?: boolean) => void;
  tax: OrganizationTax | null;
  editMode: boolean;
  organizationId: number;
  /**
   * Clase que se crea o edita: 'tax' (impuesto de venta y compra) o
   * 'withholding' (retención: sin «por defecto» ni «incluido en el precio»).
   */
  clase?: ClaseImpuesto;
  /** Solo retenciones: cuenta y base mínima actuales (fn_retenciones_configuracion). */
  retencion?: RetencionConfigurada | null;
  /** Solo retenciones: UVT vigente, para mostrar la base mínima en moneda. */
  uvt?: UvtVigente | null;
  formatearUvt?: (valor: number) => string;
  /** Duplicar (menú ⋯ de la fila, Figma 830:529376): impuesto nuevo con los datos de este. */
  duplicarDe?: OrganizationTax | null;
  /** Productos que usan el impuesto (subtítulo «usado en N productos», Figma 1012:87865). */
  productos?: number | null;
}

function esPlantillaReteIva(codigo: string | null | undefined, nombre: string): boolean {
  const texto = `${codigo ?? ''} ${nombre}`.toUpperCase();
  return texto.includes('RETEIVA') || texto.includes('RETE_IVA') || texto.includes('RETE IVA') || /RETENCI[OÓ]N.*IVA/.test(texto);
}

const TaxForm: React.FC<TaxFormProps> = ({
  open,
  onClose,
  tax,
  editMode,
  organizationId,
  clase = 'tax',
  retencion = null,
  uvt = null,
  formatearUvt,
  duplicarDe = null,
  productos = null,
}) => {
  const t = useTranslations('impuestosRetenciones');
  const tf = useTranslations('finanzasImpuestos.formulario');
  const esClaseRetencion = clase === 'withholding';

  // Estado básico del impuesto / retención
  const [name, setName] = useState('');
  const [rate, setRate] = useState('');
  const [description, setDescription] = useState('');
  const [isDefault, setIsDefault] = useState(false);
  const [isActive, setIsActive] = useState(true);
  const [taxIncluded, setTaxIncluded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [templates, setTemplates] = useState<TaxTemplate[]>([]);
  const [selectedTemplate, setSelectedTemplate] = useState<number | null>(null);
  const [useTemplate, setUseTemplate] = useState(false);

  // Cuentas contables (pasivo principal, IVA descontable en compras, activo en ventas / contrapartida)
  const [cuenta, setCuenta] = useState('');
  const [cuentaCompras, setCuentaCompras] = useState('');
  const [cuentaDevolucionVentas, setCuentaDevolucionVentas] = useState('');
  const [cuentaGastosServicios, setCuentaGastosServicios] = useState('');
  const [cuentaDevolucionCompras, setCuentaDevolucionCompras] = useState('');
  const [mostrarTransaccionesIva, setMostrarTransaccionesIva] = useState(false);
  const [cuentaVentas, setCuentaVentas] = useState('');
  const [baseMinima, setBaseMinima] = useState('');
  const [baseCalculo, setBaseCalculo] = useState<BaseCalculoRetencion>('subtotal');
  const [esAutorretencion, setEsAutorretencion] = useState(false);

  const [cuentas, setCuentas] = useState<CuentaPasivo[]>([]);
  const [cuentasActivo, setCuentasActivo] = useState<CuentaActivo[]>([]);
  const [mapeoInexistente, setMapeoInexistente] = useState<string | null>(null);
  const [mapeoComprasInexistente, setMapeoComprasInexistente] = useState<string | null>(null);
  const [mapeoDevVentasInexistente, setMapeoDevVentasInexistente] = useState<string | null>(null);
  const [mapeoGastosInexistente, setMapeoGastosInexistente] = useState<string | null>(null);
  const [mapeoDevComprasInexistente, setMapeoDevComprasInexistente] = useState<string | null>(null);
  const [mapeoVentasInexistente, setMapeoVentasInexistente] = useState<string | null>(null);

  // Carga inicial: mientras el PUC o el mapeo guardado no llegan, no se valida ni se
  // marca el formulario como modificado (evita errores rojos falsos y el parpadeo).
  const [cargandoCuentas, setCargandoCuentas] = useState(true);
  const [mapeoCargado, setMapeoCargado] = useState(false);
  const [plantillasCargadas, setPlantillasCargadas] = useState(false);
  /** Foto de los valores ya hidratados en edición; null hasta terminar la carga inicial. */
  const [baseEdicion, setBaseEdicion] = useState<string | null>(null);

  const cuentaTocada = useRef(false);
  const cuentaComprasTocada = useRef(false);
  const cuentaVentasTocada = useRef(false);
  const baseCalculoTocada = useRef(false);
  const { toast } = useToast();

  const cuentasDetalle = useMemo(() => {
    const todas = cuentas.map((c) => ({ account_code: c.codigo, parent_code: c.parent_code }));
    return cuentas.filter(
      (c) => !esCuentaDeTitulo({ account_code: c.codigo, parent_code: c.parent_code }, todas),
    );
  }, [cuentas]);

  const cuentasActivoDetalle = useMemo(() => {
    const todas = cuentasActivo.map((c) => ({ account_code: c.codigo, parent_code: c.parent_code }));
    return cuentasActivo.filter(
      (c) => !esCuentaDeTitulo({ account_code: c.codigo, parent_code: c.parent_code }, todas),
    );
  }, [cuentasActivo]);

  useEffect(() => {
    if (!organizationId) return;
    let cancelado = false;
    setCargandoCuentas(true);
    Promise.all([
      cuentasDePasivo(organizationId).catch((err) => {
        console.error('Error al cargar las cuentas de pasivo:', err);
        return [] as CuentaPasivo[];
      }),
      cuentasDeActivo(organizationId).catch((err) => {
        console.error('Error al cargar las cuentas de activo:', err);
        return [] as CuentaActivo[];
      }),
    ]).then(([pasivo, activo]) => {
      if (!cancelado) {
        setCuentas(pasivo);
        setCuentasActivo(activo);
        setCargandoCuentas(false);
      }
    });
    return () => {
      cancelado = true;
    };
  }, [organizationId]);

  useEffect(() => {
    cuentaTocada.current = false;
    cuentaComprasTocada.current = false;
    cuentaVentasTocada.current = false;
    baseCalculoTocada.current = false;
    setMapeoInexistente(null);
    setMapeoComprasInexistente(null);
    setMapeoDevVentasInexistente(null);
    setMapeoGastosInexistente(null);
    setMapeoDevComprasInexistente(null);
    setMapeoVentasInexistente(null);
    setMapeoCargado(false);
    setBaseEdicion(null);
  }, [open, tax?.id, retencion?.id]);

  // Inicializar estado de retención desde fn_retenciones_configuracion
  useEffect(() => {
    if (!esClaseRetencion) return;
    if (!retencion) {
      setCuenta('');
      setCuentaVentas('');
      setBaseMinima('');
      setBaseCalculo('subtotal');
      setEsAutorretencion(false);
      return;
    }
    const codigoGuardado = retencion.cuentaGuardada ?? (retencion.cuentaPropia ? retencion.cuenta : retencion.cuenta) ?? '';
    setCuenta(codigoGuardado);
    setCuentaVentas(retencion.cuentaVentas ?? '');
    setBaseMinima(retencion.baseMinimaUvt != null ? String(retencion.baseMinimaUvt) : '');
    setEsAutorretencion(retencion.esAutorretencion === true);
    setBaseCalculo(
      retencion.esAutorretencion
        ? 'subtotal'
        : retencion.baseCalculo ?? (retencion.clase === 'reteiva' ? 'iva' : 'subtotal'),
    );
  }, [esClaseRetencion, retencion]);

  // Validar cuenta de pasivo guardada en retención SIN borrarla en silencio
  useEffect(() => {
    if (!esClaseRetencion || cuentas.length === 0) return;
    if (cuentaTocada.current) return;
    const codigoActual = cuenta.trim();
    if (!codigoActual) {
      setMapeoInexistente(null);
      return;
    }
    const esDetalle = cuentasDetalle.some((c) => c.codigo === codigoActual);
    if (!esDetalle || retencion?.cuentaExiste === false || retencion?.cuentaEsMovimiento === false) {
      setMapeoInexistente(codigoActual);
    } else {
      setMapeoInexistente(null);
    }
  }, [esClaseRetencion, cuenta, cuentas, cuentasDetalle, retencion]);

  // Validar cuenta de activo en ventas / contrapartida SIN borrarla en silencio
  useEffect(() => {
    if (!esClaseRetencion || cuentasActivo.length === 0) return;
    if (cuentaVentasTocada.current) return;
    const codigoActual = cuentaVentas.trim();
    if (!codigoActual) {
      setMapeoVentasInexistente(null);
      return;
    }
    const esDetalle = cuentasActivoDetalle.some((c) => c.codigo === codigoActual);
    if (!esDetalle || retencion?.cuentaVentasEsMovimiento === false) {
      setMapeoVentasInexistente(codigoActual);
    } else {
      setMapeoVentasInexistente(null);
    }
  }, [esClaseRetencion, cuentaVentas, cuentasActivo, cuentasActivoDetalle, retencion]);

  const baseMinimaUvt = baseMinima.trim() === '' ? null : Number(baseMinima);
  const baseMinimaValida = baseMinimaUvt === null || (Number.isFinite(baseMinimaUvt) && baseMinimaUvt >= 0);
  const baseMinimaMoneda = baseMinimaValida ? baseMinimaEnMoneda(baseMinimaUvt, uvt?.valor ?? null) : null;

  const cuentaEnDetalle = cuentasDetalle.some((c) => c.codigo === cuenta);
  const cuentaComprasEnDetalle = cuentasDetalle.some((c) => c.codigo === cuentaCompras);
  const cuentaDevVentasEnDetalle = cuentasDetalle.some((c) => c.codigo === cuentaDevolucionVentas);
  const cuentaGastosEnDetalle = cuentasDetalle.some((c) => c.codigo === cuentaGastosServicios);
  const cuentaDevComprasEnDetalle = cuentasDetalle.some((c) => c.codigo === cuentaDevolucionCompras);
  const cuentaVentasEnDetalle = cuentasActivoDetalle.some((c) => c.codigo === cuentaVentas);

  // Cargar plantillas de impuestos del país de la organización
  useEffect(() => {
    const fetchTemplates = async () => {
      try {
        const { data, error } = await supabase.rpc('get_tax_templates_by_organization_country', {
          org_id: organizationId,
        });

        if (error) throw error;
        setTemplates(data || []);

        const deLaClase = ((data || []) as TaxTemplate[]).filter(
          (tpl) => esRetencion({ kind: tpl.kind, tax_templates: { code: tpl.code } }) === (clase === 'withholding'),
        );
        if (!editMode && deLaClase.length > 0) {
          setUseTemplate(true);
        }
        setPlantillasCargadas(true);
      } catch (error) {
        console.error('Error al cargar plantillas:', error);
        try {
          const { data: fallbackData, error: fallbackError } = await supabase
            .from('tax_templates')
            .select('*')
            .order('name');

          if (!fallbackError && fallbackData) {
            setTemplates(fallbackData);
          }
        } catch (fallbackErrorFinal) {
          console.error('Error en fallback de plantillas:', fallbackErrorFinal);
        }
        setPlantillasCargadas(true);
      }
    };

    if (organizationId) {
      fetchTemplates();
    }
  }, [organizationId, editMode, clase]);

  // Inicializar formulario con datos del impuesto en edición / duplicación / creación
  useEffect(() => {
    if (editMode && tax) {
      setName(tax.name);
      setRate(tax.rate.toString());
      setDescription(tax.description || '');
      setIsDefault(tax.is_default);
      setIsActive(tax.is_active);
      setTaxIncluded(tax.tax_included || false);
      setSelectedTemplate(tax.template_id);
      setUseTemplate(!!tax.template_id);
    } else if (duplicarDe) {
      setName(tf('nombreCopia', { nombre: duplicarDe.name }));
      setRate(duplicarDe.rate.toString());
      setDescription(duplicarDe.description || '');
      setIsDefault(false);
      setIsActive(true);
      setTaxIncluded(duplicarDe.tax_included || false);
      setSelectedTemplate(duplicarDe.template_id);
      setUseTemplate(false);
    } else {
      setName('');
      setRate('');
      setDescription('');
      setIsDefault(false);
      setIsActive(true);
      setTaxIncluded(false);
      setSelectedTemplate(null);
      setUseTemplate(false);
      setCuenta('');
      setCuentaCompras('');
      setCuentaDevolucionVentas('');
      setCuentaGastosServicios('');
      setCuentaDevolucionCompras('');
      setMostrarTransaccionesIva(false);
      setCuentaVentas('');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editMode, tax, duplicarDe]);

  const plantillas = templates.filter(
    (tpl) => esRetencion({ kind: tpl.kind, tax_templates: { code: tpl.code } }) === esClaseRetencion,
  );
  const plantillaElegida = templates.find(
    (tpl) => tpl.id === (useTemplate ? selectedTemplate : tax?.template_id ?? duplicarDe?.template_id ?? null),
  );
  const tipo = tipoImpuesto(plantillaElegida?.code ?? null, name);
  const esIva = !esClaseRetencion && esImpuestoIva(plantillaElegida?.code ?? null, name);
  const esInc = !esClaseRetencion && tipo === 'inc';
  const tasaNumerica = parseFloat(rate);
  const esExentoSinTarifa = !esClaseRetencion && Number.isFinite(tasaNumerica) && tasaNumerica === 0;

  // Auto-detectar base_calculo = 'iva' para ReteIVA al crear / cambiar plantilla si el usuario no la cambió
  useEffect(() => {
    if (!esClaseRetencion || editMode || esAutorretencion || baseCalculoTocada.current) return;
    if (esPlantillaReteIva(plantillaElegida?.code ?? null, name)) {
      setBaseCalculo('iva');
    } else {
      setBaseCalculo('subtotal');
    }
  }, [esClaseRetencion, editMode, esAutorretencion, plantillaElegida?.code, name]);

  // Leer mapeo contable actual para impuestos (IVA, INC y otros impuestos)
  useEffect(() => {
    if (!open || esClaseRetencion) return;
    if (cuentaTocada.current && cuentaComprasTocada.current) return;
    let cancelado = false;

    const aplicarOpcional = (
      codigo: string | null,
      codigos: Set<string>,
      setVal: (v: string) => void,
      setInv: (v: string | null) => void,
    ) => {
      if (!codigo) {
        setInv(null);
        setVal('');
        return;
      }
      if (codigos.has(codigo)) {
        setInv(null);
        setVal(codigo);
      } else {
        setInv(codigo);
        setVal(codigo);
      }
    };

    const aplicar = (
      codigoVentas: string | null,
      codigoCompras: string | null,
      codigoDevVentas: string | null = null,
      codigoGastos: string | null = null,
      codigoDevCompras: string | null = null,
    ) => {
      if (cancelado) return;
      const codigos = new Set(cuentasDetalle.map((c) => c.codigo));

      if (!cuentaTocada.current) {
        if (codigoVentas) {
          if (codigos.has(codigoVentas)) {
            setMapeoInexistente(null);
            setCuenta(codigoVentas);
          } else {
            setMapeoInexistente(codigoVentas);
            setCuenta(codigoVentas);
          }
        } else if (!editMode) {
          setMapeoInexistente(null);
          const sugerida = esIva
            ? cuentaIvaSugerida(cuentasDetalle)
            : esInc
              ? sugerirCuentaDetalle(cuentasDetalle, PREFIJOS_CUENTA.inc, ['24950501', '24950101'])
              : null;
          setCuenta(sugerida ?? '');
        } else {
          setMapeoInexistente(null);
          setCuenta('');
        }
      }

      if (esIva && !cuentaComprasTocada.current) {
        if (codigoCompras) {
          if (codigos.has(codigoCompras)) {
            setMapeoComprasInexistente(null);
            setCuentaCompras(codigoCompras);
          } else {
            setMapeoComprasInexistente(codigoCompras);
            setCuentaCompras(codigoCompras);
          }
        } else if (!editMode) {
          setMapeoComprasInexistente(null);
          const sugCompras = sugerirCuentaDetalle(cuentasDetalle, PREFIJOS_CUENTA.ivaCompras, ['24085001', '24081001']);
          setCuentaCompras(sugCompras ?? '');
        } else {
          setMapeoComprasInexistente(null);
          setCuentaCompras('');
        }

        aplicarOpcional(codigoDevVentas, codigos, setCuentaDevolucionVentas, setMapeoDevVentasInexistente);
        aplicarOpcional(codigoGastos, codigos, setCuentaGastosServicios, setMapeoGastosInexistente);
        aplicarOpcional(codigoDevCompras, codigos, setCuentaDevolucionCompras, setMapeoDevComprasInexistente);
        if (codigoDevVentas || codigoGastos || codigoDevCompras) {
          setMostrarTransaccionesIva(true);
        }
      }
    };

    if (!editMode || !tax) {
      aplicar(null, null);
      setMapeoCargado(true);
      return;
    }

    const filtro = tax.template_id
      ? `organization_tax_id.eq.${tax.id},tax_template_id.eq.${tax.template_id}`
      : `organization_tax_id.eq.${tax.id}`;

    const leerMapeo = async () => {
      const completo = await supabase
        .from('tax_account_mapping')
        .select('account_code, purchase_account_code, sales_return_account_code, expense_account_code, purchase_return_account_code, organization_tax_id')
        .eq('organization_id', organizationId)
        .eq('is_active', true)
        .or(filtro);

      if (!completo.error) {
        const filas = (completo.data ?? []) as Array<{
          account_code: string;
          purchase_account_code?: string | null;
          sales_return_account_code?: string | null;
          expense_account_code?: string | null;
          purchase_return_account_code?: string | null;
          organization_tax_id: string | null;
        }>;
        const propia = filas.find((f) => f.organization_tax_id === tax.id) ?? filas[0];
        aplicar(
          propia?.account_code ?? null,
          propia?.purchase_account_code ?? null,
          propia?.sales_return_account_code ?? null,
          propia?.expense_account_code ?? null,
          propia?.purchase_return_account_code ?? null,
        );
        if (!cancelado) setMapeoCargado(true);
        return;
      }

      const fallback = await supabase
        .from('tax_account_mapping')
        .select('account_code, organization_tax_id')
        .eq('organization_id', organizationId)
        .eq('is_active', true)
        .or(filtro);

      if (fallback.error) {
        console.error('No se pudo leer el mapeo del impuesto:', fallback.error);
        aplicar(null, null);
        if (!cancelado) setMapeoCargado(true);
        return;
      }
      const filas = (fallback.data ?? []) as Array<{ account_code: string; organization_tax_id: string | null }>;
      const propia = filas.find((f) => f.organization_tax_id === tax.id) ?? filas[0];
      aplicar(propia?.account_code ?? null, null);
      if (!cancelado) setMapeoCargado(true);
    };

    void leerMapeo();

    return () => {
      cancelado = true;
    };
  }, [open, esClaseRetencion, esIva, esInc, cuentas, cuentasDetalle, editMode, tax, organizationId]);

  const applyTemplate = () => {
    if (!selectedTemplate) return;
    const template = plantillas.find((tpl) => tpl.id === selectedTemplate);
    if (template) {
      setName(template.name);
      setRate(template.rate.toString());
      setDescription(template.description || '');
    }
  };

  useEffect(() => {
    if (useTemplate && selectedTemplate) {
      applyTemplate();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedTemplate, useTemplate]);

  // Validación: exige cuentas de detalle (movimiento), nunca cuentas de título
  const isFormValid = () => {
    const ivaListo =
      !esIva ||
      (cuentaEnDetalle &&
        (cuentaCompras.trim() === '' || cuentaComprasEnDetalle) &&
        (cuentaDevolucionVentas.trim() === '' || cuentaDevVentasEnDetalle) &&
        (cuentaGastosServicios.trim() === '' || cuentaGastosEnDetalle) &&
        (cuentaDevolucionCompras.trim() === '' || cuentaDevComprasEnDetalle));
    const otroImpuestoListo =
      esClaseRetencion || esIva || cuenta.trim() === '' || cuentaEnDetalle;
    const retencionLista =
      !esClaseRetencion ||
      (baseMinimaValida &&
        cuentaEnDetalle &&
        (esAutorretencion ? cuentaVentasEnDetalle : cuentaVentas.trim() === '' || cuentaVentasEnDetalle));

    return name.trim() !== '' && !isNaN(parseFloat(rate)) && ivaListo && otroImpuestoListo && retencionLista;
  };

  /**
   * Carga inicial en curso: el PUC todavía no llegó o, en edición de impuestos, el
   * mapeo guardado. Mientras tanto no se evalúan errores de cuenta.
   */
  const hidratandoCuentas =
    cargandoCuentas || (!esClaseRetencion && editMode && !!tax && !mapeoCargado);

  /** Valores editables del formulario, para saber si el usuario cambió algo. */
  const fotoFormulario = JSON.stringify([
    name,
    rate,
    description,
    isDefault,
    isActive,
    taxIncluded,
    selectedTemplate,
    useTemplate,
    cuenta,
    cuentaCompras,
    cuentaDevolucionVentas,
    cuentaGastosServicios,
    cuentaDevolucionCompras,
    cuentaVentas,
    baseMinima,
    baseCalculo,
    esAutorretencion,
  ]);
  const hidratacionLista =
    !cargandoCuentas && plantillasCargadas && (esClaseRetencion || !editMode || !tax || mapeoCargado);

  // En edición, la foto base se toma cuando termina la hidratación. Abrir o cerrar el
  // selector sin cambiar el valor no altera la foto, así que no habilita «Guardar cambios».
  useEffect(() => {
    if (!open || !editMode) return;
    if (!hidratacionLista) return;
    setBaseEdicion((previa) => (previa === null ? fotoFormulario : previa));
  }, [open, editMode, hidratacionLista, fotoFormulario]);

  const sinCambiosEnEdicion = editMode && (baseEdicion === null || baseEdicion === fotoFormulario);

  const handleSave = async () => {
    if (!name.trim()) {
      toast({ title: tf('errorTitulo'), description: tf('validacion.nombre'), variant: 'destructive' });
      return;
    }

    if (parseFloat(rate.toString()) < 0 || parseFloat(rate.toString()) > 100) {
      toast({ title: tf('errorTitulo'), description: tf('validacion.tasa'), variant: 'destructive' });
      return;
    }

    if (esIva && !cuentaEnDetalle) {
      toast({ title: tf('validacion.cuentaTitulo'), description: tf('validacion.cuenta'), variant: 'destructive' });
      return;
    }

    if (esClaseRetencion && !cuentaEnDetalle) {
      toast({
        title: t('formulario.errorConfiguracionTitulo'),
        description: t('formulario.errores.cuenta_de_titulo'),
        variant: 'destructive',
      });
      return;
    }

    if (esClaseRetencion && esAutorretencion && !cuentaVentasEnDetalle) {
      toast({
        title: t('formulario.errorConfiguracionTitulo'),
        description: 'La autorretención en renta requiere una cuenta de activo de detalle (1355xx) como contrapartida.',
        variant: 'destructive',
      });
      return;
    }

    setLoading(true);
    try {
      const { data, error } = await supabase.rpc('manage_organization_tax', {
        p_organization_id: organizationId,
        p_name: name,
        p_rate: parseFloat(rate.toString()),
        p_description: description || null,
        p_is_default: esClaseRetencion ? false : isDefault,
        p_is_active: isActive,
        p_template_id: useTemplate ? selectedTemplate : null,
        p_id: editMode && tax ? tax.id : null,
        p_tax_included: esClaseRetencion ? false : taxIncluded,
        p_kind: clase,
      });

      if (error) {
        throw error;
      }

      if (data && !data.success) {
        throw new Error(data.message || 'Error desconocido al guardar el impuesto');
      }

      const idGuardado: string | null = (data?.id as string | undefined) ?? (editMode && tax ? tax.id : null);

      if (esClaseRetencion && idGuardado) {
        try {
          await configurarRetencion(organizationId, idGuardado, {
            cuenta: cuentaEnDetalle ? cuenta : null,
            baseMinimaUvt,
            cuentaVentas: cuentaVentasEnDetalle ? cuentaVentas : null,
            baseCalculo: esAutorretencion ? 'subtotal' : baseCalculo,
            esAutorretencion,
          });
        } catch (errConfig) {
          console.error('Error al guardar la configuración contable de la retención:', errConfig);
          const mensaje = errConfig instanceof Error ? errConfig.message : String((errConfig as { message?: string })?.message ?? '');
          const codigo = ERRORES_CONFIGURACION.find((c) => mensaje.includes(c));
          toast({
            title: t('formulario.errorConfiguracionTitulo'),
            description: t('formulario.errorConfiguracion', {
              detalle: codigo ? t(`formulario.errores.${codigo}`) : t('formulario.errores.otro'),
            }),
            variant: 'destructive',
          });
          onClose(true);
          return;
        }
      }

      // Vincular cuenta para IVA (generado + descontable) y también para INC / demás impuestos
      if (!esClaseRetencion && idGuardado && cuentaEnDetalle) {
        try {
          await vincularCuentaImpuesto(
            organizationId,
            idGuardado,
            cuenta,
            esIva
              ? {
                  cuentaCompras: cuentaComprasEnDetalle ? cuentaCompras : null,
                  cuentaDevolucionVentas: cuentaDevVentasEnDetalle ? cuentaDevolucionVentas : null,
                  cuentaGastosServicios: cuentaGastosEnDetalle ? cuentaGastosServicios : null,
                  cuentaDevolucionCompras: cuentaDevComprasEnDetalle ? cuentaDevolucionCompras : null,
                }
              : undefined,
          );
        } catch (errConfig) {
          console.error('Error al vincular la cuenta del impuesto:', errConfig);
          const mensaje = errConfig instanceof Error ? errConfig.message : String((errConfig as { message?: string })?.message ?? '');
          const codigo = ERRORES_CONFIGURACION.find((c) => mensaje.includes(c));
          const detalle =
            codigo === 'cuenta_no_existe' || codigo === 'cuenta_de_titulo' || codigo === 'cuenta_no_es_pasivo'
              ? tf(`cuentaErrores.${codigo}`)
              : tf('cuentaErrores.otro');
          toast({ title: tf('cuentaGuardadaSinCuenta'), description: tf('cuentaErrorDetalle', { detalle }), variant: 'destructive' });
          onClose(true);
          return;
        }
      }

      toast({ description: data?.message || tf(editMode ? 'actualizado' : 'creado') });
      onClose(true);
    } catch (error) {
      console.error('Error al guardar el impuesto:', error);
      toast({
        title: tf('errorTitulo'),
        description: error instanceof Error && error.message ? error.message : tf('errorGuardar'),
        variant: 'destructive',
      });
    } finally {
      setLoading(false);
    }
  };

  const dian = esClaseRetencion ? null : codigoDian(plantillaElegida?.code ?? null, name);
  const selectorCuenta = 'h-10 border-line-strong bg-surface';

  const titulo = esClaseRetencion
    ? t(editMode ? 'formulario.editar' : 'formulario.nueva')
    : tf(editMode ? 'editar' : duplicarDe ? 'duplicar' : 'nuevo');
  const descripcionDialogo = editMode && tax
    ? productos !== null && productos !== undefined
      ? tf('subtituloUso', { nombre: tax.name, count: productos })
      : tax.name
    : undefined;

  return (
    <Dialogo
      abierto={open}
      onAbiertoChange={(abierto) => !abierto && !loading && onClose()}
      titulo={titulo}
      descripcion={descripcionDialogo}
      icono={editMode ? Pencil : duplicarDe ? Copy : esClaseRetencion ? Plus : Percent}
      ancho={560}
      primario={{
        etiqueta: tf(editMode ? 'guardarCambios' : 'guardar'),
        onClick: () => void handleSave(),
        cargando: loading,
        deshabilitada: !isFormValid() || hidratandoCuentas || sinCambiosEnEdicion,
      }}
    >
      <div className="flex flex-col gap-4">
        {esClaseRetencion && <AvisoTonal tono="informacion" compacto titulo={t('formulario.nota')} />}

        {!editMode && !duplicarDe && !esClaseRetencion && plantillas.length > 0 && (
          <AvisoTonal tono="informacion" compacto titulo={tf('plantillas.aviso')} />
        )}

        {!editMode && !duplicarDe && (
          <div className="flex flex-col gap-3">
            <label htmlFor="useTemplate" className="flex cursor-pointer items-center gap-2 text-sm text-fg">
              <Checkbox id="useTemplate" checked={useTemplate} onCheckedChange={(checked) => setUseTemplate(!!checked)} />
              {tf('plantillas.usar')}
            </label>

            {useTemplate && (
              <FormField
                etiqueta={plantillas[0]?.country ? tf('plantillas.etiquetaPais', { pais: plantillas[0].country }) : tf('plantillas.etiqueta')}
                ayuda={plantillas.length > 0 ? tf('plantillas.ayuda') : undefined}
              >
                {(c) =>
                  plantillas.length === 0 ? (
                    <p id={c.id} className="rounded-lg border border-line bg-subtle px-3 py-2.5 text-sm text-fg-secondary">
                      {tf('plantillas.sinPlantillas')}
                    </p>
                  ) : (
                    <Select value={selectedTemplate ? String(selectedTemplate) : ''} onValueChange={(v) => setSelectedTemplate(Number(v))}>
                      <SelectTrigger id={c.id} aria-labelledby={c.idEtiqueta} className={selectorCuenta}>
                        <SelectValue placeholder={tf('plantillas.elegir')} />
                      </SelectTrigger>
                      <SelectContent>
                        {plantillas.map((template) => (
                          <SelectItem key={template.id} value={String(template.id)}>
                            {template.name} ({template.rate}%)
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )
                }
              </FormField>
            )}
          </div>
        )}

        <FormField etiqueta={tf('nombre')} obligatorio>
          {(c) => (
            <Input
              {...c}
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="h-10"
              placeholder={tf('nombreEjemplo')}
            />
          )}
        </FormField>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <FormField etiqueta={tf('tasa')} obligatorio ayuda={tf('tasaAyuda')}>
            {(c) => (
              <Input
                {...c}
                type="number"
                min="0"
                max="100"
                step="0.001"
                value={rate}
                onChange={(e) => setRate(e.target.value)}
                className="h-10 tabular-nums"
                placeholder={tf('tasaEjemplo')}
              />
            )}
          </FormField>

          {!esClaseRetencion && (
            <FormField etiqueta={tf('codigoDian')} ayuda={tf('codigoDianAyuda')}>
              {(c) => (
                <div
                  id={c.id}
                  aria-labelledby={c.idEtiqueta}
                  className="flex h-10 items-center rounded-md border border-line bg-subtle px-3 text-sm text-fg-secondary"
                >
                  {dian
                    ? tf('codigoDianValor', { codigo: dian, tipo: tf(`tipos.${tipo}`) })
                    : tf('codigoDianNinguno')}
                </div>
              )}
            </FormField>
          )}
        </div>

        <FormField etiqueta={tf('descripcion')}>
          {(c) => (
            <Textarea
              {...c}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="min-h-[72px] resize-none"
              placeholder={tf('descripcionEjemplo')}
            />
          )}
        </FormField>

        {/* IVA: doble cuenta de detalle (generado en ventas 240805xx + descontable en compras 240810xx) */}
        {esIva && (
          <div className="flex flex-col gap-4">
            <FormField
              etiqueta={tf('cuentaIvaVentas')}
              obligatorio
              ayuda={tf('cuentaIvaVentasAyuda')}
              error={
                hidratandoCuentas
                  ? null
                  : mapeoInexistente
                    ? tf('cuentaIvaInexistente', { cuenta: mapeoInexistente })
                    : !cuentaIvaSugerida(cuentasDetalle) && !cuentaEnDetalle
                      ? tf('cuentaIvaSinDetalle')
                      : null
              }
            >
              {(c) => (
                <ComboboxCuentaContable
                  id={c.id}
                  ariaLabelledBy={c.idEtiqueta}
                  ariaDescribedBy={c['aria-describedby']}
                  ariaInvalid={!!c['aria-invalid']}
                  valor={hidratandoCuentas || cuentaEnDetalle ? cuenta : ''}
                  cuentaInvalida={hidratandoCuentas ? null : mapeoInexistente}
                  cuentas={cuentasDetalle}
                  prefijosPrioritarios={PREFIJOS_CUENTA.ivaVentas}
                  placeholder={tf('elegirCuenta')}
                  onCambiar={(v) => {
                    cuentaTocada.current = true;
                    setMapeoInexistente(null);
                    setCuenta(v);
                  }}
                />
              )}
            </FormField>

            <FormField
              etiqueta={tf('cuentaIvaCompras')}
              ayuda={tf('cuentaIvaComprasAyuda')}
              error={
                !hidratandoCuentas && mapeoComprasInexistente
                  ? tf('cuentaIvaInexistente', { cuenta: mapeoComprasInexistente })
                  : null
              }
            >
              {(c) => (
                <ComboboxCuentaContable
                  id={c.id}
                  ariaLabelledBy={c.idEtiqueta}
                  ariaDescribedBy={c['aria-describedby']}
                  ariaInvalid={!!c['aria-invalid']}
                  valor={hidratandoCuentas || cuentaComprasEnDetalle ? cuentaCompras : ''}
                  cuentaInvalida={hidratandoCuentas ? null : mapeoComprasInexistente}
                  cuentas={cuentasDetalle}
                  prefijosPrioritarios={PREFIJOS_CUENTA.ivaCompras}
                  placeholder={tf('elegirCuenta')}
                  permitirLimpiar
                  onCambiar={(v) => {
                    cuentaComprasTocada.current = true;
                    setMapeoComprasInexistente(null);
                    setCuentaCompras(v);
                  }}
                />
              )}
            </FormField>

            <div className="rounded-lg border border-line bg-subtle/40 p-3">
              <button
                type="button"
                onClick={() => setMostrarTransaccionesIva((v) => !v)}
                aria-expanded={mostrarTransaccionesIva}
                className="flex w-full items-center justify-between gap-2 text-left text-sm font-medium text-fg"
              >
                <span>{tf('cuentasIvaTransaccionesTitulo')}</span>
                <span className="text-xs text-fg-secondary">
                  {mostrarTransaccionesIva ? tf('ocultar') : tf('mostrar')}
                </span>
              </button>
              <p className="mt-1 text-xs text-fg-secondary">{tf('cuentasIvaTransaccionesAyuda')}</p>

              {mostrarTransaccionesIva && (
                <div className="mt-3 flex flex-col gap-3">
                  <FormField
                    etiqueta={tf('cuentaIvaDevVentas')}
                    ayuda={tf('cuentaIvaDevVentasAyuda')}
                    error={
                      !hidratandoCuentas && mapeoDevVentasInexistente
                        ? tf('cuentaIvaInexistente', { cuenta: mapeoDevVentasInexistente })
                        : null
                    }
                  >
                    {(c) => (
                      <ComboboxCuentaContable
                        id={c.id}
                        ariaLabelledBy={c.idEtiqueta}
                        ariaDescribedBy={c['aria-describedby']}
                        ariaInvalid={!!c['aria-invalid']}
                        valor={hidratandoCuentas || cuentaDevVentasEnDetalle ? cuentaDevolucionVentas : ''}
                        cuentaInvalida={hidratandoCuentas ? null : mapeoDevVentasInexistente}
                        cuentas={cuentasDetalle}
                        prefijosPrioritarios={PREFIJOS_CUENTA.ivaDevolucionVentas}
                        placeholder={tf('elegirCuenta')}
                        permitirLimpiar
                        onCambiar={(v) => {
                          cuentaComprasTocada.current = true;
                          setMapeoDevVentasInexistente(null);
                          setCuentaDevolucionVentas(v);
                        }}
                      />
                    )}
                  </FormField>

                  <FormField
                    etiqueta={tf('cuentaIvaGastosServicios')}
                    ayuda={tf('cuentaIvaGastosServiciosAyuda')}
                    error={
                      !hidratandoCuentas && mapeoGastosInexistente
                        ? tf('cuentaIvaInexistente', { cuenta: mapeoGastosInexistente })
                        : null
                    }
                  >
                    {(c) => (
                      <ComboboxCuentaContable
                        id={c.id}
                        ariaLabelledBy={c.idEtiqueta}
                        ariaDescribedBy={c['aria-describedby']}
                        ariaInvalid={!!c['aria-invalid']}
                        valor={hidratandoCuentas || cuentaGastosEnDetalle ? cuentaGastosServicios : ''}
                        cuentaInvalida={hidratandoCuentas ? null : mapeoGastosInexistente}
                        cuentas={cuentasDetalle}
                        prefijosPrioritarios={PREFIJOS_CUENTA.ivaGastosServicios}
                        placeholder={tf('elegirCuenta')}
                        permitirLimpiar
                        onCambiar={(v) => {
                          cuentaComprasTocada.current = true;
                          setMapeoGastosInexistente(null);
                          setCuentaGastosServicios(v);
                        }}
                      />
                    )}
                  </FormField>

                  <FormField
                    etiqueta={tf('cuentaIvaDevCompras')}
                    ayuda={tf('cuentaIvaDevComprasAyuda')}
                    error={
                      !hidratandoCuentas && mapeoDevComprasInexistente
                        ? tf('cuentaIvaInexistente', { cuenta: mapeoDevComprasInexistente })
                        : null
                    }
                  >
                    {(c) => (
                      <ComboboxCuentaContable
                        id={c.id}
                        ariaLabelledBy={c.idEtiqueta}
                        ariaDescribedBy={c['aria-describedby']}
                        ariaInvalid={!!c['aria-invalid']}
                        valor={hidratandoCuentas || cuentaDevComprasEnDetalle ? cuentaDevolucionCompras : ''}
                        cuentaInvalida={hidratandoCuentas ? null : mapeoDevComprasInexistente}
                        cuentas={cuentasDetalle}
                        prefijosPrioritarios={PREFIJOS_CUENTA.ivaDevolucionCompras}
                        placeholder={tf('elegirCuenta')}
                        permitirLimpiar
                        onCambiar={(v) => {
                          cuentaComprasTocada.current = true;
                          setMapeoDevComprasInexistente(null);
                          setCuentaDevolucionCompras(v);
                        }}
                      />
                    )}
                  </FormField>
                </div>
              )}
            </div>
          </div>
        )}

        {/* INC y demás impuestos (IBUA, otros) con combobox de cuenta contable */}
        {!esClaseRetencion && !esIva && (
          <FormField
            etiqueta={esInc ? tf('cuentaInc') : tf('cuentaOtroImpuesto')}
            ayuda={esInc ? tf('cuentaIncAyuda') : tf('cuentaOtroImpuestoAyuda')}
            error={
              !hidratandoCuentas && mapeoInexistente
                ? tf('cuentaRetencionInexistente', { cuenta: mapeoInexistente })
                : null
            }
          >
            {(c) => (
              <ComboboxCuentaContable
                id={c.id}
                ariaLabelledBy={c.idEtiqueta}
                ariaDescribedBy={c['aria-describedby']}
                ariaInvalid={!!c['aria-invalid']}
                valor={hidratandoCuentas || cuentaEnDetalle ? cuenta : ''}
                cuentaInvalida={hidratandoCuentas ? null : mapeoInexistente}
                cuentas={cuentasDetalle}
                prefijosPrioritarios={esInc ? PREFIJOS_CUENTA.inc : PREFIJOS_CUENTA.otroImpuesto}
                placeholder={tf('elegirCuenta')}
                permitirLimpiar={esExentoSinTarifa || !esInc}
                onCambiar={(v) => {
                  cuentaTocada.current = true;
                  setMapeoInexistente(null);
                  setCuenta(v);
                }}
              />
            )}
          </FormField>
        )}

        {/* Retenciones y Autorretención en Renta (Art. 114-1 E.T.) */}
        {esClaseRetencion && (
          <div className="flex flex-col gap-4">
            <SettingGroup etiqueta={t('formulario.tipoOperacion')}>
              <SettingRow
                titulo={t('formulario.esAutorretencion')}
                descripcion={t('formulario.esAutorretencionAyuda')}
                htmlFor="esAutorretencion"
              >
                <Switch
                  id="esAutorretencion"
                  checked={esAutorretencion}
                  onCheckedChange={(checked) => {
                    setEsAutorretencion(checked);
                    if (checked) {
                      setBaseCalculo('subtotal');
                    }
                  }}
                />
              </SettingRow>
            </SettingGroup>

            {esAutorretencion && (
              <AvisoTonal
                tono="informacion"
                compacto
                titulo={t('formulario.autorretencionNotaTitulo')}
                descripcion={t('formulario.autorretencionNota')}
              />
            )}

            <FormField
              etiqueta={esAutorretencion ? t('formulario.cuentaAutorretencionCredito') : t('formulario.cuentaCompras')}
              obligatorio
              ayuda={esAutorretencion ? t('formulario.cuentaAutorretencionCreditoAyuda') : t('formulario.cuentaAyuda')}
              error={
                !hidratandoCuentas && mapeoInexistente
                  ? tf('cuentaRetencionInexistente', { cuenta: mapeoInexistente })
                  : null
              }
            >
              {(c) => (
                <ComboboxCuentaContable
                  id={c.id}
                  ariaLabelledBy={c.idEtiqueta}
                  ariaDescribedBy={c['aria-describedby']}
                  ariaInvalid={!!c['aria-invalid']}
                  valor={hidratandoCuentas || cuentaEnDetalle ? cuenta : ''}
                  cuentaInvalida={hidratandoCuentas ? null : mapeoInexistente}
                  cuentas={cuentasDetalle}
                  prefijosPrioritarios={
                    esAutorretencion
                      ? PREFIJOS_CUENTA.autorretencionCredito
                      : PREFIJOS_CUENTA.retencionCompras
                  }
                  placeholder={tf('elegirCuenta')}
                  onCambiar={(v) => {
                    cuentaTocada.current = true;
                    setMapeoInexistente(null);
                    setCuenta(v);
                  }}
                />
              )}
            </FormField>

            <FormField
              etiqueta={esAutorretencion ? t('formulario.cuentaAutorretencionDebito') : t('formulario.cuentaVentas')}
              obligatorio={esAutorretencion}
              ayuda={esAutorretencion ? t('formulario.cuentaAutorretencionDebitoAyuda') : t('formulario.cuentaVentasAyuda')}
              error={
                !hidratandoCuentas && mapeoVentasInexistente
                  ? tf('cuentaRetencionInexistente', { cuenta: mapeoVentasInexistente })
                  : null
              }
            >
              {(c) => (
                <ComboboxCuentaContable
                  id={c.id}
                  ariaLabelledBy={c.idEtiqueta}
                  ariaDescribedBy={c['aria-describedby']}
                  ariaInvalid={!!c['aria-invalid']}
                  valor={hidratandoCuentas || cuentaVentasEnDetalle ? cuentaVentas : ''}
                  cuentaInvalida={hidratandoCuentas ? null : mapeoVentasInexistente}
                  cuentas={cuentasActivoDetalle}
                  prefijosPrioritarios={
                    esAutorretencion
                      ? PREFIJOS_CUENTA.autorretencionDebito
                      : PREFIJOS_CUENTA.retencionVentas
                  }
                  placeholder={tf('elegirCuenta')}
                  permitirLimpiar={!esAutorretencion}
                  onCambiar={(v) => {
                    cuentaVentasTocada.current = true;
                    setMapeoVentasInexistente(null);
                    setCuentaVentas(v);
                  }}
                />
              )}
            </FormField>

            {!esAutorretencion && (
              <FormField
                etiqueta={t('formulario.baseCalculo')}
                ayuda={
                  baseCalculo === 'iva'
                    ? t('formulario.baseCalculoIvaAyuda')
                    : t('formulario.baseCalculoSubtotalAyuda')
                }
              >
                {(c) => (
                  <Select
                    value={baseCalculo}
                    onValueChange={(v) => {
                      baseCalculoTocada.current = true;
                      setBaseCalculo(v === 'iva' ? 'iva' : 'subtotal');
                    }}
                  >
                    <SelectTrigger id={c.id} aria-labelledby={c.idEtiqueta} className={selectorCuenta}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="subtotal">{t('formulario.baseCalculoSubtotal')}</SelectItem>
                      <SelectItem value="iva">{t('formulario.baseCalculoIva')}</SelectItem>
                    </SelectContent>
                  </Select>
                )}
              </FormField>
            )}

            {!esAutorretencion && (
              <FormField
                etiqueta={t('formulario.baseMinima')}
                error={!baseMinimaValida ? t('formulario.errores.base_minima_invalida') : null}
                ayuda={
                  baseMinimaMoneda !== null && uvt && formatearUvt
                    ? t('formulario.baseMinimaEquivale', { valor: formatearUvt(baseMinimaMoneda), anio: uvt.anio })
                    : t('formulario.baseMinimaAyuda')
                }
              >
                {(c) => (
                  <Input
                    {...c}
                    value={baseMinima}
                    onChange={(e) => setBaseMinima(e.target.value.replace(/[^0-9.]/g, ''))}
                    placeholder={t('formulario.baseMinimaPlaceholder')}
                    type="text"
                    inputMode="decimal"
                    className="h-10"
                  />
                )}
              </FormField>
            )}
          </div>
        )}

        <SettingGroup etiqueta={tf('opciones')}>
          <SettingRow titulo={tf(esClaseRetencion ? 'activaRetencion' : 'activo')} htmlFor="isActive">
            <Switch id="isActive" checked={isActive} onCheckedChange={setIsActive} />
          </SettingRow>
          {!esClaseRetencion && (
            <>
              <SettingRow titulo={tf('predeterminado')} descripcion={tf('predeterminadoAyuda')} htmlFor="isDefault">
                <Switch id="isDefault" checked={isDefault} onCheckedChange={setIsDefault} />
              </SettingRow>
              <SettingRow titulo={tf('incluido')} descripcion={tf('incluidoAyuda')} htmlFor="taxIncluded">
                <Switch id="taxIncluded" checked={taxIncluded} onCheckedChange={setTaxIncluded} />
              </SettingRow>
            </>
          )}
        </SettingGroup>
      </div>
    </Dialogo>
  );
};

/** 24080501 si existe en detalle; si no la primera de detalle bajo 240805 y luego bajo 2408. */
export function cuentaIvaSugerida(cuentas: Array<{ codigo: string }>): string | null {
  const codigos = cuentas.map((c) => c.codigo).sort();
  if (codigos.includes('24080501')) return '24080501';
  if (codigos.includes('2408')) return '2408';
  return codigos.find((c) => c.startsWith('240805')) ?? codigos.find((c) => c.startsWith('2408')) ?? null;
}

export default TaxForm;
