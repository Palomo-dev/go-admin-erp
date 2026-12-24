'use client';

import { useState, useEffect, useRef } from 'react';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabase/config';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RichTextEditor } from '@/components/shared/RichTextEditor';
import { useToast, toastSuccess, toastError } from '@/components/ui/use-toast';
import { ToastAction } from '@/components/ui/toast';
import { PhoneInput, mensajeErrorTelefono } from '@/components/kit/PhoneInput';
import { MergeModal } from './MergeModal';
import { CompanyContactsManager, type PendingContact } from '@/components/clientes/CompanyContactsManager';
import { useKitT } from '@/components/kit/useIdiomaKit';
import { useEtiquetasCatalogo } from './useEtiquetasCatalogo';
import LocationSelector, { type LocationData } from '@/components/common/LocationSelector';
import { cn } from '@/utils/Utils';
import { User, Mail, Phone, MapPin, FileText, Tag, Building2, CreditCard, Users, Loader2, Save, X, Check, Camera, ChevronDown, Search } from 'lucide-react';
import { DetailSkeleton } from '@/components/common/PageSkeletons';
import { UserAvatar } from '@/components/app-layout/Header/GlobalSearch/UserAvatar';
import { HabeasDataCheckbox } from '@/components/shared/DianLookupButton';
import type { DianNormalizedData } from '@/lib/services/dianLookupService';
import { buildCustomerInsert, type CustomerFormValues } from '@/lib/services/customers/customerPayload';
import { correoFacturaParaGuardar, dvAutomatico, esTipoNit, validarCorreoFactura } from '@/lib/clientes/facturacionElectronica';

interface ClientFormProps {
  organizationId: number;
  branchId?: number;
  clientId?: string; // Si se proporciona, es modo edición
  mode?: 'create' | 'edit';
  /** Cuando se provee, tras crear/actualizar se llama en lugar de navegar (uso en diálogos) */
  onSuccess?: (customer: ClienteGuardado) => void;
  /** Callback para el botón cancelar cuando se usa embebido */
  onCancel?: () => void;
  /** Modo embebido: oculta redirecciones y usa callbacks (para diálogos) */
  embedded?: boolean;
  /**
   * Valores iniciales (solo en creación). Los usa el asistente para abrir
   * ESTE mismo formulario con lo que entendió del mensaje: persona/empresa,
   * documento, teléfono… El usuario revisa y guarda como siempre.
   */
  initialValues?: Partial<CustomerFormValues>;
}

type DocumentType = string;

interface DocumentTypeOption {
  value: DocumentType;
  label: string;
  forCompany: boolean;
  forPerson: boolean;
}

/** Fila de `customers` que se devuelve a `onSuccess` (creada o actualizada). */
type ClienteGuardado = { id: string; [campo: string]: unknown };

/** Cliente existente con el mismo documento o correo (fila de `customers`). */
interface ClienteDuplicado {
  id: string;
  first_name: string;
  last_name: string;
  email?: string;
  doc_number?: string;
  phone?: string | null;
  address?: string | null;
  notes?: string | null;
  roles?: string[];
}

/** Mensaje de un error de Supabase o de JS; cadena vacía si no trae. */
/** El correo ya pertenece a otro cliente de la organización (índice único unique_customer_email_per_org). */
export function esCorreoDuplicado(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: string; message?: string; details?: string };
  return /unique_customer_email_per_org/.test(`${e.message ?? ''} ${e.details ?? ''}`) || (e.code === '23505' && /email/i.test(`${e.message ?? ''} ${e.details ?? ''}`));
}

const MENSAJE_CORREO_DUPLICADO = 'Ya existe un cliente con ese correo en esta organización. No se puede crear otro con el mismo correo: usa el cliente existente o cambia el correo.';

function mensajeDe(err: unknown): string {
  if (esCorreoDuplicado(err)) return MENSAJE_CORREO_DUPLICADO;
  if (err && typeof err === 'object' && 'message' in err && typeof err.message === 'string') return err.message;
  return '';
}

type CustomerType = 'person' | 'company';

const fallbackDocumentTypes: DocumentTypeOption[] = [
  { value: 'national_id', label: 'Documento nacional', forCompany: false, forPerson: true },
  { value: 'tax_id', label: 'ID Tributario / Fiscal', forCompany: true, forPerson: true },
  { value: 'passport', label: 'Pasaporte', forCompany: false, forPerson: true },
  { value: 'foreign_id', label: 'ID Extranjero', forCompany: false, forPerson: true },
  { value: 'other', label: 'Otro', forCompany: true, forPerson: true }
];

export function ClientForm({ organizationId, branchId, clientId, mode = 'create', onSuccess, onCancel, embedded = false, initialValues }: ClientFormProps) {
  const { toast } = useToast();
  const router = useRouter();
  const t = useTranslations('clientes.formulario');
  const tFact = useTranslations('clientesFacturacion');
  const tk = useKitT();
  const etiquetas = useEtiquetasCatalogo();
  const isEditMode = mode === 'edit' && !!clientId;
  
  // Estados del formulario
  const [formData, setFormData] = useState({
    firstName: initialValues?.firstName ?? '',
    lastName: initialValues?.lastName ?? '',
    email: initialValues?.email ?? '',
    phone: initialValues?.phone ?? '',
    documentType: (initialValues?.documentType ?? '') as DocumentType,
    documentNumber: initialValues?.documentNumber ?? '',
    dv: initialValues?.dv ?? '',
    companyName: initialValues?.companyName ?? '',
    tradeName: initialValues?.tradeName ?? '',
    address: initialValues?.address ?? '',
    municipalityId: (initialValues?.municipalityId ?? '') as string,
    notes: initialValues?.notes ?? '',
    tags: initialValues?.tags ?? '',
    billingEmail: initialValues?.billingEmail ?? '',
  });
  const [locationData, setLocationData] = useState<LocationData>({
    country: '',
    countryCode: '',
    state: '',
    stateCode: '',
    city: '',
    municipalityId: '',
  });

  // Tipo de cliente: persona o empresa
  const [customerType, setCustomerType] = useState<CustomerType>(initialValues?.customerType ?? 'person');
  // Empresa padre (para clientes persona vinculados a una empresa)
  const [parentCustomerId, setParentCustomerId] = useState<string>('');
  const [companies, setCompanies] = useState<{id: string; name: string | null}[]>([]);
  // Tipos de documento según país de la organización
  const [documentTypes, setDocumentTypes] = useState<DocumentTypeOption[]>(fallbackDocumentTypes);
  
  // Estados para roles seleccionados (desde catálogo)
  const [selectedRoles, setSelectedRoles] = useState<string[]>(initialValues?.roles?.length ? initialValues.roles : ['cliente', 'huesped']);
  const [customerRoles, setCustomerRoles] = useState<{code: string; label: string; description: string; is_default: boolean}[]>([]);
  
  // Estados para responsabilidades fiscales
  const [selectedFiscal, setSelectedFiscal] = useState<string[]>(initialValues?.fiscalResponsibilities?.length ? initialValues.fiscalResponsibilities : ['R-99-PN']);
  const [fiscalOptions, setFiscalOptions] = useState<{code: string; description: string}[]>([]);
  
  
  // Estados de carga y error
  const [loading, setLoading] = useState(false);
  const [loadingData, setLoadingData] = useState(isEditMode); // Solo carga inicial en modo edición
  const [error, setError] = useState('');
  const [duplicateFound, setDuplicateFound] = useState(false);
  const [duplicateClient, setDuplicateClient] = useState<ClienteDuplicado | null>(null);
  const [, setOriginalData] = useState<unknown>(null); // Para auditoría en edición
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const avatarInputRef = useRef<HTMLInputElement>(null);
  const [pendingContacts, setPendingContacts] = useState<PendingContact[]>([]);

  // Autorizacion de tratamiento de datos (Habeas Data - Ley 1581/2012)
  const [habeasDataAuth, setHabeasDataAuth] = useState(true);

  const [openSections, setOpenSections] = useState({
    personal: true,
    contact: true,
    classification: true,
    additional: true,
  });

  const toggleSection = (section: keyof typeof openSections) => {
    setOpenSections(prev => ({ ...prev, [section]: !prev[section] }));
  };
  
  // Cargar catálogos de roles y responsabilidades fiscales
  useEffect(() => {
    async function loadCatalogs() {
      const [rolesRes, fiscalRes] = await Promise.all([
        supabase.from('customer_roles').select('code, label, description, is_default').order('sort_order'),
        supabase.from('dian_fiscal_responsibilities').select('code, description').order('sort_order'),
      ]);
      if (rolesRes.data) setCustomerRoles(rolesRes.data);
      if (fiscalRes.data) setFiscalOptions(fiscalRes.data);
    }
    loadCatalogs();
  }, []);

  // Cargar tipos de documento según el país de la organización
  useEffect(() => {
    async function loadDocumentTypes() {
      try {
        const { data: org } = await supabase
          .from('organizations')
          .select('country_code')
          .eq('id', organizationId)
          .single();
        const countryCode = org?.country_code || 'GEN';
        let { data: types } = await supabase
          .from('country_identification_types')
          .select('code, name, for_company, for_person')
          .eq('country_code', countryCode)
          .eq('is_active', true)
          .order('sort_order');
        if (!types || types.length === 0) {
          const { data: genTypes } = await supabase
            .from('country_identification_types')
            .select('code, name, for_company, for_person')
            .eq('country_code', 'GEN')
            .eq('is_active', true)
            .order('sort_order');
          types = genTypes;
        }
        if (types && types.length > 0) {
          setDocumentTypes(types.map(t => ({
            value: t.code,
            label: t.name,
            forCompany: t.for_company,
            forPerson: t.for_person,
          })));
        }
      } catch (err) {
        console.error('Error cargando tipos de documento:', err);
      }
    }
    loadDocumentTypes();
  }, [organizationId]);

  // Cargar empresas de la organización (posibles clientes padre)
  useEffect(() => {
    async function loadCompanies() {
      const { data } = await supabase
        .from('customers')
        .select('id, company_name, trade_name, full_name')
        .eq('organization_id', organizationId)
        .eq('customer_type', 'company')
        .order('company_name');
      if (data) {
        setCompanies(
          data
            .filter(c => !clientId || c.id !== clientId)
            .map(c => ({ id: c.id, name: c.company_name || c.trade_name || c.full_name || null }))
        );
      }
    }
    loadCompanies();
  }, [organizationId, clientId]);

  // Filtrar tipos de documento según tipo de cliente
  const visibleDocumentTypes = documentTypes.filter(t =>
    customerType === 'company' ? t.forCompany : t.forPerson
  );

  // Ajustar tipo de documento por defecto cuando cambia el tipo de cliente
  useEffect(() => {
    if (visibleDocumentTypes.length === 0) return;
    const stillValid = visibleDocumentTypes.some(t => t.value === formData.documentType);
    if (!stillValid) {
      setFormData(prev => ({ ...prev, documentType: visibleDocumentTypes[0].value }));
    }
  }, [customerType, documentTypes]);

  // Cargar datos del cliente en modo edición
  useEffect(() => {
    if (!isEditMode || !clientId) return;
    
    async function loadClientData() {
      try {
        setLoadingData(true);
        setError('');
        
        const { data: clientData, error: clientError } = await supabase
          .from('customers')
          .select('*')
          .eq('id', clientId)
          .single();
        
        if (clientError) throw clientError;
        if (!clientData) throw new Error(t('avisos.clienteNoEncontrado'));
        
        // Guardar datos originales para auditoría
        setOriginalData(clientData);
        
        // Cargar datos en el formulario
        setFormData({
          firstName: clientData.first_name || '',
          lastName: clientData.last_name || '',
          email: clientData.email || '',
          phone: clientData.phone || '',
          documentType: (clientData.identification_type as DocumentType) || '',
          documentNumber: clientData.identification_number || '',
          dv: clientData.dv != null ? String(clientData.dv) : '',
          companyName: clientData.company_name || '',
          tradeName: clientData.trade_name || '',
          address: clientData.address || '',
          municipalityId: clientData.fiscal_municipality_id || '',
          notes: clientData.notes || '',
          tags: clientData.tags ? clientData.tags.join(', ') : '',
          billingEmail: clientData.billing_email || '',
        });
        setCustomerType((clientData.customer_type as CustomerType) || 'person');
        setParentCustomerId(clientData.parent_customer_id || '');
        
        // Si tiene municipio, cargar datos de ubicación
        if (clientData.fiscal_municipality_id) {
          const { data: muni } = await supabase
            .from('municipalities')
            .select('id, name, state_name, state_code, country_code')
            .eq('id', clientData.fiscal_municipality_id)
            .single();
          if (muni) {
            const { data: country } = await supabase
              .from('countries')
              .select('name')
              .eq('code', muni.country_code)
              .single();
            setLocationData({
              country: country?.name || '',
              countryCode: muni.country_code || '',
              state: muni.state_name || '',
              stateCode: muni.state_code || '',
              city: muni.name || '',
              municipalityId: muni.id,
            });
          }
        }
        
        // Cargar avatar, roles y fiscal
        setAvatarUrl(clientData.avatar_url || null);
        setSelectedRoles(clientData.roles || ['cliente', 'huesped']);
        setSelectedFiscal(clientData.fiscal_responsibilities || ['R-99-PN']);
        
      } catch (err) {
        console.error('Error al cargar datos del cliente:', err);
        setError(t('avisos.cargaCliente', { detalle: mensajeDe(err) }));
        toast({
          title: t('avisos.errorCargarDatos'),
          description: mensajeDe(err) || t('avisos.errorInesperado'),
          variant: "destructive",
        });
      } finally {
        setLoadingData(false);
      }
    }
    
    loadClientData();
  }, [clientId, isEditMode]);
  
  // DV automático (módulo 11 DIAN, `dvAutomatico`): con NIT se calcula del número; nunca a mano.
  const nitSeleccionado = esTipoNit(formData.documentType);
  useEffect(() => {
    if (!nitSeleccionado) return;
    const dv = dvAutomatico(formData.documentType, formData.documentNumber);
    const texto = dv === null ? '' : String(dv);
    setFormData(prev => (prev.dv === texto ? prev : { ...prev, dv: texto }));
  }, [nitSeleccionado, formData.documentType, formData.documentNumber]);

  // Correo de factura: la misma validación que el diálogo «Editar datos de facturación».
  const correoFacturaInvalido = validarCorreoFactura(formData.billingEmail) === 'invalido';

  // Funciones de manejo de cambios en los campos
  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    const { name, value } = e.target;
    setFormData(prev => ({ ...prev, [name]: value }));
  };

  // Autocompletar formulario con datos de DIAN/RUES
  const handleDianResult = (data: DianNormalizedData) => {
    const updates: Partial<typeof formData> = {};

    // Si es empresa (NIT), llenar razon social; si es persona, llenar nombres
    if (customerType === 'company' || formData.documentType === 'tax_id') {
      if (data.name) updates.companyName = data.name;
    } else {
      // Intentar separar nombre completo en first/last name
      if (data.name) {
        const partes = data.name.trim().split(/\s+/);
        if (partes.length >= 2) {
          updates.firstName = partes[0];
          updates.lastName = partes.slice(1).join(' ');
        } else {
          updates.firstName = data.name;
        }
      }
    }

    if (data.dv) updates.dv = data.dv;
    if (data.email) updates.email = data.email;
    if (data.phone) updates.phone = data.phone;
    if (data.address) updates.address = data.address;
    if (data.city) {
      // Actualizar ciudad en locationData si existe
      setLocationData(prev => ({ ...prev, city: data.city!, state: data.state || prev.state }));
    }

    if (Object.keys(updates).length > 0) {
      setFormData(prev => ({ ...prev, ...updates }));
    }

    // Actualizar responsabilidades fiscales si vienen
    if (data.fiscalResponsibilities && data.fiscalResponsibilities.length > 0) {
      setSelectedFiscal(data.fiscalResponsibilities);
    }
  };

  // Consultar DIAN/RUES (usada por onBlur y por el boton)
  const [consultandoDian, setConsultandoDian] = useState(false);
  const consultarDocumento = async (docNumber?: string) => {
    const numero = docNumber || formData.documentNumber;
    if (!numero || numero.length < 4 || !habeasDataAuth) return;
    setConsultandoDian(true);
    try {
      const res = await fetch('/api/dian/lookup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          documentType: formData.documentType,
          documentNumber: numero,
          organizationId,
        }),
      });
      const json = await res.json();
      if (json.success && json.data) {
        handleDianResult(json.data);
        toastSuccess(t('avisos.autocompletado'), json.fromCache ? t('avisos.datosDianCache') : t('avisos.datosDian'));
      } else if (json.error) {
        toastError(t('avisos.sinResultados'), json.error);
      }
    } catch (err) {
      console.error('Error consulta DIAN:', err);
      toastError(t('avisos.error'), t('avisos.errorDian'));
    } finally {
      setConsultandoDian(false);
    }
  };
  
  
  const handleRoleToggle = (role: string, checked: boolean) => {
    if (checked) {
      setSelectedRoles(prev => [...prev, role]);
    } else {
      setSelectedRoles(prev => prev.filter(r => r !== role));
    }
  };

  const handleAvatarUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      toast({ title: t('avisos.error'), description: t('avisos.soloImagenes'), variant: 'destructive' });
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      toast({ title: t('avisos.error'), description: t('avisos.imagenGrande'), variant: 'destructive' });
      return;
    }

    if (!isEditMode || !clientId) {
      // En modo creación, guardar el file para subir después del insert
      const previewUrl = URL.createObjectURL(file);
      setAvatarUrl(previewUrl);
      avatarInputRef.current?.setAttribute('data-pending-file', 'true');
      return;
    }

    setUploadingAvatar(true);
    try {
      const ext = file.name.split('.').pop();
      const filePath = `customers/${clientId}/avatar.${ext}`;
      const { error: upErr } = await supabase.storage.from('profiles').upload(filePath, file, { upsert: true });
      if (upErr) throw upErr;
      const { data: { publicUrl } } = supabase.storage.from('profiles').getPublicUrl(filePath);
      const newUrl = `${publicUrl}?t=${Date.now()}`;
      await supabase.from('customers').update({ avatar_url: newUrl }).eq('id', clientId);
      setAvatarUrl(newUrl);
      toast({ title: t('avisos.avatarActualizado') });
    } catch (err) {
      toast({ title: t('avisos.error'), description: mensajeDe(err), variant: 'destructive' });
    } finally {
      setUploadingAvatar(false);
      if (avatarInputRef.current) avatarInputRef.current.value = '';
    }
  };
  
  // Verificar duplicados
  const checkDuplicates = async () => {
    if (!formData.documentNumber && !formData.email) return false;
    
    try {
      // Buscar por documento
      if (formData.documentNumber) {
        const { data: docResults, error: docError } = await supabase
          .from('customers')
          .select('*')
          .eq('organization_id', organizationId)
          .eq('doc_number', formData.documentNumber)
          .limit(1);
          
        if (docError) throw docError;
        if (docResults && docResults.length > 0) {
          setDuplicateClient(docResults[0]);
          setDuplicateFound(true);
          return true;
        }
      }
      
      // Buscar por email
      if (formData.email) {
        const { data: emailResults, error: emailError } = await supabase
          .from('customers')
          .select('*')
          .eq('organization_id', organizationId)
          .eq('email', formData.email)
          .limit(1);
          
        if (emailError) throw emailError;
        if (emailResults && emailResults.length > 0) {
          setDuplicateClient(emailResults[0]);
          setDuplicateFound(true);
          return true;
        }
      }
      
      return false;
    } catch (error) {
      console.error('Error verificando duplicados:', error);
      return false;
    }
  };
  
  // Envío del formulario
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const errorTelefono = mensajeErrorTelefono(formData.phone);
    if (errorTelefono) {
      setError(t('avisos.telefonoInvalido', { error: errorTelefono }));
      return;
    }
    if (correoFacturaInvalido) {
      setError(tFact('editar.errores.correo'));
      return;
    }
    setLoading(true);
    setError('');
    
    try {
      if (isEditMode && clientId) {
        // ===== MODO EDICIÓN =====
        const updatedData = {
          first_name: customerType === 'company' ? (formData.companyName || '') : formData.firstName,
          last_name: customerType === 'company' ? '' : formData.lastName,
          email: formData.email || null,
          phone: formData.phone || null,
          identification_type: formData.documentType,
          identification_number: formData.documentNumber || null,
          dv: nitSeleccionado ? dvAutomatico(formData.documentType, formData.documentNumber) : formData.dv ? parseInt(formData.dv, 10) : null,
          billing_email: correoFacturaParaGuardar(formData.billingEmail),
          company_name: formData.companyName || null,
          trade_name: formData.tradeName || null,
          address: formData.address || null,
          fiscal_municipality_id: formData.municipalityId || null,
          notes: formData.notes || null,
          roles: selectedRoles,
          fiscal_responsibilities: selectedFiscal,
          tags: formData.tags ? formData.tags.split(',').map(tag => tag.trim()).filter(t => t) : [],
          customer_type: customerType,
          parent_customer_id: customerType === 'person' && parentCustomerId ? parentCustomerId : null,
          updated_at: new Date().toISOString()
        };
        
        const { error: updateError } = await supabase
          .from('customers')
          .update(updatedData)
          .eq('id', clientId);
        
        if (updateError) throw updateError;
        
        toast({
          title: t('avisos.actualizado.titulo'),
          description: t('avisos.actualizado.descripcion', {
            nombre: customerType === 'company' ? formData.companyName : `${formData.firstName} ${formData.lastName}`,
          }),
          variant: "default",
        });
        
        if (onSuccess) {
          onSuccess({ id: clientId, ...updatedData });
        } else {
          router.push(`/app/clientes/${clientId}`);
        }
        
      } else {
        // ===== MODO CREACIÓN =====
        // Verificar duplicados antes de crear
        const hasDuplicates = await checkDuplicates();
        if (hasDuplicates) {
          setLoading(false);
          return; // Detener el envío - se mostrará el modal de duplicado
        }
        
        // Preparar los datos para inserción. La traducción formulario → fila
        // vive en `customerPayload.ts` y la comparte el asistente: un solo sitio.
        const customerData = buildCustomerInsert(
          {
            ...formData,
            customerType,
            city: initialValues?.city ?? '',
            roles: selectedRoles,
            fiscalResponsibilities: selectedFiscal,
            parentCustomerId,
            currentSoftware: initialValues?.currentSoftware ?? '',
          },
          { organizationId, branchId: branchId ?? null }
        );
        
        // Insertar el cliente
        const { data: newCustomer, error: insertError } = await supabase
          .from('customers')
          .insert([customerData])
          .select()
          .single();
          
        if (insertError) throw insertError;
        
        // Si es empresa y hay contactos pendientes, crearlos y vincularlos
        if (customerType === 'company' && newCustomer && pendingContacts.length > 0) {
          for (const contact of pendingContacts) {
            let personId = contact.person_id;
            
            // Si es contacto nuevo, crear la persona
            if (contact.isNew || !personId) {
              const { data: newPerson, error: personError } = await supabase
                .from('customers')
                .insert({
                  organization_id: organizationId,
                  branch_id: branchId || null,
                  first_name: contact.first_name,
                  last_name: contact.last_name,
                  email: contact.email || null,
                  phone: contact.phone || null,
                  identification_type: contact.document_type || 'national_id',
                  identification_number: contact.document_number || null,
                  fiscal_municipality_id: contact.municipality_id || null,
                  customer_type: 'person',
                  roles: ['cliente'],
                  created_at: new Date().toISOString(),
                })
                .select()
                .single();
              
              if (personError) {
                console.error('Error al crear contacto:', personError);
                continue;
              }
              personId = newPerson.id;
            }
            
            // Vincular la persona con la empresa
            if (personId) {
              const { error: linkError } = await supabase
                .from('customer_company_links')
                .insert({
                  organization_id: organizationId,
                  person_id: personId,
                  company_id: newCustomer.id,
                  position: contact.position || null,
                  is_primary: contact.is_primary || false,
                });
              
              if (linkError) {
                console.error('Error al vincular contacto:', linkError);
              }
            }
          }
        }
        
        toast({
          title: t('avisos.creado.titulo'),
          description: customerType === 'company'
            ? t('avisos.creado.empresa', { nombre: formData.companyName })
            : t('avisos.creado.persona', { nombre: `${formData.firstName} ${formData.lastName}` }),
          variant: "default",
        });
        
        // Si se usa embebido (diálogo), devolver el cliente creado vía callback
        if (onSuccess) {
          if (newCustomer) onSuccess(newCustomer);
        } else if (newCustomer) {
          router.push(`/app/clientes/${newCustomer.id}`);
        } else {
          router.push('/app/clientes');
        }
      }
    } catch (err) {
      console.error(`Error al ${isEditMode ? 'actualizar' : 'crear'} cliente:`, err);
      setError(mensajeDe(err) || (isEditMode ? t('avisos.errorActualizar.detalle') : t('avisos.errorCrear.detalle')));
      toast({
        title: isEditMode ? t('avisos.errorActualizar.titulo') : t('avisos.errorCrear.titulo'),
        description: mensajeDe(err) || t('avisos.errorSolicitud'),
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  };
  
  // Manejar fusión de clientes
  const handleMerge = async (mergeType: 'keep-existing' | 'update-existing' | 'create-new') => {
    if (!duplicateClient) return;
    setLoading(true);
    
    try {
      if (mergeType === 'keep-existing') {
        // Solo navegar a la página del cliente existente
        router.push(`/app/clientes/${duplicateClient.id}`);
        return;
      }
      
      if (mergeType === 'update-existing') {
        // Actualizar el cliente existente con los nuevos datos
        const updatedData = {
          first_name: formData.firstName || duplicateClient.first_name,
          last_name: formData.lastName || duplicateClient.last_name,
          phone: formData.phone || duplicateClient.phone,
          address: formData.address || duplicateClient.address,
          notes: formData.notes || duplicateClient.notes,
          roles: Array.from(new Set([...selectedRoles, ...(duplicateClient.roles || [])])),
          updated_at: new Date().toISOString()
        };
        
        const { error: updateError } = await supabase
          .from('customers')
          .update(updatedData)
          .eq('id', duplicateClient.id);
          
        if (updateError) throw updateError;
        
        toast({
          title: t('avisos.actualizado.titulo'),
          description: t('avisos.existenteActualizado'),
          variant: "default",
        });
        
        router.push(`/app/clientes/${duplicateClient.id}`);
        return;
      }
      
      // Forzar creación como nuevo cliente (create-new)
      const customerData = {
        organization_id: organizationId,
        branch_id: branchId || null,
        first_name: formData.firstName,
        last_name: formData.lastName,
        email: formData.email || null,
        phone: formData.phone || null,
        identification_type: formData.documentType,
        identification_number: formData.documentNumber || null,
        address: formData.address || null,
        notes: formData.notes || null,
        roles: selectedRoles,
        tags: formData.tags ? formData.tags.split(',').map(tag => tag.trim()) : [],
        created_at: new Date().toISOString()
      };
      
      // Crear cliente a pesar del duplicado
      const { data: newCustomer, error: insertError } = await supabase
        .from('customers')
        .insert([customerData])
        .select()
        .single();
        
      if (insertError) throw insertError;
      
      toast({
        title: t('avisos.duplicadoCreado.titulo'),
        description: t('avisos.duplicadoCreado.descripcion'),
        variant: "default",
      });
      
      if (newCustomer) {
        router.push(`/app/clientes/${newCustomer.id}`);
      } else {
        router.push('/app/clientes');
      }
    } catch (err) {
      console.error('Error en operación de fusión:', err);
      setError(mensajeDe(err) || t('avisos.errorOperacion'));
      if (esCorreoDuplicado(err)) {
        // Antes fallaba en silencio (el error quedaba arriba del formulario, fuera de vista).
        const existente = duplicateClient;
        toast({
          title: 'Correo ya registrado',
          description: MENSAJE_CORREO_DUPLICADO,
          variant: 'destructive',
          action: existente?.id ? (
            <ToastAction altText="Usar cliente existente" onClick={() => (onSuccess ? onSuccess({ ...existente } as ClienteGuardado) : router.push(`/app/clientes/${existente.id}`))}>
              Usar cliente existente
            </ToastAction>
          ) : undefined,
        });
      } else {
        toast({ title: t('avisos.errorOperacion'), description: mensajeDe(err) || undefined, variant: 'destructive' });
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } finally {
      setLoading(false);
      setDuplicateFound(false);
    }
  };
  
  // Cancelar la fusión
  const handleCancelMerge = () => {
    setDuplicateFound(false);
    setDuplicateClient(null);
  };
  
  // Mostrar skeleton mientras se cargan los datos en modo edición
  if (loadingData) {
    return (
      <div className="min-h-[400px] bg-gray-50 dark:bg-gray-900 p-4">
        <DetailSkeleton />
      </div>
    );
  }
  
  return (
    <>
      {/* Modal para clientes duplicados - solo en modo creación */}
      {!isEditMode && duplicateFound && duplicateClient && (
        <MergeModal
          existingClient={duplicateClient}
          newClientData={{
            firstName: formData.firstName,
            lastName: formData.lastName,
            email: formData.email,
            documentNumber: formData.documentNumber
          }}
          onMerge={handleMerge}
          onCancel={handleCancelMerge}
        />
      )}
    
      <form onSubmit={handleSubmit} className="space-y-6">
        {error && (
          <Alert variant="destructive" className="mb-4">
            {error}
          </Alert>
        )}
        
        <div className="space-y-4">
          {/* Sección: Información Personal */}
          <div>
            <div
              className="flex items-center justify-between p-4 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-700/50 transition-colors"
              onClick={() => toggleSection('personal')}
            >
              <div className="flex flex-wrap items-center gap-3">
                <div className="p-2 bg-blue-100 dark:bg-blue-900/40 rounded-lg">
                  <User className="h-5 w-5 text-blue-600 dark:text-blue-400" />
                </div>
                <div>
                  <h3 className="text-lg font-semibold text-gray-900 dark:text-white">{t('secciones.personal.titulo')}</h3>
                  <p className="text-sm text-gray-500 dark:text-gray-400">{t('secciones.personal.descripcion')}</p>
                </div>
              </div>
              <ChevronDown className={cn("h-5 w-5 text-gray-400 dark:text-gray-500 transition-transform", openSections.personal && "rotate-180")} />
            </div>
            {openSections.personal && (
            <Card className="bg-white dark:bg-gray-800 border-gray-200 dark:border-gray-700 shadow-sm mt-2">
              <CardContent className="space-y-6 pt-6">
                {/* Avatar upload */}
                <div className="flex flex-wrap items-center gap-4 pb-4 border-b border-gray-200 dark:border-gray-700">
                  <div className="relative group cursor-pointer" onClick={() => avatarInputRef.current?.click()}>
                    <UserAvatar
                      name={customerType === 'company' ? (formData.companyName || t('campos.avatarNuevaEmpresa')) : `${formData.firstName} ${formData.lastName}`.trim() || t('campos.avatarNuevoCliente')}
                      avatarUrl={avatarUrl}
                      size="lg"
                      className="w-20 h-20"
                    />
                    <div className="absolute inset-0 bg-black/40 rounded-full flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
                      {uploadingAvatar ? (
                        <Loader2 className="h-5 w-5 text-white animate-spin" />
                      ) : (
                        <Camera className="h-5 w-5 text-white" />
                      )}
                    </div>
                    <input
                      ref={avatarInputRef}
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={handleAvatarUpload}
                    />
                  </div>
                  <div>
                    <p className="text-sm font-medium text-gray-700 dark:text-gray-200">{t('campos.foto')}</p>
                    <p className="text-xs text-gray-500 dark:text-gray-400">
                      {isEditMode ? t('campos.fotoEditar') : t('campos.fotoCrear')}
                    </p>
                  </div>
                </div>

                {/* Tipo de cliente */}
                <div className="space-y-2">
                  <Label className="text-sm font-medium flex flex-wrap items-center gap-2">
                    <Users className="h-4 w-4 text-gray-400 dark:text-gray-500" />
                    {t('campos.tipoCliente')}
                  </Label>
                  <div className="grid grid-cols-2 gap-3 max-w-md">
                    <div
                      className={cn(
                        "flex flex-wrap items-center justify-center gap-2 p-3 rounded-lg border cursor-pointer transition-all",
                        customerType === 'person'
                          ? "border-blue-500 bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-300"
                          : "border-gray-200 dark:border-gray-700 hover:border-gray-300 dark:hover:border-gray-600"
                      )}
                      onClick={() => setCustomerType('person')}
                    >
                      <User className="h-4 w-4" />
                      <span className="text-sm font-medium">{t('campos.persona')}</span>
                    </div>
                    <div
                      className={cn(
                        "flex flex-wrap items-center justify-center gap-2 p-3 rounded-lg border cursor-pointer transition-all",
                        customerType === 'company'
                          ? "border-blue-500 bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-300"
                          : "border-gray-200 dark:border-gray-700 hover:border-gray-300 dark:hover:border-gray-600"
                      )}
                      onClick={() => setCustomerType('company')}
                    >
                      <Building2 className="h-4 w-4" />
                      <span className="text-sm font-medium">{t('campos.empresa')}</span>
                    </div>
                  </div>
                </div>

                {/* Datos Empresariales (solo para empresas - PRIMERO) */}
                {customerType === 'company' && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <Label htmlFor="companyName" className="text-sm font-medium flex flex-wrap items-center gap-2">
                        <Building2 className="h-4 w-4 text-gray-400 dark:text-gray-500" />
                        {t('campos.razonSocial')} <span className="text-red-500">*</span>
                      </Label>
                      <Input 
                        id="companyName" 
                        name="companyName" 
                        value={formData.companyName}
                        onChange={handleChange}
                        required
                        placeholder={t('campos.razonSocialPlaceholder')}
                        className="h-10 bg-gray-50 dark:bg-gray-900 border-gray-200 dark:border-gray-700 focus:border-blue-500 focus:ring-blue-500"
                      />
                    </div>
                    
                    <div className="space-y-2">
                      <Label htmlFor="tradeName" className="text-sm font-medium">{t('campos.nombreComercial')}</Label>
                      <Input 
                        id="tradeName" 
                        name="tradeName" 
                        value={formData.tradeName}
                        onChange={handleChange}
                        placeholder={t('campos.nombreComercialPlaceholder')}
                        className="h-10 bg-gray-50 dark:bg-gray-900 border-gray-200 dark:border-gray-700 focus:border-blue-500 focus:ring-blue-500"
                      />
                    </div>
                  </div>
                )}

                {/* Nombre y Apellido (solo para persona) */}
                {customerType === 'person' && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <Label htmlFor="firstName" className="text-sm font-medium flex flex-wrap items-center gap-1">
                      {t('campos.nombre')} <span className="text-red-500">*</span>
                    </Label>
                    <Input 
                      id="firstName" 
                      name="firstName" 
                      value={formData.firstName}
                      onChange={handleChange}
                      required
                      placeholder={t('campos.nombrePlaceholder')}
                      className="h-10 bg-gray-50 dark:bg-gray-900 border-gray-200 dark:border-gray-700 focus:border-blue-500 focus:ring-blue-500"
                    />
                  </div>
                  
                  <div className="space-y-2">
                    <Label htmlFor="lastName" className="text-sm font-medium flex flex-wrap items-center gap-1">
                      {t('campos.apellido')} <span className="text-red-500">*</span>
                    </Label>
                    <Input 
                      id="lastName" 
                      name="lastName" 
                      value={formData.lastName}
                      onChange={handleChange}
                      required
                      placeholder={t('campos.apellidoPlaceholder')}
                      className="h-10 bg-gray-50 dark:bg-gray-900 border-gray-200 dark:border-gray-700 focus:border-blue-500 focus:ring-blue-500"
                    />
                  </div>
                </div>
                )}

                {/* Empresa padre (solo para personas) */}
                {customerType === 'person' && companies.length > 0 && (
                  <div className="space-y-2">
                    <Label htmlFor="parentCustomer" className="text-sm font-medium flex flex-wrap items-center gap-2">
                      <Building2 className="h-4 w-4 text-gray-400 dark:text-gray-500" />
                      {t('campos.empresaPadre')}
                    </Label>
                    <select
                      id="parentCustomer"
                      value={parentCustomerId}
                      onChange={(e) => setParentCustomerId(e.target.value)}
                      className="h-10 w-full rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900 px-3 py-2 text-sm text-gray-900 dark:text-gray-100 ring-offset-white focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 dark:ring-offset-gray-950"
                    >
                      <option value="">{t('campos.sinEmpresa')}</option>
                      {companies.map((c) => (
                        <option key={c.id} value={c.id}>{c.name || t('campos.empresaSinNombre')}</option>
                      ))}
                    </select>
                    <p className="text-xs text-gray-500 dark:text-gray-400">{t('campos.empresaPadreAyuda')}</p>
                  </div>
                )}
                
                {/* Documento */}
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4">
                  <div className="space-y-2">
                    <Label htmlFor="documentType" className="text-sm font-medium flex flex-wrap items-center gap-2">
                      <CreditCard className="h-4 w-4 text-gray-400 dark:text-gray-500" />
                      {t('campos.tipoDocumento')}
                    </Label>
                    <select
                      id="documentType"
                      name="documentType"
                      value={formData.documentType}
                      onChange={(e) => setFormData(prev => ({ ...prev, documentType: e.target.value as DocumentType }))}
                      className="h-10 w-full rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900 px-3 py-2 text-sm text-gray-900 dark:text-gray-100 ring-offset-white focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 dark:ring-offset-gray-950"
                    >
                      {visibleDocumentTypes.map((type) => (
                        <option key={type.value} value={type.value}>
                          {etiquetas.tipoDocumento(type.value, type.label)}
                        </option>
                      ))}
                    </select>
                  </div>
                  
                  <div className="space-y-2">
                    <Label htmlFor="documentNumber" className="text-sm font-medium">{t('campos.numeroDocumento')}</Label>
                    <div className="flex gap-2">
                      <Input
                        id="documentNumber"
                        name="documentNumber"
                        value={formData.documentNumber}
                        onChange={handleChange}
                        onBlur={() => consultarDocumento()}
                        placeholder={t('campos.numeroDocumentoPlaceholder')}
                        className="h-10 bg-gray-50 dark:bg-gray-900 border-gray-200 dark:border-gray-700 focus:border-blue-500 focus:ring-blue-500"
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        onClick={() => consultarDocumento()}
                        disabled={!habeasDataAuth || consultandoDian || !formData.documentNumber || formData.documentNumber.length < 4}
                        className="h-10 w-10 shrink-0 rounded-lg bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800/50 text-blue-600 dark:text-blue-400 hover:bg-blue-100 dark:hover:bg-blue-900/50 hover:text-blue-700 dark:hover:text-blue-300 disabled:opacity-40 disabled:bg-gray-50 dark:disabled:bg-gray-900 disabled:border-gray-200 dark:disabled:border-gray-700 disabled:text-gray-400"
                        title={t('campos.consultarDian')}
                        aria-label={t('campos.consultarDian')}
                      >
                        {consultandoDian ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <Search className="h-4 w-4" />
                        )}
                      </Button>
                    </div>
                    <HabeasDataCheckbox
                      checked={habeasDataAuth}
                      onChange={setHabeasDataAuth}
                      className="mt-1"
                    />
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor="dv" className="text-sm font-medium">DV</Label>
                    <Input 
                      id="dv" 
                      name="dv" 
                      value={formData.dv}
                      onChange={handleChange}
                      placeholder={t('campos.dvPlaceholder')}
                      maxLength={1}
                      readOnly={nitSeleccionado}
                      aria-readonly={nitSeleccionado || undefined}
                      aria-describedby={nitSeleccionado ? 'dv-automatico' : undefined}
                      className="h-10 w-20 bg-gray-50 dark:bg-gray-900 border-gray-200 dark:border-gray-700 focus:border-blue-500 focus:ring-blue-500"
                    />
                    {nitSeleccionado && (
                      <p id="dv-automatico" className="text-xs text-fg-muted">{tFact('editar.automatico')}</p>
                    )}
                  </div>
                </div>
              </CardContent>
            </Card>
            )}
          </div>

          {/* Sección: Clasificación y Roles */}
          <div>
            <div
              className="flex items-center justify-between p-4 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-700/50 transition-colors"
              onClick={() => toggleSection('classification')}
            >
              <div className="flex flex-wrap items-center gap-3">
                <div className="p-2 bg-purple-100 dark:bg-purple-900/40 rounded-lg">
                  <Users className="h-5 w-5 text-purple-600 dark:text-purple-400" />
                </div>
                <div>
                  <h3 className="text-lg font-semibold text-gray-900 dark:text-white">{t('secciones.clasificacion.titulo')}</h3>
                  <p className="text-sm text-gray-500 dark:text-gray-400">{t('secciones.clasificacion.descripcion')}</p>
                </div>
              </div>
              <ChevronDown className={cn("h-5 w-5 text-gray-400 dark:text-gray-500 transition-transform", openSections.classification && "rotate-180")} />
            </div>
            {openSections.classification && (
            <Card className="bg-white dark:bg-gray-800 border-gray-200 dark:border-gray-700 shadow-sm mt-2">
              <CardContent className="space-y-6 pt-6">
                {/* Roles */}
                <div className="space-y-3 pt-2">
                  <Label className="text-sm font-medium flex flex-wrap items-center gap-2">
                    <Users className="h-4 w-4 text-gray-400 dark:text-gray-500" />
                    {t('campos.roles')}
                  </Label>
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-3">
                    {customerRoles.map((role) => (
                      <div 
                        key={role.code} 
                        className={cn(
                          "flex flex-wrap items-center gap-2 p-3 rounded-lg border cursor-pointer transition-all",
                          selectedRoles.includes(role.code)
                            ? "border-blue-500 bg-blue-50 dark:bg-blue-900/20"
                            : "border-gray-200 dark:border-gray-700 hover:border-gray-300 dark:hover:border-gray-600"
                        )}
                        onClick={() => handleRoleToggle(role.code, !selectedRoles.includes(role.code))}
                      >
                        <div className={cn(
                          "h-4 w-4 shrink-0 rounded-sm border flex items-center justify-center",
                          selectedRoles.includes(role.code)
                            ? "bg-blue-600 border-blue-600 text-white"
                            : "border-gray-300 dark:border-gray-600"
                        )}>
                          {selectedRoles.includes(role.code) && <Check className="h-3 w-3" />}
                        </div>
                        <span className="cursor-pointer text-sm">
                          {etiquetas.rol(role.code, role.label)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Responsabilidades Fiscales DIAN */}
                <div className="space-y-3 pt-2">
                  <Label className="text-sm font-medium flex flex-wrap items-center gap-2">
                    <CreditCard className="h-4 w-4 text-gray-400 dark:text-gray-500" />
                    {t('campos.responsabilidadFiscal')}
                  </Label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                    {fiscalOptions.map((fiscal) => (
                      <div 
                        key={fiscal.code} 
                        className={cn(
                          "flex flex-wrap items-center gap-2 p-3 rounded-lg border cursor-pointer transition-all",
                          selectedFiscal.includes(fiscal.code)
                            ? "border-blue-500 bg-blue-50 dark:bg-blue-900/20"
                            : "border-gray-200 dark:border-gray-700 hover:border-gray-300 dark:hover:border-gray-600"
                        )}
                        onClick={() => {
                          setSelectedFiscal(prev => 
                            prev.includes(fiscal.code)
                              ? prev.filter(f => f !== fiscal.code)
                              : [...prev, fiscal.code]
                          );
                        }}
                      >
                        <div className={cn(
                          "h-4 w-4 shrink-0 rounded-sm border flex items-center justify-center",
                          selectedFiscal.includes(fiscal.code)
                            ? "bg-blue-600 border-blue-600 text-white"
                            : "border-gray-300 dark:border-gray-600"
                        )}>
                          {selectedFiscal.includes(fiscal.code) && <Check className="h-3 w-3" />}
                        </div>
                        <span className="cursor-pointer text-sm">
                          <span className="font-medium">{fiscal.code}</span>
                          <span className="text-gray-500 dark:text-gray-400 ml-1 text-xs">- {etiquetas.fiscal(fiscal.code, fiscal.description)}</span>
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </CardContent>
            </Card>
            )}
          </div>

          {/* Sección: Datos de Contacto */}
          <div>
            <div
              className="flex items-center justify-between p-4 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-700/50 transition-colors"
              onClick={() => toggleSection('contact')}
            >
              <div className="flex flex-wrap items-center gap-3">
                <div className="p-2 bg-green-100 dark:bg-green-900/40 rounded-lg">
                  <Phone className="h-5 w-5 text-green-600 dark:text-green-400" />
                </div>
                <div>
                  <h3 className="text-lg font-semibold text-gray-900 dark:text-white">{t('secciones.contacto.titulo')}</h3>
                  <p className="text-sm text-gray-500 dark:text-gray-400">{t('secciones.contacto.descripcion')}</p>
                </div>
              </div>
              <ChevronDown className={cn("h-5 w-5 text-gray-400 dark:text-gray-500 transition-transform", openSections.contact && "rotate-180")} />
            </div>
            {openSections.contact && (
            <Card className="bg-white dark:bg-gray-800 border-gray-200 dark:border-gray-700 shadow-sm mt-2">
              <CardContent className="space-y-6 pt-6">
                {/* Email y Teléfono */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <Label htmlFor="email" className="text-sm font-medium flex flex-wrap items-center gap-2">
                      <Mail className="h-4 w-4 text-gray-400 dark:text-gray-500" />
                      {t('campos.correo')}
                    </Label>
                    <Input 
                      id="email" 
                      name="email" 
                      type="email"
                      value={formData.email}
                      onChange={handleChange}
                      placeholder={t('campos.correoPlaceholder')}
                      className="h-10 bg-gray-50 dark:bg-gray-900 border-gray-200 dark:border-gray-700 focus:border-blue-500 focus:ring-blue-500"
                    />
                  </div>
                  
                  <div className="space-y-2">
                    <Label htmlFor="phone" className="text-sm font-medium flex flex-wrap items-center gap-2">
                      <Phone className="h-4 w-4 text-gray-400 dark:text-gray-500" />
                      {t('campos.telefono')}
                    </Label>
                    <PhoneInput
                      id="phone"
                      name="phone"
                      value={formData.phone}
                      onChange={(v) => setFormData(prev => ({ ...prev, phone: v }))}
                      tamano="md"
                    />
                  </div>
                </div>

                {/* Correo de la factura electrónica (Figma 06 Clientes 3194-21046): vacío = correo de contacto. */}
                <div className="space-y-2">
                  <Label htmlFor="billingEmail" className="text-sm font-medium flex flex-wrap items-center gap-2">
                    <FileText className="h-4 w-4 text-gray-400 dark:text-gray-500" />
                    {tFact('editar.correoFactura')}
                  </Label>
                  <Input
                    id="billingEmail"
                    name="billingEmail"
                    type="email"
                    inputMode="email"
                    autoComplete="off"
                    value={formData.billingEmail}
                    onChange={handleChange}
                    aria-invalid={correoFacturaInvalido || undefined}
                    aria-describedby="billingEmail-ayuda"
                    className={cn('h-10 bg-gray-50 dark:bg-gray-900 border-gray-200 dark:border-gray-700 focus:border-blue-500 focus:ring-blue-500', correoFacturaInvalido && 'border-danger')}
                  />
                  <p id="billingEmail-ayuda" role={correoFacturaInvalido ? 'alert' : undefined} className={cn('text-xs', correoFacturaInvalido ? 'text-danger-text' : 'text-fg-muted')}>
                    {correoFacturaInvalido
                      ? tFact('editar.errores.correo')
                      : formData.email
                        ? tFact('editar.correoAyuda', { correo: formData.email })
                        : tFact('editar.correoAyudaSinContacto')}
                  </p>
                </div>
                
                {/* Dirección */}
                <div className="space-y-2">
                  <Label htmlFor="address" className="text-sm font-medium flex flex-wrap items-center gap-2">
                    <MapPin className="h-4 w-4 text-gray-400 dark:text-gray-500" />
                    {t('campos.direccion')}
                  </Label>
                  <Input 
                    id="address" 
                    name="address" 
                    value={formData.address}
                    onChange={handleChange}
                    placeholder={t('campos.direccionPlaceholder')}
                    className="h-10 bg-gray-50 dark:bg-gray-900 border-gray-200 dark:border-gray-700 focus:border-blue-500 focus:ring-blue-500"
                  />
                </div>
                
                {/* Ubicación: País, Departamento, Municipio */}
                <div className="space-y-3">
                  <Label className="text-sm font-medium flex flex-wrap items-center gap-2">
                    <MapPin className="h-4 w-4 text-gray-400 dark:text-gray-500" />
                    {t('campos.ubicacion')}
                  </Label>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    <LocationSelector
                      value={locationData}
                      onChange={(data) => {
                        setLocationData(data);
                        setFormData(prev => ({ ...prev, municipalityId: data.municipalityId || '' }));
                      }}
                    />
                  </div>
                </div>
              </CardContent>
            </Card>
            )}
          </div>

          {/* Gestión de contactos - para empresa (creación y edición) - ANTES de Información Adicional */}
          {customerType === 'company' && (
            <Card className="bg-white dark:bg-gray-800 border-gray-200 dark:border-gray-700 shadow-sm">
              <CardContent className="pt-6">
                {isEditMode && clientId ? (
                  <CompanyContactsManager 
                    companyId={clientId} 
                    organizationId={organizationId}
                    branchId={branchId}
                  />
                ) : (
                  <CompanyContactsManager 
                    organizationId={organizationId}
                    branchId={branchId}
                    onContactsChange={setPendingContacts}
                  />
                )}
              </CardContent>
            </Card>
          )}

          {/* Sección: Información Adicional */}
          <div>
            <div
              className="flex items-center justify-between p-4 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-700/50 transition-colors"
              onClick={() => toggleSection('additional')}
            >
              <div className="flex flex-wrap items-center gap-3">
                <div className="p-2 bg-purple-100 dark:bg-purple-900/40 rounded-lg">
                  <Tag className="h-5 w-5 text-purple-600 dark:text-purple-400" />
                </div>
                <div>
                  <h3 className="text-lg font-semibold text-gray-900 dark:text-white">{t('secciones.adicional.titulo')}</h3>
                  <p className="text-sm text-gray-500 dark:text-gray-400">{t('secciones.adicional.descripcion')}</p>
                </div>
              </div>
              <ChevronDown className={cn("h-5 w-5 text-gray-400 dark:text-gray-500 transition-transform", openSections.additional && "rotate-180")} />
            </div>
            {openSections.additional && (
            <Card className="bg-white dark:bg-gray-800 border-gray-200 dark:border-gray-700 shadow-sm mt-2">
              <CardContent className="space-y-6 pt-6">
                {/* Etiquetas */}
                <div className="space-y-2">
                  <Label htmlFor="tags" className="text-sm font-medium flex flex-wrap items-center gap-2">
                    <Tag className="h-4 w-4 text-gray-400 dark:text-gray-500" />
                    {t('campos.etiquetas')}
                  </Label>
                  <Input 
                    id="tags" 
                    name="tags" 
                    value={formData.tags}
                    onChange={handleChange}
                    placeholder={t('campos.etiquetasPlaceholder')}
                    className="h-10 bg-gray-50 dark:bg-gray-900 border-gray-200 dark:border-gray-700 focus:border-blue-500 focus:ring-blue-500"
                  />
                  <p className="text-xs text-gray-500 dark:text-gray-400">
                    {t('campos.etiquetasAyuda')}
                  </p>
                </div>
                
                {/* Notas */}
                <div className="space-y-2">
                  <Label htmlFor="notes" className="text-sm font-medium flex flex-wrap items-center gap-2">
                    <FileText className="h-4 w-4 text-gray-400 dark:text-gray-500" />
                    {t('campos.notas')}
                  </Label>
                  <RichTextEditor
                    value={formData.notes}
                    onChange={(html) => setFormData(prev => ({ ...prev, notes: html }))}
                    placeholder={t('campos.notasPlaceholder')}
                    minHeight={150}
                    className="bg-gray-50 dark:bg-gray-900 border-gray-200 dark:border-gray-700"
                  />
                  <p className="text-xs text-gray-500 dark:text-gray-400">
                    {t('campos.notasAyuda')}
                  </p>
                </div>
              </CardContent>
            </Card>
            )}
          </div>
        </div>

        {/* Botones de acción mejorados */}
        <Card className="bg-white dark:bg-gray-800 border-gray-200 dark:border-gray-700 shadow-sm">
          <CardContent className="py-4">
            <div className="flex flex-col sm:flex-row justify-between items-center gap-4">
              <p className="text-sm text-gray-500 dark:text-gray-400">
                {t.rich('acciones.obligatorios', {
                  asterisco: (partes) => <span className="text-red-500">{partes}</span>,
                })}
              </p>
              <div className="flex gap-3">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => (embedded && onCancel ? onCancel() : router.back())}
                  disabled={loading}
                  className="h-10 min-w-[100px]"
                >
                  <X className="h-4 w-4 mr-2" />
                  {tk('comun.cancelar')}
                </Button>
                
                <Button 
                  type="submit" 
                  disabled={loading || (customerType === 'company' ? !formData.companyName : (!formData.firstName || !formData.lastName))}
                  className={cn(
                    "h-10 min-w-[160px] bg-blue-600 hover:bg-blue-700",
                    loading ? "opacity-80" : ""
                  )}
                >
                  {loading ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>{isEditMode ? t('acciones.actualizando') : t('acciones.guardando')}</span>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center gap-2">
                      <Save className="h-4 w-4" />
                      <span>{isEditMode ? t('acciones.guardarCambios') : t('acciones.guardarCliente')}</span>
                    </div>
                  )}
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>
      </form>
    </>
  );
}
