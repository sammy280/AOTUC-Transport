import React, { useState, useEffect, useCallback } from 'react';
import { UserContext, ValidationItem, ValidationAction, ValidationStatus } from '../../types';
import {
  CheckCircle,
  XCircle,
  RotateCcw,
  FileText,
  MapPin,
  Lock,
  AlertTriangle,
  AlertCircle,
  RefreshCw,
  UserCheck,
  ExternalLink,
  Search,
  Edit3,
  Eye,
  Download,
  ChevronLeft,
  ChevronRight,
  X,
  Car,
  IdCard,
  Calendar,
  Filter,
} from 'lucide-react';
import { buildApiUrl, getStoredAuthToken, readFilesAsEncodedPhotos } from '../../utils/api';
import { CONAKRY_COMMUNES } from '../../config/communes';
import { AOTUC_CHAUFFEUR_CATEGORIES } from '../../utils/sectorColors';
import { hasRolePermission, PERMISSIONS } from '../../utils/permissions';

interface ValidationQueueProps {
  currentUser: UserContext;
  onNavigateTab?: (tab: string) => void;
}

type ValidationStageKey =
  | 'L2_PENDING'
  | 'L3_PENDING'
  | 'VALIDATED'
  | 'REJECTED_RETURNED'
  | 'ALL';

const STATUS_TO_STAGE: Record<string, ValidationStageKey> = {
  ALL: 'ALL',
  SOUMIS_NIVEAU2: 'L2_PENDING',
  EN_ATTENTE_NIVEAU3: 'L3_PENDING',
  VALIDE: 'VALIDATED',
  REJECTED_OR_RETURNED: 'REJECTED_RETURNED',
  REJETE: 'REJECTED_RETURNED',
  RETOURNE_POUR_CORRECTION: 'REJECTED_RETURNED',
};

const STAGE_TO_STATUS: Record<ValidationStageKey, string> = {
  L2_PENDING: 'SOUMIS_NIVEAU2',
  L3_PENDING: 'EN_ATTENTE_NIVEAU3',
  VALIDATED: 'VALIDE',
  REJECTED_RETURNED: 'REJECTED_OR_RETURNED',
  ALL: 'ALL',
};

export const ValidationQueue: React.FC<ValidationQueueProps> = ({
  currentUser,
  onNavigateTab,
}) => {
  const isDirectorRole = currentUser.role === 'DIRECTOR';
  const initialDefaultStatus =
    isDirectorRole ? 'EN_ATTENTE_NIVEAU3' : 'SOUMIS_NIVEAU2';

  const [items, setItems] = useState<ValidationItem[]>([]);
  const [selectedItem, setSelectedItem] = useState<ValidationItem | null>(null);
  const [filterStatus, setFilterStatus] = useState<string>(initialDefaultStatus);
  const [filterEntityType, setFilterEntityType] = useState<string>('ALL');
  const [filterCommune, setFilterCommune] = useState<string>('ALL');
  const [filterSubmitterId, setFilterSubmitterId] = useState<string>('ALL');
  const [filterDateFrom, setFilterDateFrom] = useState<string>('');
  const [filterDateTo, setFilterDateTo] = useState<string>('');
  const [submitters, setSubmitters] = useState<
    Array<{ id: string; name: string; communeName?: string | null }>
  >([]);
  const [searchInput, setSearchInput] = useState<string>('');
  const [appliedSearch, setAppliedSearch] = useState<string>('');
  const [page, setPage] = useState<number>(1);
  const [pagination, setPagination] = useState<{ page: number; limit: number; total: number; totalPages: number }>({
    page: 1,
    limit: 25,
    total: 0,
    totalPages: 1,
  });
  const [summary, setSummary] = useState<Record<string, number>>({});
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [feedbackMessage, setFeedbackMessage] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Dialog State for Rejection Modal
  const [isRejectModalOpen, setIsRejectModalOpen] = useState<boolean>(false);
  const [rejectionComment, setRejectionComment] = useState<string>('');
  const [rejectionError, setRejectionError] = useState<string | null>(null);

  // Dialog State for Return for Correction Modal
  const [isReturnModalOpen, setIsReturnModalOpen] = useState<boolean>(false);
  const [returnComment, setReturnComment] = useState<string>('');
  const [returnError, setReturnError] = useState<string | null>(null);

  // Authenticated Document Preview Modal State
  const [previewDoc, setPreviewDoc] = useState<{
    label: string;
    mimeType: string;
    blobUrl: string | null;
    loading: boolean;
    error: string | null;
  } | null>(null);

  // Correction / Edit Modal State (Authorized Roles Only - never bypasses validation)
  const [isEditModalOpen, setIsEditModalOpen] = useState<boolean>(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [editForm, setEditForm] = useState<Record<string, string>>({});
  const [editResubmit, setEditResubmit] = useState<boolean>(true);
  const [editDocEdits, setEditDocEdits] = useState<
    Record<
      string,
      {
        status: 'VALIDE' | 'NON_VALIDE' | 'PAS_DISPONIBLE';
        statusNote: string;
        file?: { originalName: string; mimeType: string; base64Data: string } | null;
      }
    >
  >({});

  // Helper to reliably extract status regardless of status vs currentStatus property
  const getItemStatus = (item: ValidationItem | null | undefined): ValidationStatus => {
    if (!item) return 'SOUMIS_NIVEAU2';
    return item.status || (item as any).currentStatus || 'SOUMIS_NIVEAU2';
  };

  // Role Checks: Chef des Agents vs Director vs Super Admin vs IT
  const isDirector = currentUser.role === 'DIRECTOR';
  const isSuperAdmin = currentUser.role === 'SUPER_ADMIN';
  const isIT = currentUser.role === 'IT';
  const isGlobalAuthority = isDirector || isSuperAdmin || isIT;
  const isIntercommunalScope =
    isGlobalAuthority ||
    currentUser.role === 'CHEF_SERVICE' ||
    currentUser.role === 'AGENT_TERRAIN' ||
    Boolean((currentUser as any).roles?.includes('CHEF_SERVICE')) ||
    Boolean((currentUser as any).roles?.includes('AGENT_TERRAIN'));
  const isAgentTerrain = currentUser.role === 'AGENT_TERRAIN';
  const canCorrectDossier = hasRolePermission(currentUser.role, PERMISSIONS.DRIVERS_UPDATE);
  const canApproveL2 = hasRolePermission(currentUser.role, PERMISSIONS.APPLICATIONS_APPROVE_L2);
  const canApproveL3 = hasRolePermission(currentUser.role, PERMISSIONS.APPLICATIONS_APPROVE_L3);
  const isChefAgents =
    !isGlobalAuthority &&
    (canApproveL2 ||
      currentUser.role === 'CHEF_SERVICE' ||
      Boolean((currentUser as any).roles?.includes('CHEF_SERVICE')));
  const canIssueCredentials = hasRolePermission(currentUser.role, PERMISSIONS.CREDENTIALS_ISSUE);
  const canReadCredentials = hasRolePermission(currentUser.role, PERMISSIONS.CREDENTIALS_READ);
  const activeStage: ValidationStageKey = STATUS_TO_STAGE[filterStatus] || 'ALL';

  const handleSelectStage = (stage: ValidationStageKey) => {
    setFilterStatus(STAGE_TO_STATUS[stage]);
    setPage(1);
  };

  const handleResetFilters = () => {
    setSearchInput('');
    setAppliedSearch('');
    setFilterEntityType('ALL');
    setFilterCommune('ALL');
    setFilterSubmitterId('ALL');
    setFilterDateFrom('');
    setFilterDateTo('');
    setFilterStatus(initialDefaultStatus);
    setPage(1);
  };

  // Debounce search input cleanly
  useEffect(() => {
    const timer = setTimeout(() => {
      setPage(1);
      setAppliedSearch(searchInput.trim());
    }, 250);
    return () => clearTimeout(timer);
  }, [searchInput]);

  // Fetch validation requests from the backend
  const fetchRequests = useCallback(async () => {
    setIsLoading(true);
    try {
      const token = getStoredAuthToken();
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (token) {
        headers['Authorization'] = `Bearer ${token}`;
      }

      const params = new URLSearchParams({
        page: String(page),
        limit: '25',
      });
      if (filterStatus !== 'ALL') {
        params.append('status', filterStatus);
      }
      if (filterEntityType !== 'ALL') {
        params.append('entityType', filterEntityType);
      }
      if (filterSubmitterId !== 'ALL') {
        params.append('submitterId', filterSubmitterId);
      }
      if (filterDateFrom) {
        params.append('dateFrom', filterDateFrom);
      }
      if (filterDateTo) {
        params.append('dateTo', filterDateTo);
      }
      if (appliedSearch) {
        params.append('search', appliedSearch);
      }
      if (isIntercommunalScope && filterCommune !== 'ALL') {
        params.append('communeId', filterCommune);
      } else if (!isIntercommunalScope && currentUser.communeId) {
        params.append('communeId', currentUser.communeId);
      }

      const res = await fetch(buildApiUrl(`/api/v1/validation/requests?${params.toString()}`), {
        headers,
      });

      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody?.message || 'Erreur lors du chargement des dossiers de validation.');
      }

      const payload = await res.json();
      const rawItems: any[] = payload.data?.items || [];
      const fetchedItems: ValidationItem[] = rawItems.map((raw: any) => {
        const resolvedStatus = raw.status || raw.currentStatus || 'SOUMIS_NIVEAU2';
        return {
          ...raw,
          status: resolvedStatus,
          currentStatus: resolvedStatus,
        };
      });
      setItems(fetchedItems);
      if (payload.data?.pagination) {
        setPagination(payload.data.pagination);
        if (
          payload.data.pagination.totalPages >= 1 &&
          page > payload.data.pagination.totalPages
        ) {
          setPage(payload.data.pagination.totalPages);
        }
      }
      if (payload.data?.summary) {
        setSummary(payload.data.summary);
      }
      if (Array.isArray(payload.data?.submitters)) {
        setSubmitters(payload.data.submitters);
      }

      setSelectedItem((prevSelected) => {
        if (prevSelected) {
          const refreshed = fetchedItems.find((i) => i.id === prevSelected.id);
          if (refreshed) return refreshed;
        }
        return fetchedItems.length > 0 ? fetchedItems[0] : null;
      });
    } catch (err: any) {
      setFeedbackMessage({
        type: 'error',
        text: err?.message || 'Impossible de joindre le serveur pour charger les dossiers.',
      });
    } finally {
      setIsLoading(false);
    }
  }, [
    filterStatus,
    filterEntityType,
    filterCommune,
    filterSubmitterId,
    filterDateFrom,
    filterDateTo,
    appliedSearch,
    page,
    isIntercommunalScope,
    currentUser.communeId,
  ]);

  useEffect(() => {
    fetchRequests();
  }, [fetchRequests]);

  // Authenticated Document Preview / Download (fixes HTTP 401 on direct <a href>)
  const handleCloseDocPreview = () => {
    if (previewDoc?.blobUrl) {
      URL.revokeObjectURL(previewDoc.blobUrl);
    }
    setPreviewDoc(null);
  };

  const handleOpenDocument = async (doc: { label: string; url: string; mimeType?: string }) => {
    if (!doc?.url || doc.url === '#') return;
    if (previewDoc?.blobUrl) {
      URL.revokeObjectURL(previewDoc.blobUrl);
    }

    setPreviewDoc({
      label: doc.label,
      mimeType: doc.mimeType || 'image/jpeg',
      blobUrl: null,
      loading: true,
      error: null,
    });

    try {
      const token = getStoredAuthToken();
      if (!token) {
        throw new Error('Jeton d authentification absent. Veuillez vous reconnecter.');
      }
      const res = await fetch(buildApiUrl(doc.url), {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        if (res.status === 404) {
          throw new Error(errBody?.message || 'Ce document n est plus disponible sur le serveur de stockage.');
        }
        throw new Error(errBody?.message || `Impossible d ouvrir le document (HTTP ${res.status}).`);
      }
      const blob = await res.blob();
      const contentType = res.headers.get('content-type') || blob.type || doc.mimeType || 'image/jpeg';
      const blobUrl = URL.createObjectURL(blob);
      setPreviewDoc({
        label: doc.label,
        mimeType: contentType,
        blobUrl,
        loading: false,
        error: null,
      });
    } catch (err: any) {
      setPreviewDoc({
        label: doc.label,
        mimeType: doc.mimeType || 'image/jpeg',
        blobUrl: null,
        loading: false,
        error: err?.message || 'Erreur lors du chargement de la pièce justificative.',
      });
    }
  };

  // Open Correction Modal for Driver or Vehicle inside ValidationQueue
  const handleOpenEditModal = () => {
    if (!selectedItem || !(selectedItem as any).targetEntity) return;
    const entity = (selectedItem as any).targetEntity;
    setEditError(null);
    setEditResubmit(getItemStatus(selectedItem) === 'RETOURNE_POUR_CORRECTION');

    const nextDocEdits: Record<
      string,
      {
        status: 'VALIDE' | 'NON_VALIDE' | 'PAS_DISPONIBLE';
        statusNote: string;
        file?: { originalName: string; mimeType: string; base64Data: string } | null;
      }
    > = {};
    for (const d of selectedItem.documents || []) {
      const cat = String(d.category || '').toUpperCase();
      if (!cat) continue;
      const normalizedStatus =
        d.status === 'NON_VALIDE' || d.status === 'PAS_DISPONIBLE' ? d.status : 'VALIDE';
      nextDocEdits[cat] = {
        status: normalizedStatus,
        statusNote: d.statusNote || '',
        file: null,
      };
    }
    if (selectedItem.entityType === 'VEHICLE_ENROLMENT' && !nextDocEdits['CARTE_GRISE_VERSO']) {
      nextDocEdits['CARTE_GRISE_VERSO'] = {
        status: 'PAS_DISPONIBLE',
        statusNote: '',
        file: null,
      };
    }
    setEditDocEdits(nextDocEdits);

    if (selectedItem.entityType === 'DRIVER_ENROLMENT') {
      setEditForm({
        firstName: entity.person?.firstName || '',
        lastName: entity.person?.lastName || '',
        phoneNumber: entity.person?.phoneNumber || '',
        commune: entity.person?.commune?.name || selectedItem.communeName || 'Matoto',
        drivingLicenseNumber: entity.drivingLicenseNumber || '',
        licenseCategory: entity.licenseCategory || 'B',
        transportSector: entity.transportSector || '',
        licenseExpirationDate: entity.licenseExpirationDate ? String(entity.licenseExpirationDate).slice(0, 10) : '',
        emergencyContactName: entity.emergencyContactName || '',
        emergencyContactPhone: entity.emergencyContactPhone || '',
        emergencyContactRelation: entity.emergencyContactRelation || '',
        address: entity.person?.address || '',
        correctionReason: '',
      });
      setIsEditModalOpen(true);
    } else if (selectedItem.entityType === 'VEHICLE_ENROLMENT') {
      setEditForm({
        plateNumber: entity.plateNumber || '',
        registrationCardNumber: entity.registrationCardNumber || '',
        chassisVin: entity.chassisVin || '',
        atrNumber: entity.atrNumber || '',
        vehicleType: entity.vehicleType || 'TAXI_COLLECTIF',
        make: entity.make || '',
        model: entity.model || '',
        year: entity.year ? String(entity.year) : '',
        seatingCapacity: entity.seatingCapacity ? String(entity.seatingCapacity) : '',
        commune: entity.owner?.person?.commune?.name || selectedItem.communeName || 'Matoto',
        correctionReason: '',
      });
      setIsEditModalOpen(true);
    }
  };

  const handleSaveCorrection = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedItem || !(selectedItem as any).targetEntity) return;

    setEditError(null);
    setIsSubmitting(true);
    try {
      const token = getStoredAuthToken();
      if (!token) throw new Error('Authentification requise.');

      const entity = (selectedItem as any).targetEntity;
      const isDriver = selectedItem.entityType === 'DRIVER_ENROLMENT';
      const endpoint = isDriver
        ? `/api/v1/registration/drivers/${entity.id}`
        : `/api/v1/registration/vehicles/${entity.id}`;

      const payload: Record<string, any> = isDriver
        ? {
            firstName: editForm.firstName.trim(),
            lastName: editForm.lastName.trim(),
            phoneNumber: editForm.phoneNumber.trim(),
            drivingLicenseNumber: editForm.drivingLicenseNumber?.trim() || null,
            licenseCategory: editForm.licenseCategory,
            transportSector: editForm.transportSector || null,
            licenseExpirationDate: editForm.licenseExpirationDate || null,
            emergencyContactName: editForm.emergencyContactName.trim() || null,
            emergencyContactPhone: editForm.emergencyContactPhone.trim() || null,
            emergencyContactRelation: editForm.emergencyContactRelation.trim() || null,
            address: editForm.address.trim() || null,
            correctionReason: editForm.correctionReason.trim() || null,
          }
        : {
            plateNumber: editForm.plateNumber.trim(),
            registrationCardNumber: editForm.registrationCardNumber?.trim() || null,
            atrNumber: editForm.atrNumber?.trim() || null,
            vehicleType: editForm.vehicleType,
            make: editForm.make.trim(),
            model: editForm.model.trim(),
            year: editForm.year ? Number(editForm.year) : null,
            seatingCapacity: editForm.seatingCapacity ? Number(editForm.seatingCapacity) : null,
            correctionReason: editForm.correctionReason.trim() || null,
          };

      const existingCategories = new Set(
        (selectedItem.documents || []).map((d) => String(d.category || '').toUpperCase())
      );
      const docPayload = Object.entries(editDocEdits)
        .filter(([category, info]) => {
          if (existingCategories.has(category)) return true;
          if (category === 'CARTE_GRISE_VERSO') {
            return (
              Boolean(info.file) ||
              info.status !== 'PAS_DISPONIBLE' ||
              Boolean(info.statusNote.trim())
            );
          }
          return true;
        })
        .map(([category, info]) => ({
          category,
          status: info.status,
          statusNote: info.statusNote.trim() || null,
          ...(info.file
            ? {
                originalName: info.file.originalName,
                mimeType: info.file.mimeType,
                base64Data: info.file.base64Data,
              }
            : {}),
        }));
      if (docPayload.length > 0) {
        payload.documents = docPayload;
      }
      if (editResubmit && getItemStatus(selectedItem) === 'RETOURNE_POUR_CORRECTION') {
        payload.resubmit = true;
      }

      if (!isDriver && editForm.chassisVin && editForm.chassisVin.trim() !== (entity.chassisVin || '').trim()) {
        payload.chassisVin = editForm.chassisVin.trim().toUpperCase();
      }
      if (isIntercommunalScope && editForm.commune) {
        payload.commune = editForm.commune;
      }

      const res = await fetch(buildApiUrl(endpoint), {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
      });

      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(body?.message || 'Erreur lors de la correction du dossier.');
      }

      setIsEditModalOpen(false);
      setFeedbackMessage({
        type: 'success',
        text: `Corrections enregistrées et journalisées pour le dossier ${selectedItem.requestNumber}.`,
      });
      window.dispatchEvent(new CustomEvent('aotuc:validation-updated'));
      await fetchRequests();
    } catch (err: any) {
      setEditError(err?.message || 'Impossible d enregistrer la correction.');
    } finally {
      setIsSubmitting(false);
    }
  };

  // Execute transition on backend
  const handleExecuteTransition = async (action: ValidationAction, comment?: string) => {
    if (!selectedItem) return;

    setIsSubmitting(true);
    setFeedbackMessage(null);

    try {
      const token = getStoredAuthToken();
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (token) {
        headers['Authorization'] = `Bearer ${token}`;
      }

      const res = await fetch(buildApiUrl(`/api/v1/validation/requests/${selectedItem.id}/transition`), {
        method: 'POST',
        headers,
        body: JSON.stringify({
          action,
          comment: comment ? comment.trim() : undefined,
        }),
      });

      const payload = await res.json().catch(() => ({}));

      if (!res.ok || !payload.success) {
        throw new Error(payload.message || 'La transition de validation a été refusée par le serveur.');
      }

      const rawData: any = payload.data;
      const resolvedStatus = rawData?.status || rawData?.currentStatus || 'VALIDE';
      const updatedRequest: ValidationItem = {
        ...rawData,
        status: resolvedStatus,
        currentStatus: resolvedStatus,
      };

      // Update state locally & refresh
      setItems((prev) => prev.map((item) => (item.id === updatedRequest.id ? updatedRequest : item)));
      setSelectedItem(updatedRequest);

      // Close modals
      setIsRejectModalOpen(false);
      setRejectionComment('');
      setRejectionError(null);

      setIsReturnModalOpen(false);
      setReturnComment('');
      setReturnError(null);

      const actionLabels: Record<ValidationAction, string> = {
        APPROVE_FINAL: 'Dossier validé définitivement par la Direction. Titre opérationnel activé.',
        REJECT: 'Dossier rejeté avec motif enregistré.',
        RETURN_FOR_CORRECTION: 'Dossier renvoyé à l agent avec remarques.',
        SUBMIT: 'Dossier corrigé et soumis à nouveau au Chef des Agents (N2).',
        FORWARD_TO_L3: 'Dossier validé au Niveau 2 et transmis au Directeur Général (N3).',
      };

      setFeedbackMessage({
        type: 'success',
        text: actionLabels[action] || `Décision enregistrée (${action}).`,
      });

      // Notify global counter and refetch for synchronized stage counts
      window.dispatchEvent(new CustomEvent('aotuc:validation-updated'));
      fetchRequests();
    } catch (err: any) {
      setFeedbackMessage({
        type: 'error',
        text: err?.message || 'Erreur lors de l enregistrement de la décision.',
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  // Submit Rejection from Modal
  const handleConfirmRejection = () => {
    const cleanComment = rejectionComment.trim();
    if (!cleanComment || cleanComment.length < 5) {
      setRejectionError('Un motif circonstancié d au moins 5 caractères est obligatoire pour confirmer le rejet.');
      return;
    }
    handleExecuteTransition('REJECT', cleanComment);
  };

  // Submit Return from Modal
  const handleConfirmReturn = () => {
    const cleanComment = returnComment.trim();
    if (!cleanComment || cleanComment.length < 5) {
      setReturnError('Veuillez préciser les motifs et corrections demandées (au moins 5 caractères).');
      return;
    }
    handleExecuteTransition('RETURN_FOR_CORRECTION', cleanComment);
  };

  return (
    <div className="space-y-6">
      {/* Top Banner / Header */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 bg-white dark:bg-slate-800 p-5 rounded-2xl border border-slate-200 dark:border-slate-700 shadow-xs">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-black text-slate-900 dark:text-white tracking-tight">
              Dossiers de validation
            </h1>
            <span
              className={`px-2.5 py-0.5 text-[10px] font-extrabold rounded-full border uppercase ${
                isDirector
                  ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                  : isChefAgents
                  ? 'bg-blue-100 dark:bg-blue-950/60 text-blue-800 dark:text-blue-300 border-blue-200 dark:border-blue-800'
                  : isIT
                  ? 'bg-purple-100 dark:bg-purple-950/60 text-purple-800 dark:text-purple-300 border-purple-200 dark:border-purple-800'
                  : isSuperAdmin
                  ? 'bg-indigo-100 dark:bg-indigo-950/60 text-indigo-800 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800'
                  : 'bg-slate-100 dark:bg-slate-700 text-slate-800 dark:text-slate-200 border-slate-200 dark:border-slate-600'
              }`}
            >
              {isDirector
                ? 'Directeur Général • Niveau 3'
                : isChefAgents
                ? 'Chef de Service • Niveau 2'
                : isIT
                ? 'IT • Supervision & Audit'
                : isSuperAdmin
                ? 'Super Admin • Consultation & Corrections'
                : 'Agent Enrôleur • Suivi N1'}
            </span>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Espace centralisé d instruction et de suivi des dossiers d enrôlement : Agent (N1) → Chef de Service (N2) → Directeur Général (N3).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
          {onNavigateTab && (
            <button
              type="button"
              onClick={() => onNavigateTab('enrolment')}
              className="flex items-center justify-center space-x-1.5 px-3 py-2 bg-slate-50 hover:bg-slate-100 dark:bg-slate-900 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-bold transition cursor-pointer w-full sm:w-auto min-h-[44px]"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>Registre &amp; Enrôlement</span>
            </button>
          )}
          <button
            type="button"
            onClick={fetchRequests}
            disabled={isLoading}
            className="flex items-center justify-center space-x-1.5 px-3 py-2 bg-slate-100 hover:bg-slate-200 dark:bg-slate-700 dark:hover:bg-slate-650 text-slate-700 dark:text-slate-200 rounded-xl text-xs font-bold transition disabled:opacity-50 cursor-pointer w-full sm:w-auto min-h-[44px]"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            <span>Actualiser</span>
          </button>
        </div>
      </div>

      {/* Role Notice Banner */}
      {isDirector && (
        <div className="p-3.5 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 rounded-xl flex items-center space-x-3 text-xs text-emerald-900 dark:text-emerald-200">
          <CheckCircle className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
          <div>
            <span className="font-bold">Décision Finale &amp; Titres (Directeur Général — Niveau 3) :</span> Examinez dans la section <strong>En attente Directeur</strong> les dossiers déjà validés au Niveau 2 par le Chef de Service, prononcez l approbation finale ou le rejet/renvoi, puis accédez directement à l émission des badges et licences. Le contournement du Niveau 2 reste bloqué.
          </div>
        </div>
      )}

      {isChefAgents && (
        <div className="p-3.5 bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800 rounded-xl flex items-center space-x-3 text-xs text-blue-900 dark:text-blue-200">
          <UserCheck className="w-5 h-5 text-blue-600 dark:text-blue-400 shrink-0" />
          <div>
            <span className="font-bold">Instruction Niveau 2 (Chef de Service) :</span> Examinez dans la section <strong>En attente Chef de Service</strong> les dossiers soumis sur votre périmètre, transmettez-les au Directeur (Niveau 3), ou renvoyez / rejetez avec motif obligatoire. La validation finale Niveau 3 demeure réservée au Directeur Général.
          </div>
        </div>
      )}

      {isSuperAdmin && (
        <div className="p-3.5 bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800 rounded-xl flex items-center space-x-3 text-xs text-indigo-900 dark:text-indigo-200">
          <AlertCircle className="w-5 h-5 text-indigo-600 dark:text-indigo-400 shrink-0" />
          <div>
            <span className="font-bold">Supervision Nationale &amp; Corrections Techniques (Super Admin) :</span> Vous pouvez consulter l ensemble des dossiers et pièces justificatives de toutes les communes et effectuer des corrections techniques journalisées (AuditLog). Les approbations et rejets métier restent strictement réservés au <strong>Chef de Service (N2)</strong> et au <strong>Directeur Général (N3)</strong>.
          </div>
        </div>
      )}

      {isAgentTerrain && (
        <div className="p-3.5 bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-blue-900 dark:text-blue-200">
          <div className="flex items-start space-x-3">
            <UserCheck className="w-5 h-5 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
            <div>
              <span className="font-bold">Suivi d Instruction (Agent de Terrain — Niveau 1) :</span> Suivez ici l avancement de vos dossiers soumis (N2 → N3 → Validé). Vous ne pouvez pas valider vos propres dossiers ; en cas de retour pour correction, rectifiez les données et soumettez à nouveau au Chef de Service.
            </div>
          </div>
          {(summary.RETOURNE_POUR_CORRECTION || 0) > 0 && activeStage !== 'REJECTED_RETURNED' && (
            <button
              type="button"
              onClick={() => handleSelectStage('REJECTED_RETURNED')}
              className="px-3 py-1.5 bg-orange-600 hover:bg-orange-700 text-white rounded-lg font-bold shrink-0 cursor-pointer"
            >
              Voir {summary.RETOURNE_POUR_CORRECTION} dossier(s) à corriger
            </button>
          )}
        </div>
      )}

      {/* 4 Dedicated Validation Stage Sections with Counters */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
        {[
          {
            key: 'L2_PENDING' as ValidationStageKey,
            code: 'Section A',
            title: 'En attente de validation du Chef de Service',
            shortHint: 'Niveau 2 • Vérification & transmission N3',
            count: summary.SOUMIS_NIVEAU2 ?? 0,
            activeClass: 'bg-blue-600 text-white border-blue-600 shadow-md',
            idleClass: 'bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 hover:border-blue-400 text-slate-900 dark:text-white',
            badgeClass: 'bg-blue-100 text-blue-800 dark:bg-blue-950/70 dark:text-blue-300',
          },
          {
            key: 'L3_PENDING' as ValidationStageKey,
            code: 'Section B',
            title: 'En attente de validation du Directeur',
            shortHint: 'Niveau 3 • Décision finale & titres',
            count: summary.EN_ATTENTE_NIVEAU3 ?? 0,
            activeClass: 'bg-indigo-600 text-white border-indigo-600 shadow-md',
            idleClass: 'bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 hover:border-indigo-400 text-slate-900 dark:text-white',
            badgeClass: 'bg-indigo-100 text-indigo-800 dark:bg-indigo-950/70 dark:text-indigo-300',
          },
          {
            key: 'VALIDATED' as ValidationStageKey,
            code: 'Section C',
            title: 'Dossiers validés',
            shortHint: 'Approuvés définitivement (Actifs)',
            count: summary.VALIDE ?? 0,
            activeClass: 'bg-emerald-600 text-white border-emerald-600 shadow-md',
            idleClass: 'bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 hover:border-emerald-400 text-slate-900 dark:text-white',
            badgeClass: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300',
          },
          {
            key: 'REJECTED_RETURNED' as ValidationStageKey,
            code: 'Section D',
            title: 'Dossiers rejetés / à corriger',
            shortHint: `${summary.RETOURNE_POUR_CORRECTION ?? 0} à corriger • ${summary.REJETE ?? 0} rejeté(s)`,
            count: summary.REJECTED_OR_RETURNED ?? ((summary.REJETE ?? 0) + (summary.RETOURNE_POUR_CORRECTION ?? 0)),
            activeClass: 'bg-rose-600 text-white border-rose-600 shadow-md',
            idleClass: 'bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 hover:border-rose-400 text-slate-900 dark:text-white',
            badgeClass: 'bg-rose-100 text-rose-800 dark:bg-rose-950/70 dark:text-rose-300',
          },
        ].map((sec) => {
          const isActive = activeStage === sec.key;
          return (
            <button
              key={sec.key}
              type="button"
              onClick={() => handleSelectStage(sec.key)}
              className={`p-4 rounded-2xl border text-left transition cursor-pointer flex flex-col justify-between gap-2 ${
                isActive ? sec.activeClass : sec.idleClass
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span
                  className={`text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full ${
                    isActive ? 'bg-white/20 text-white' : sec.badgeClass
                  }`}
                >
                  {sec.code}
                </span>
                <span className="text-2xl font-black tabular-nums">{sec.count}</span>
              </div>
              <div>
                <div className="text-xs font-extrabold leading-snug">{sec.title}</div>
                <div
                  className={`text-[10px] mt-0.5 ${
                    isActive ? 'text-white/85' : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  {sec.shortHint}
                </div>
              </div>
            </button>
          );
        })}
      </div>

      {/* Search & Comprehensive Validation Filters Toolbar */}
      <div className="bg-white dark:bg-slate-800 p-4 rounded-2xl border border-slate-200 dark:border-slate-700 shadow-xs space-y-3">
        <div className="flex flex-col lg:flex-row gap-2.5 items-stretch lg:items-center justify-between">
          <div className="relative flex-1 min-w-0">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Rechercher par nom chauffeur, N° dossier (VAL-...), plaque, VIN, permis ou NIN..."
              className="w-full pl-9 pr-3 py-2 text-xs bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-slate-900/20"
            />
          </div>

          <div className="flex flex-wrap gap-2 items-center">
            {isIntercommunalScope ? (
              <select
                value={filterCommune}
                onChange={(e) => {
                  setFilterCommune(e.target.value);
                  setPage(1);
                }}
                aria-label="Filtrer par commune"
                className="px-3 py-2 text-xs font-bold bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-700 dark:text-slate-200 focus:outline-none"
              >
                <option value="ALL">Toutes les Communes</option>
                {CONAKRY_COMMUNES.map((comm) => (
                  <option key={comm} value={comm}>
                    {comm}
                  </option>
                ))}
              </select>
            ) : currentUser.communeName ? (
              <span className="px-3 py-2 text-xs font-bold bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300 rounded-xl flex items-center space-x-1">
                <MapPin className="w-3.5 h-3.5" />
                <span>{currentUser.communeName}</span>
              </span>
            ) : null}

            <select
              value={filterEntityType}
              onChange={(e) => {
                setFilterEntityType(e.target.value);
                setPage(1);
              }}
              aria-label="Filtrer par type de dossier"
              className="px-3 py-2 text-xs font-bold bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-700 dark:text-slate-200 focus:outline-none"
            >
              <option value="ALL">Tous types de dossiers</option>
              <option value="DRIVER_ENROLMENT">Chauffeurs</option>
              <option value="VEHICLE_ENROLMENT">Véhicules</option>
              <option value="OWNER_ENROLMENT">Propriétaires</option>
            </select>

            <select
              value={filterStatus}
              onChange={(e) => {
                setFilterStatus(e.target.value);
                setPage(1);
              }}
              aria-label="Filtrer par statut de validation"
              className="px-3 py-2 text-xs font-bold bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-700 dark:text-slate-200 focus:outline-none"
            >
              <option value="ALL">Tous statuts ({summary.ALL ?? 0})</option>
              <option value="SOUMIS_NIVEAU2">En attente Chef N2 ({summary.SOUMIS_NIVEAU2 ?? 0})</option>
              <option value="EN_ATTENTE_NIVEAU3">En attente Directeur N3 ({summary.EN_ATTENTE_NIVEAU3 ?? 0})</option>
              <option value="VALIDE">Validés ({summary.VALIDE ?? 0})</option>
              <option value="REJECTED_OR_RETURNED">Rejetés &amp; à corriger ({summary.REJECTED_OR_RETURNED ?? 0})</option>
              <option value="RETOURNE_POUR_CORRECTION">À corriger uniquement ({summary.RETOURNE_POUR_CORRECTION ?? 0})</option>
              <option value="REJETE">Rejetés uniquement ({summary.REJETE ?? 0})</option>
            </select>
          </div>
        </div>

        {/* Agent & Submission Date Filters Row */}
        <div className="flex flex-col sm:flex-row flex-wrap gap-2.5 items-stretch sm:items-center justify-between pt-2 border-t border-slate-100 dark:border-slate-700/70">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="inline-flex items-center space-x-1 text-[11px] font-bold text-slate-500 dark:text-slate-400">
              <Filter className="w-3.5 h-3.5" />
              <span>Filtres avancés :</span>
            </span>

            <select
              value={filterSubmitterId}
              onChange={(e) => {
                setFilterSubmitterId(e.target.value);
                setPage(1);
              }}
              aria-label="Filtrer par agent soumetteur"
              className="px-3 py-1.5 text-xs font-semibold bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-700 dark:text-slate-200 focus:outline-none"
            >
              <option value="ALL">Tous les agents ({submitters.length})</option>
              {submitters.map((sub) => (
                <option key={sub.id} value={sub.id}>
                  {sub.name}{sub.communeName ? ` (${sub.communeName})` : ''}
                </option>
              ))}
            </select>

            <div className="flex items-center space-x-1.5 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl px-2.5 py-1">
              <Calendar className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <span className="text-[11px] text-slate-500 dark:text-slate-400 font-semibold">Du</span>
              <input
                type="date"
                value={filterDateFrom}
                onChange={(e) => {
                  setFilterDateFrom(e.target.value);
                  setPage(1);
                }}
                aria-label="Date de soumission début"
                className="bg-transparent text-xs text-slate-800 dark:text-slate-200 focus:outline-none"
              />
              <span className="text-[11px] text-slate-500 dark:text-slate-400 font-semibold">au</span>
              <input
                type="date"
                value={filterDateTo}
                onChange={(e) => {
                  setFilterDateTo(e.target.value);
                  setPage(1);
                }}
                aria-label="Date de soumission fin"
                className="bg-transparent text-xs text-slate-800 dark:text-slate-200 focus:outline-none"
              />
            </div>

            {activeStage === 'REJECTED_RETURNED' && (
              <div className="flex flex-wrap gap-1.5">
                {[
                  { id: 'REJECTED_OR_RETURNED', label: `Tous (${summary.REJECTED_OR_RETURNED ?? 0})` },
                  { id: 'RETOURNE_POUR_CORRECTION', label: `À corriger (${summary.RETOURNE_POUR_CORRECTION ?? 0})` },
                  { id: 'REJETE', label: `Rejetés (${summary.REJETE ?? 0})` },
                ].map((sub) => (
                  <button
                    key={sub.id}
                    type="button"
                    onClick={() => {
                      setFilterStatus(sub.id);
                      setPage(1);
                    }}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                      filterStatus === sub.id
                        ? 'bg-rose-600 text-white'
                        : 'bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-300 border border-rose-200 dark:border-rose-800'
                    }`}
                  >
                    {sub.label}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="flex items-center justify-end gap-2">
            {filterStatus !== 'ALL' && (
              <button
                type="button"
                onClick={() => handleSelectStage('ALL')}
                className="px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-slate-100 hover:bg-slate-200 dark:bg-slate-700 dark:hover:bg-slate-600 text-slate-700 dark:text-slate-200 cursor-pointer"
              >
                Vue globale ({summary.ALL ?? 0})
              </button>
            )}
            <button
              type="button"
              onClick={handleResetFilters}
              className="px-2.5 py-1.5 rounded-lg text-[11px] font-bold text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer"
            >
              Réinitialiser
            </button>
          </div>
        </div>
      </div>

      {/* Feedback Toast */}
      {feedbackMessage && (
        <div
          className={`p-3.5 rounded-xl text-xs flex items-center justify-between border ${
            feedbackMessage.type === 'success'
              ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-900 dark:text-emerald-200 border-emerald-200 dark:border-emerald-800'
              : 'bg-red-50 dark:bg-red-950/50 text-red-900 dark:text-red-200 border-red-200 dark:border-red-800'
          }`}
        >
          <div className="flex items-center space-x-2">
            {feedbackMessage.type === 'success' ? (
              <CheckCircle className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
            ) : (
              <XCircle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0" />
            )}
            <span className="font-semibold">{feedbackMessage.text}</span>
          </div>
          <button
            onClick={() => setFeedbackMessage(null)}
            className="font-bold text-slate-500 hover:text-slate-800 dark:hover:text-white p-1 cursor-pointer"
          >
            ✕
          </button>
        </div>
      )}

      {/* Main Grid: Left List (5 Cols) + Right Inspector Pane (7 Cols) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 min-w-0">
        {/* Left Dossiers List */}
        <div className="lg:col-span-5 space-y-3 min-w-0">
          {isLoading && items.length === 0 ? (
            <div className="p-12 text-center text-slate-400 text-xs bg-white dark:bg-slate-800 rounded-2xl border border-slate-200 dark:border-slate-700">
              <RefreshCw className="w-6 h-6 mx-auto mb-2 animate-spin text-slate-400" />
              Chargement des dossiers d instruction...
            </div>
          ) : items.length === 0 ? (
            <div className="p-10 text-center text-slate-400 text-xs bg-white dark:bg-slate-800 rounded-2xl border border-slate-200 dark:border-slate-700">
              <FileText className="w-8 h-8 mx-auto mb-2 stroke-1 text-slate-300 dark:text-slate-600" />
              Aucun dossier dans cette catégorie.
            </div>
          ) : (
            items.map((item) => {
              const itemStatus = getItemStatus(item);
              const isSelected = selectedItem?.id === item.id;
              const isRejected = itemStatus === 'REJETE';
              const isReturned = itemStatus === 'RETOURNE_POUR_CORRECTION';
              const isValidated = itemStatus === 'VALIDE';
              const isLevel3 = itemStatus === 'EN_ATTENTE_NIVEAU3';

              return (
                <div
                  key={item.id}
                  onClick={() => {
                    setSelectedItem(item);
                    setFeedbackMessage(null);
                  }}
                  className={`p-4 bg-white dark:bg-slate-800 border rounded-2xl cursor-pointer transition shadow-xs min-w-0 ${
                    isSelected
                      ? 'border-slate-900 dark:border-slate-300 ring-2 ring-slate-900/10 dark:ring-slate-400/20'
                      : 'border-slate-200 dark:border-slate-700/80 hover:border-slate-300 dark:hover:border-slate-600'
                  }`}
                >
                  <div className="flex justify-between items-start gap-2">
                    <div className="flex items-center space-x-2 truncate">
                      <span className="font-mono text-xs font-bold text-slate-700 dark:text-slate-300">
                        {item.requestNumber}
                      </span>
                      <span className="text-[10px] bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-300 px-2 py-0.5 rounded-md font-extrabold uppercase">
                        {item.entityType === 'DRIVER_ENROLMENT'
                          ? 'CHAUFFEUR'
                          : item.entityType === 'VEHICLE_ENROLMENT'
                          ? 'VÉHICULE'
                          : 'PROPRIÉTAIRE'}
                      </span>
                    </div>

                    <span
                      className={`text-[10px] font-extrabold px-2 py-0.5 rounded-full shrink-0 ${
                        isValidated
                          ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300'
                          : isRejected
                          ? 'bg-rose-100 dark:bg-rose-950/60 text-rose-800 dark:text-rose-300'
                          : isReturned
                          ? 'bg-orange-100 dark:bg-orange-950/60 text-orange-800 dark:text-orange-300'
                          : isLevel3
                          ? 'bg-indigo-100 dark:bg-indigo-950/60 text-indigo-800 dark:text-indigo-300'
                          : 'bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-300'
                      }`}
                    >
                      {isValidated
                        ? 'VALIDÉ'
                        : isRejected
                        ? 'REJETÉ'
                        : isReturned
                        ? 'À CORRIGER'
                        : isLevel3
                        ? 'EN ATTENTE DIRECTEUR'
                        : 'EN ATTENTE CHEF'}
                    </span>
                  </div>

                  <div className="mt-2.5">
                    <div className="text-sm font-bold text-slate-900 dark:text-white truncate">
                      {item.applicantName}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5 font-mono">
                      {item.targetDetails}
                    </div>
                  </div>

                  {/* Rejection Snippet Preview */}
                  {(isRejected || isReturned) && item.history?.[0]?.comment && (
                    <div className="mt-2 p-2 bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900 rounded-lg text-[11px] text-rose-800 dark:text-rose-300 truncate">
                      <span className="font-bold">Motif :</span> « {item.history[0].comment} »
                    </div>
                  )}

                  <div className="mt-3 pt-2.5 border-t border-slate-100 dark:border-slate-700/60 flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                    <div className="flex items-center space-x-2 truncate">
                      <span className="inline-flex items-center space-x-1 truncate">
                        <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        <span className="truncate">{item.communeName}</span>
                      </span>
                      <span className="truncate text-slate-400">• {item.submitterName}</span>
                    </div>
                    <span className="shrink-0">{item.submittedAt ? new Date(item.submittedAt).toLocaleDateString('fr-FR') : ''}</span>
                  </div>
                </div>
              );
            })
          )}

          {/* Pagination Controls */}
          {pagination.total > 0 && (
            <div className="flex items-center justify-between px-3 py-2.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs">
              <span className="text-slate-500 dark:text-slate-400 font-medium">
                Page <strong>{pagination.page}</strong> / <strong>{pagination.totalPages}</strong> ({pagination.total} dossier{pagination.total > 1 ? 's' : ''})
              </span>
              <div className="flex items-center space-x-1.5">
                <button
                  type="button"
                  disabled={pagination.page <= 1 || isLoading}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-40 cursor-pointer"
                  title="Page précédente"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  disabled={pagination.page >= pagination.totalPages || isLoading}
                  onClick={() => setPage((p) => Math.min(pagination.totalPages, p + 1))}
                  className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-40 cursor-pointer"
                  title="Page suivante"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Right Inspector & Decision Desk (7 Cols) */}
        <div className="lg:col-span-7 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-2xl p-5 sm:p-6 shadow-xs min-w-0">
          {selectedItem ? (
            <div className="space-y-6 min-w-0">
              {/* Dossier Header */}
              <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2 pb-4 border-b border-slate-100 dark:border-slate-700">
                <div className="min-w-0">
                  <div className="flex items-center space-x-2">
                    <h2 className="text-lg font-black text-slate-900 dark:text-white truncate">
                      {selectedItem.applicantName}
                    </h2>
                    <span className="text-xs font-mono font-bold text-slate-500 dark:text-slate-400 shrink-0">
                      ({selectedItem.requestNumber})
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Tél : <span className="font-mono font-semibold text-slate-700 dark:text-slate-300">{selectedItem.applicantPhone}</span> • Soumis par{' '}
                    <span className="font-semibold">{selectedItem.submitterName}</span>
                    {selectedItem.submittedAt && (
                      <span> le {new Date(selectedItem.submittedAt).toLocaleString('fr-FR')}</span>
                    )}
                  </p>
                </div>

                <div className="sm:text-right shrink-0">
                  <div className="text-[10px] uppercase font-bold text-slate-400 dark:text-slate-500">
                    Palier d Instruction
                  </div>
                  {(() => {
                    const st = getItemStatus(selectedItem);
                    const palierLabel =
                      st === 'EN_ATTENTE_NIVEAU3'
                        ? 'Directeur Général (N3)'
                        : st === 'VALIDE'
                        ? 'Validé Définitivement (N3)'
                        : st === 'REJETE'
                        ? 'Dossier Rejeté'
                        : st === 'RETOURNE_POUR_CORRECTION'
                        ? 'Agent Enrôleur (N1 — À corriger)'
                        : 'Chef des Agents (N2)';
                    return (
                      <div className="text-xs font-black text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-950/60 px-2.5 py-1 rounded-lg border border-blue-200 dark:border-blue-800 inline-block mt-0.5">
                        {palierLabel}
                      </div>
                    );
                  })()}
                </div>
              </div>

              {/* Target Entity Detailed Inspection Card */}
              {(selectedItem as any).targetEntity && (
                <div className="p-3.5 bg-slate-50 dark:bg-slate-900/50 border border-slate-200 dark:border-slate-700 rounded-xl grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs">
                  {selectedItem.entityType === 'DRIVER_ENROLMENT' ? (
                    <>
                      <div>
                        <span className="text-[10px] text-slate-400 uppercase block">NIN</span>
                        <span className="font-mono font-semibold text-slate-800 dark:text-slate-200">
                          {(selectedItem as any).targetEntity?.person?.nin || '—'}
                        </span>
                      </div>
                      <div>
                        <span className="text-[10px] text-slate-400 uppercase block">N° Permis</span>
                        <span className="font-mono font-semibold text-slate-800 dark:text-slate-200">
                          {(selectedItem as any).targetEntity?.drivingLicenseNumber || 'Non renseigné'}
                        </span>
                      </div>
                      <div>
                        <span className="text-[10px] text-slate-400 uppercase block">Catégorie / Secteur</span>
                        <span className="font-semibold text-slate-800 dark:text-slate-200">
                          {(selectedItem as any).targetEntity?.licenseCategory || 'B'} •{' '}
                          {(selectedItem as any).targetEntity?.transportSector || 'Standard'}
                        </span>
                      </div>
                      <div>
                        <span className="text-[10px] text-slate-400 uppercase block">Expiration Permis</span>
                        <span className="font-semibold text-slate-800 dark:text-slate-200">
                          {(selectedItem as any).targetEntity?.licenseExpirationDate
                            ? new Date((selectedItem as any).targetEntity.licenseExpirationDate).toLocaleDateString('fr-FR')
                            : '—'}
                        </span>
                      </div>
                      <div>
                        <span className="text-[10px] text-slate-400 uppercase block">Commune</span>
                        <span className="font-semibold text-slate-800 dark:text-slate-200">
                          {selectedItem.communeName || '—'}
                        </span>
                      </div>
                      <div>
                        <span className="text-[10px] text-slate-400 uppercase block">Urgence</span>
                        <span className="font-mono text-slate-700 dark:text-slate-300">
                          {(selectedItem as any).targetEntity?.emergencyContactPhone || '—'}
                        </span>
                      </div>
                      {Array.isArray((selectedItem as any).targetEntity?.assignments) &&
                        (selectedItem as any).targetEntity.assignments.length > 0 && (
                          <div className="col-span-2 sm:col-span-3 pt-2 mt-1 border-t border-slate-200 dark:border-slate-700">
                            <span className="text-[10px] text-slate-400 uppercase font-bold block mb-1">
                              Véhicule(s) Assigné(s) au Chauffeur
                            </span>
                            <div className="flex flex-wrap gap-2">
                              {(selectedItem as any).targetEntity.assignments.map((assign: any, idx: number) => (
                                <span
                                  key={assign.id || idx}
                                  className="inline-flex items-center space-x-1.5 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-slate-800 dark:text-slate-200"
                                >
                                  <Car className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                                  <span className="font-mono font-bold">
                                    {assign.vehicle?.plateNumber || 'Sans plaque'}
                                  </span>
                                  {assign.vehicle?.make && (
                                    <span>
                                      • {assign.vehicle.make} {assign.vehicle.model || ''}
                                    </span>
                                  )}
                                  {assign.vehicle?.owner?.person && (
                                    <span className="text-slate-500">
                                      (Prop. {assign.vehicle.owner.person.firstName}{' '}
                                      {assign.vehicle.owner.person.lastName})
                                    </span>
                                  )}
                                </span>
                              ))}
                            </div>
                          </div>
                        )}
                    </>
                  ) : selectedItem.entityType === 'VEHICLE_ENROLMENT' ? (
                    <>
                      <div>
                        <span className="text-[10px] text-slate-400 uppercase block">Plaque</span>
                        <span className="font-mono font-bold text-slate-900 dark:text-white">
                          {(selectedItem as any).targetEntity?.plateNumber || '—'}
                        </span>
                      </div>
                      <div>
                        <span className="text-[10px] text-slate-400 uppercase block">N° Carte Grise</span>
                        <span className="font-mono font-semibold text-slate-800 dark:text-slate-200">
                          {(selectedItem as any).targetEntity?.registrationCardNumber || 'Non renseigné'}
                        </span>
                      </div>
                      <div>
                        <span className="text-[10px] text-slate-400 uppercase block">VIN / Châssis</span>
                        <span className="font-mono text-slate-800 dark:text-slate-200">
                          {(selectedItem as any).targetEntity?.chassisVin || '—'}
                        </span>
                      </div>
                      <div>
                        <span className="text-[10px] text-slate-400 uppercase block">ATR / Type</span>
                        <span className="font-semibold text-slate-800 dark:text-slate-200">
                          {(selectedItem as any).targetEntity?.atrNumber || '—'} •{' '}
                          {(selectedItem as any).targetEntity?.vehicleType || '—'}
                        </span>
                      </div>
                      <div>
                        <span className="text-[10px] text-slate-400 uppercase block">Marque / Modèle</span>
                        <span className="font-semibold text-slate-800 dark:text-slate-200">
                          {(selectedItem as any).targetEntity?.make || ''} {(selectedItem as any).targetEntity?.model || ''}
                        </span>
                      </div>
                      <div>
                        <span className="text-[10px] text-slate-400 uppercase block">Commune</span>
                        <span className="font-semibold text-slate-800 dark:text-slate-200">
                          {selectedItem.communeName || '—'}
                        </span>
                      </div>
                      {((selectedItem as any).targetEntity?.owner ||
                        (Array.isArray((selectedItem as any).targetEntity?.assignments) &&
                          (selectedItem as any).targetEntity.assignments.length > 0)) && (
                        <div className="col-span-2 sm:col-span-3 pt-2 mt-1 border-t border-slate-200 dark:border-slate-700 grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {(selectedItem as any).targetEntity?.owner && (
                            <div>
                              <span className="text-[10px] text-slate-400 uppercase block">Propriétaire Légal</span>
                              <span className="font-semibold text-slate-800 dark:text-slate-200">
                                {(selectedItem as any).targetEntity.owner.businessName ||
                                  `${(selectedItem as any).targetEntity.owner.person?.firstName || ''} ${
                                    (selectedItem as any).targetEntity.owner.person?.lastName || ''
                                  }`.trim()}
                              </span>
                            </div>
                          )}
                          {Array.isArray((selectedItem as any).targetEntity?.assignments) &&
                            (selectedItem as any).targetEntity.assignments[0]?.driver && (
                              <div>
                                <span className="text-[10px] text-slate-400 uppercase block">Chauffeur Assigné</span>
                                <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                                  {(selectedItem as any).targetEntity.assignments[0].driver.person?.firstName}{' '}
                                  {(selectedItem as any).targetEntity.assignments[0].driver.person?.lastName}
                                  {(selectedItem as any).targetEntity.assignments[0].driver.drivingLicenseNumber
                                    ? ` (${(selectedItem as any).targetEntity.assignments[0].driver.drivingLicenseNumber})`
                                    : ''}
                                </span>
                              </div>
                            )}
                        </div>
                      )}
                    </>
                  ) : (
                    <>
                      <div>
                        <span className="text-[10px] text-slate-400 uppercase block">Type Propriétaire</span>
                        <span className="font-semibold text-slate-800 dark:text-slate-200">
                          {(selectedItem as any).targetEntity?.ownerType || 'INDIVIDU'}
                        </span>
                      </div>
                      <div>
                        <span className="text-[10px] text-slate-400 uppercase block">NIN / NIM</span>
                        <span className="font-mono font-semibold text-slate-800 dark:text-slate-200">
                          {(selectedItem as any).targetEntity?.person?.nin || 'Non renseigné'}
                        </span>
                      </div>
                      <div>
                        <span className="text-[10px] text-slate-400 uppercase block">Commune</span>
                        <span className="font-semibold text-slate-800 dark:text-slate-200">
                          {selectedItem.communeName || '—'}
                        </span>
                      </div>
                    </>
                  )}
                </div>
              )}

              {/* Validated Dossier Credential Issuance Shortcut (Strictly Permitted Roles) */}
              {getItemStatus(selectedItem) === 'VALIDE' &&
                (selectedItem.entityType === 'DRIVER_ENROLMENT' ||
                  selectedItem.entityType === 'VEHICLE_ENROLMENT') && (
                  <div className="p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs">
                    <div>
                      <span className="font-bold text-emerald-900 dark:text-emerald-200 block">
                        Dossier Validé Définitivement (Niveau 3)
                      </span>
                      <span className="text-[11px] text-emerald-800 dark:text-emerald-300">
                        {selectedItem.entityType === 'DRIVER_ENROLMENT'
                          ? (selectedItem as any).targetEntity?.officialBadgeNumber
                            ? `Numéro officiel AOTUC attribué : ${(selectedItem as any).targetEntity.officialBadgeNumber}`
                            : 'Chauffeur ACTIF — éligible au titre sécurisé dans Badges Chauffeurs (CR80).'
                          : (selectedItem as any).targetEntity?.aotucLicenseNumber
                          ? `Licence d exploitation AOTUC : ${(selectedItem as any).targetEntity.aotucLicenseNumber}`
                          : 'Véhicule ACTIF — éligible à la vignette / licence de transport.'}
                      </span>
                    </div>
                    {onNavigateTab && (canIssueCredentials || canReadCredentials) && (
                      <button
                        type="button"
                        onClick={() =>
                          onNavigateTab(
                            selectedItem.entityType === 'DRIVER_ENROLMENT' ? 'badges' : 'licences'
                          )
                        }
                        className="inline-flex items-center justify-center space-x-1.5 px-3.5 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-bold shrink-0 cursor-pointer"
                      >
                        <IdCard className="w-3.5 h-3.5" />
                        <span>
                          {selectedItem.entityType === 'DRIVER_ENROLMENT'
                            ? canIssueCredentials
                              ? 'Émettre / Gérer le Badge CR80'
                              : 'Consulter le Badge CR80'
                            : canIssueCredentials
                            ? 'Émettre / Gérer la Licence'
                            : 'Consulter la Licence'}
                        </span>
                      </button>
                    )}
                  </div>
                )}

              {/* Prominent Rejection Banner if Rejected or Returned */}
              {(() => {
                const selectedStatus = getItemStatus(selectedItem);
                if (selectedStatus !== 'REJETE' && selectedStatus !== 'RETOURNE_POUR_CORRECTION') return null;
                return (
                  <div className="p-4 rounded-xl border bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-900 space-y-2">
                    <div className="flex items-center space-x-2 text-rose-900 dark:text-rose-200 font-bold text-xs uppercase tracking-wide">
                      <AlertTriangle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
                      <span>
                        {selectedStatus === 'REJETE'
                          ? 'Dossier Rejeté Définitivement'
                          : 'Dossier Renvoyé pour Correction'}
                      </span>
                    </div>

                    {selectedItem.history?.[0]?.comment ? (
                      <div className="p-3 bg-white dark:bg-slate-900/80 rounded-lg border border-rose-100 dark:border-rose-900/60 text-xs">
                        <div className="text-slate-500 dark:text-slate-400 text-[11px] mb-1">
                          Motif consigné par <span className="font-bold text-slate-800 dark:text-slate-200">{selectedItem.history[0].reviewerName}</span> le {selectedItem.history[0].timestamp} :
                        </div>
                        <div className="text-rose-950 dark:text-rose-200 font-medium italic">
                          « {selectedItem.history[0].comment} »
                        </div>
                      </div>
                    ) : (
                      <div className="text-xs text-rose-800 dark:text-rose-300 italic">
                        Aucun motif textuel n a été archivé pour cette décision.
                      </div>
                    )}

                    <p className="text-[11px] text-rose-700 dark:text-rose-400">
                      {selectedStatus === 'REJETE'
                        ? 'L entité rattachée à ce dossier est actuellement INACTIVE dans le système officiel.'
                        : 'L agent enrôleur doit corriger les pièces ou données signalées et soumettre à nouveau le dossier.'}
                    </p>
                  </div>
                );
              })()}

              {/* Uploaded Documents List */}
              <div className="space-y-2">
                <div className="text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider flex items-center justify-between">
                  <span>Pièces Justificatives Biométriques</span>
                  <span className="text-[11px] text-slate-400 font-normal">
                    {selectedItem.documents?.length || 0} document(s)
                  </span>
                </div>

                {selectedItem.documents && selectedItem.documents.length > 0 ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {selectedItem.documents.map((doc, idx) => {
                      const docStatus = String(doc.status || (doc.url ? 'VALIDE' : 'PAS_DISPONIBLE')).toUpperCase();
                      const statusBadgeClass =
                        docStatus === 'VALIDE'
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800'
                          : docStatus === 'NON_VALIDE'
                          ? 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800'
                          : 'bg-slate-100 text-slate-600 border-slate-300 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700';
                      const statusText =
                        docStatus === 'VALIDE'
                          ? 'VALIDE'
                          : docStatus === 'NON_VALIDE'
                          ? 'NON VALIDE'
                          : 'PAS DISPONIBLE';

                      return (
                        <div
                          key={idx}
                          className="p-2.5 bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-700 rounded-xl flex flex-col gap-1.5 text-xs"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center space-x-2 truncate min-w-0">
                              <FileText className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
                              <span className="truncate text-slate-800 dark:text-slate-200 font-medium">
                                {doc.label}
                              </span>
                            </div>
                            {doc.url && doc.url !== '#' ? (
                              <button
                                type="button"
                                onClick={() => handleOpenDocument({ label: doc.label, url: doc.url! })}
                                className="inline-flex items-center space-x-1 text-blue-600 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300 px-2 py-1 rounded-lg hover:bg-blue-50 dark:hover:bg-blue-950/40 font-bold shrink-0 cursor-pointer"
                                title="Prévisualiser / Ouvrir la pièce justificative"
                              >
                                <Eye className="w-3.5 h-3.5" />
                                <span className="text-[11px]">Ouvrir</span>
                              </button>
                            ) : (
                              <span className="text-[10px] text-slate-500 shrink-0">
                                {docStatus === 'VALIDE' ? 'Photo manquante' : 'Sans photo (non bloquant)'}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center justify-between gap-2">
                            <span className={`px-2 py-0.5 text-[10px] font-bold rounded border ${statusBadgeClass}`}>
                              {statusText}
                            </span>
                            {doc.statusNote && (
                              <span className="text-[10px] text-slate-500 truncate italic">
                                {doc.statusNote}
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="p-3 bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-400 text-center">
                    Aucun document physique numérisé joint à ce dossier.
                  </div>
                )}
              </div>

              {/* Chronological History Steps */}
              <div className="space-y-2">
                <div className="text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider">
                  Traçabilité &amp; Historique des Décisions
                </div>
                <div className="border border-slate-200 dark:border-slate-700 rounded-xl p-3 bg-slate-50 dark:bg-slate-900/50 space-y-3">
                  {selectedItem.history && selectedItem.history.length > 0 ? (
                    selectedItem.history.map((step, idx) => (
                      <div key={idx} className="text-xs flex items-start space-x-2.5">
                        <div
                          className={`w-2.5 h-2.5 rounded-full mt-1.5 shrink-0 ${
                            step.action === 'APPROVE_FINAL'
                              ? 'bg-emerald-500'
                              : step.action === 'REJECT'
                              ? 'bg-rose-500'
                              : step.action === 'RETURN_FOR_CORRECTION'
                              ? 'bg-orange-500'
                              : 'bg-blue-500'
                          }`}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="font-bold text-slate-900 dark:text-white">
                            {step.reviewerName}{' '}
                            <span className="text-slate-500 dark:text-slate-400 font-normal">
                              ({step.role})
                            </span>{' '}
                            —{' '}
                            <span
                              className={`font-black ${
                                step.action === 'APPROVE_FINAL'
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : step.action === 'REJECT'
                                  ? 'text-rose-600 dark:text-rose-400'
                                  : step.action === 'RETURN_FOR_CORRECTION'
                                  ? 'text-orange-600 dark:text-orange-400'
                                  : 'text-blue-600 dark:text-blue-400'
                              }`}
                            >
                              {step.action}
                            </span>
                          </div>
                          {step.comment && (
                            <div className="p-2 mt-1 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-700 dark:text-slate-300 italic">
                              « {step.comment} »
                            </div>
                          )}
                          <div className="text-[10px] text-slate-400 dark:text-slate-500 mt-0.5">
                            {step.timestamp}
                          </div>
                        </div>
                      </div>
                    ))
                  ) : (
                    <div className="text-xs text-slate-400 text-center py-2">
                      Dossier en attente d instruction initiale par le Chef des Agents.
                    </div>
                  )}
                </div>
              </div>

              {/* Decision Action Bar (Role-Aware) */}
              <div className="pt-4 border-t border-slate-200 dark:border-slate-700 space-y-3">
                <div className="text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider">
                  Décision Administrative
                </div>

                {(() => {
                  const selectedStatus = getItemStatus(selectedItem);
                  const isOwnSubmission = Boolean(
                    selectedItem.submitterId &&
                      currentUser?.id &&
                      selectedItem.submitterId === currentUser.id
                  );
                  const canChefValidateL2 =
                    canApproveL2 &&
                    selectedStatus === 'SOUMIS_NIVEAU2' &&
                    !isOwnSubmission;
                  const canDirectorValidateL3 =
                    canApproveL3 &&
                    selectedStatus === 'EN_ATTENTE_NIVEAU3' &&
                    !isOwnSubmission;

                  if (canApproveL2 && !canApproveL3) {
                    if (canChefValidateL2) {
                      return (
                        <div className="space-y-2.5">
                          <div className="flex flex-col sm:flex-row flex-wrap gap-2.5">
                            {/* Validate Level 2 & Forward to Director */}
                            <button
                              type="button"
                              onClick={() => handleExecuteTransition('FORWARD_TO_L3')}
                              disabled={isSubmitting}
                              className="flex-1 min-h-[44px] justify-center flex items-center space-x-1.5 bg-[#009460] hover:bg-emerald-700 text-white text-xs font-bold px-4 py-2.5 rounded-xl transition shadow-xs disabled:opacity-50 cursor-pointer"
                            >
                              <CheckCircle className="w-4 h-4" />
                              <span>Valider Niv. 2 &amp; Transmettre au Directeur</span>
                            </button>

                            {/* Return for Correction Button */}
                            <button
                              type="button"
                              onClick={() => {
                                setReturnError(null);
                                setReturnComment('');
                                setIsReturnModalOpen(true);
                              }}
                              disabled={isSubmitting}
                              className="w-full sm:w-auto min-h-[44px] justify-center flex items-center space-x-1.5 bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold px-4 py-2.5 rounded-xl transition shadow-xs disabled:opacity-50 cursor-pointer"
                            >
                              <RotateCcw className="w-4 h-4" />
                              <span>Renvoyer pour Correction</span>
                            </button>

                            {/* Reject Button */}
                            <button
                              type="button"
                              onClick={() => {
                                setRejectionError(null);
                                setRejectionComment('');
                                setIsRejectModalOpen(true);
                              }}
                              disabled={isSubmitting}
                              className="w-full sm:w-auto min-h-[44px] justify-center flex items-center space-x-1.5 bg-[#CE1126] hover:bg-red-700 text-white text-xs font-bold px-4 py-2.5 rounded-xl transition shadow-xs disabled:opacity-50 cursor-pointer"
                            >
                              <XCircle className="w-4 h-4" />
                              <span>Rejeter avec Remarque</span>
                            </button>
                          </div>
                          {canCorrectDossier &&
                            (selectedItem.entityType === 'DRIVER_ENROLMENT' ||
                              selectedItem.entityType === 'VEHICLE_ENROLMENT') &&
                            (selectedItem as any).targetEntity && (
                              <button
                                type="button"
                                onClick={handleOpenEditModal}
                                className="inline-flex items-center space-x-1.5 px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-bold transition cursor-pointer"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                                <span>Corriger les informations ou documents du dossier</span>
                              </button>
                            )}
                        </div>
                      );
                    }

                    if (isOwnSubmission && selectedStatus === 'SOUMIS_NIVEAU2') {
                      return (
                        <div className="space-y-2.5">
                          <div className="p-3.5 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 rounded-xl flex items-start space-x-2.5 text-xs text-amber-900 dark:text-amber-200">
                            <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                            <div>
                              <span className="font-bold block">Conflit d intérêt préventif</span>
                              <span>Vous avez vous-même soumis ce dossier. Conformément aux règles d intégrité AOTUC, la validation doit être effectuée par un autre Chef des Agents ou instructeur habilité.</span>
                            </div>
                          </div>
                          {canCorrectDossier &&
                            (selectedItem.entityType === 'DRIVER_ENROLMENT' ||
                              selectedItem.entityType === 'VEHICLE_ENROLMENT') &&
                            (selectedItem as any).targetEntity && (
                              <button
                                type="button"
                                onClick={handleOpenEditModal}
                                className="inline-flex items-center space-x-1.5 px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-bold transition cursor-pointer"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                                <span>Corriger les informations du dossier</span>
                              </button>
                            )}
                        </div>
                      );
                    }

                    if (selectedStatus === 'EN_ATTENTE_NIVEAU3') {
                      return (
                        <div className="p-3 bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800 rounded-xl text-xs text-indigo-900 dark:text-indigo-200">
                          <strong>Transmis au Directeur Général (Niveau 3) :</strong> Ce dossier a déjà reçu l avis favorable du Chef des Agents et attend la validation finale de la Direction.
                        </div>
                      );
                    }

                    return (
                      <div className="space-y-2.5">
                        <div className="p-3 bg-slate-100 dark:bg-slate-900 rounded-xl text-xs text-slate-600 dark:text-slate-400">
                          Statut actuel du dossier : <strong>{selectedStatus}</strong>.
                        </div>
                        {canCorrectDossier &&
                          (selectedItem.entityType === 'DRIVER_ENROLMENT' ||
                            selectedItem.entityType === 'VEHICLE_ENROLMENT') &&
                          (selectedItem as any).targetEntity && (
                            <div className="flex flex-wrap gap-2">
                              <button
                                type="button"
                                onClick={handleOpenEditModal}
                                className="inline-flex items-center space-x-1.5 px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-bold transition cursor-pointer"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                                <span>Corriger les informations du dossier</span>
                              </button>
                              {selectedStatus === 'RETOURNE_POUR_CORRECTION' && (
                                <button
                                  type="button"
                                  onClick={() => handleExecuteTransition('SUBMIT')}
                                  disabled={isSubmitting}
                                  className="inline-flex items-center space-x-1.5 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold transition cursor-pointer disabled:opacity-50"
                                >
                                  <CheckCircle className="w-3.5 h-3.5" />
                                  <span>Soumettre à nouveau (Niv. 2)</span>
                                </button>
                              )}
                            </div>
                          )}
                      </div>
                    );
                  }

                  if (canApproveL2 && isIT && selectedStatus === 'SOUMIS_NIVEAU2') {
                    if (canChefValidateL2) {
                      return (
                        <div className="space-y-2.5">
                          <div className="flex flex-col sm:flex-row flex-wrap gap-2.5">
                            <button
                              type="button"
                              onClick={() => handleExecuteTransition('FORWARD_TO_L3')}
                              disabled={isSubmitting}
                              className="flex-1 min-h-[44px] justify-center flex items-center space-x-1.5 bg-[#009460] hover:bg-emerald-700 text-white text-xs font-bold px-4 py-2.5 rounded-xl transition shadow-xs disabled:opacity-50 cursor-pointer"
                            >
                              <CheckCircle className="w-4 h-4" />
                              <span>Valider Niv. 2 &amp; Transmettre au Directeur</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => {
                                setReturnError(null);
                                setReturnComment('');
                                setIsReturnModalOpen(true);
                              }}
                              disabled={isSubmitting}
                              className="w-full sm:w-auto min-h-[44px] justify-center flex items-center space-x-1.5 bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold px-4 py-2.5 rounded-xl transition shadow-xs disabled:opacity-50 cursor-pointer"
                            >
                              <RotateCcw className="w-4 h-4" />
                              <span>Renvoyer pour Correction</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => {
                                setRejectionError(null);
                                setRejectionComment('');
                                setIsRejectModalOpen(true);
                              }}
                              disabled={isSubmitting}
                              className="w-full sm:w-auto min-h-[44px] justify-center flex items-center space-x-1.5 bg-[#CE1126] hover:bg-red-700 text-white text-xs font-bold px-4 py-2.5 rounded-xl transition shadow-xs disabled:opacity-50 cursor-pointer"
                            >
                              <XCircle className="w-4 h-4" />
                              <span>Rejeter avec Remarque</span>
                            </button>
                          </div>
                          {canCorrectDossier &&
                            (selectedItem.entityType === 'DRIVER_ENROLMENT' ||
                              selectedItem.entityType === 'VEHICLE_ENROLMENT') &&
                            (selectedItem as any).targetEntity && (
                              <button
                                type="button"
                                onClick={handleOpenEditModal}
                                className="inline-flex items-center space-x-1.5 px-4 py-2 bg-slate-900 hover:bg-slate-800 dark:bg-slate-100 dark:hover:bg-white text-white dark:text-slate-900 rounded-xl text-xs font-bold transition cursor-pointer"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                                <span>Corriger les informations du dossier</span>
                              </button>
                            )}
                        </div>
                      );
                    }
                    if (isOwnSubmission) {
                      return (
                        <div className="p-3.5 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 rounded-xl flex items-start space-x-2.5 text-xs text-amber-900 dark:text-amber-200">
                          <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                          <div>
                            <span className="font-bold block">Conflit d intérêt préventif</span>
                            <span>Vous avez soumis ce dossier. Un autre instructeur habilité doit effectuer sa validation.</span>
                          </div>
                        </div>
                      );
                    }
                  }

                  if (canApproveL3) {
                    if (canDirectorValidateL3) {
                      return (
                        <div className="space-y-2.5">
                          <div className="flex flex-col sm:flex-row flex-wrap gap-2.5">
                            <button
                              type="button"
                              onClick={() => handleExecuteTransition('APPROVE_FINAL')}
                              disabled={isSubmitting}
                              className="flex-1 min-h-[44px] justify-center flex items-center space-x-1.5 bg-[#009460] hover:bg-emerald-700 text-white text-xs font-bold px-4 py-2.5 rounded-xl transition shadow-xs disabled:opacity-50 cursor-pointer"
                            >
                              <CheckCircle className="w-4 h-4" />
                              <span>Valider Définitivement (Activer Titre)</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => {
                                setReturnError(null);
                                setReturnComment('');
                                setIsReturnModalOpen(true);
                              }}
                              disabled={isSubmitting}
                              className="w-full sm:w-auto min-h-[44px] justify-center flex items-center space-x-1.5 bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold px-4 py-2.5 rounded-xl transition shadow-xs disabled:opacity-50 cursor-pointer"
                            >
                              <RotateCcw className="w-4 h-4" />
                              <span>Renvoyer pour Correction</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => {
                                setRejectionError(null);
                                setRejectionComment('');
                                setIsRejectModalOpen(true);
                              }}
                              disabled={isSubmitting}
                              className="w-full sm:w-auto min-h-[44px] justify-center flex items-center space-x-1.5 bg-[#CE1126] hover:bg-red-700 text-white text-xs font-bold px-4 py-2.5 rounded-xl transition shadow-xs disabled:opacity-50 cursor-pointer"
                            >
                              <XCircle className="w-4 h-4" />
                              <span>Rejeter Définitivement</span>
                            </button>
                          </div>
                          {canCorrectDossier &&
                            (selectedItem.entityType === 'DRIVER_ENROLMENT' ||
                              selectedItem.entityType === 'VEHICLE_ENROLMENT') &&
                            (selectedItem as any).targetEntity && (
                              <button
                                type="button"
                                onClick={handleOpenEditModal}
                                className="inline-flex items-center space-x-1.5 px-4 py-2 bg-slate-900 hover:bg-slate-800 dark:bg-slate-100 dark:hover:bg-white text-white dark:text-slate-900 rounded-xl text-xs font-bold transition cursor-pointer"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                                <span>Corriger les informations du dossier</span>
                              </button>
                            )}
                        </div>
                      );
                    }

                    if (isOwnSubmission && selectedStatus === 'EN_ATTENTE_NIVEAU3') {
                      return (
                        <div className="p-3.5 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 rounded-xl flex items-start space-x-2.5 text-xs text-amber-900 dark:text-amber-200">
                          <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                          <div>
                            <span className="font-bold block">Conflit d intérêt préventif</span>
                            <span>Vous avez vous-même soumis ce dossier. La validation finale Niveau 3 doit être effectuée par un autre décideur habilité.</span>
                          </div>
                        </div>
                      );
                    }

                    return (
                      <div className="space-y-2.5">
                        <div className="p-3 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 rounded-xl text-xs text-amber-900 dark:text-amber-200">
                          {selectedStatus === 'SOUMIS_NIVEAU2' ? (
                            <>
                              <span className="font-bold">Circuit Hiérarchique (N1 → N2 → N3) :</span> Ce dossier est en cours d instruction au <strong>Niveau 2 (Chef de Service)</strong>. La Direction Générale pourra rendre la décision finale dès qu il aura été transmis au Niveau 3.
                            </>
                          ) : (
                            <>
                              <span className="font-bold">{isIT ? 'Supervision IT' : 'Direction Générale'} :</span> Statut actuel du dossier : <strong>{selectedStatus}</strong>.
                            </>
                          )}
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {canCorrectDossier &&
                            (selectedItem.entityType === 'DRIVER_ENROLMENT' ||
                              selectedItem.entityType === 'VEHICLE_ENROLMENT') &&
                            (selectedItem as any).targetEntity && (
                              <button
                                type="button"
                                onClick={handleOpenEditModal}
                                className="inline-flex items-center space-x-1.5 px-4 py-2 bg-slate-900 hover:bg-slate-800 dark:bg-slate-100 dark:hover:bg-white text-white dark:text-slate-900 rounded-xl text-xs font-bold transition cursor-pointer"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                                <span>Corriger les informations du dossier</span>
                              </button>
                            )}
                          {isIT && selectedStatus === 'RETOURNE_POUR_CORRECTION' && (
                            <button
                              type="button"
                              onClick={() => handleExecuteTransition('SUBMIT')}
                              disabled={isSubmitting}
                              className="inline-flex items-center space-x-1.5 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold transition cursor-pointer disabled:opacity-50"
                            >
                              <CheckCircle className="w-3.5 h-3.5" />
                              <span>Soumettre à nouveau (Niv. 2)</span>
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  }

                  return (
                    <div className="space-y-2.5">
                      <div className="flex items-center space-x-2 p-3 bg-slate-100 dark:bg-slate-900 text-slate-600 dark:text-slate-400 rounded-xl text-xs">
                        <Lock className="w-4 h-4 text-slate-400 shrink-0" />
                        <span>
                          {selectedStatus === 'RETOURNE_POUR_CORRECTION'
                            ? 'Dossier retourné pour correction : modifiez les données ou documents puis soumettez à nouveau au Chef des Agents.'
                            : `Mode Consultation : Votre rôle (${currentUser.roleLabel}) ne dispose pas des pouvoirs de validation sur ce dossier.`}
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {canCorrectDossier &&
                          (selectedItem.entityType === 'DRIVER_ENROLMENT' ||
                            selectedItem.entityType === 'VEHICLE_ENROLMENT') &&
                          (selectedItem as any).targetEntity && (
                            <button
                              type="button"
                              onClick={handleOpenEditModal}
                              className="inline-flex items-center space-x-1.5 px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold transition cursor-pointer"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                              <span>Corriger les informations / pièces</span>
                            </button>
                          )}
                        {isAgentTerrain && selectedStatus === 'RETOURNE_POUR_CORRECTION' && (
                          <button
                            type="button"
                            onClick={() => handleExecuteTransition('SUBMIT')}
                            disabled={isSubmitting}
                            className="inline-flex items-center space-x-1.5 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold transition cursor-pointer disabled:opacity-50"
                          >
                            <CheckCircle className="w-3.5 h-3.5" />
                            <span>Soumettre à nouveau au Chef des Agents</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })()}
              </div>
            </div>
          ) : (
            <div className="h-64 flex flex-col items-center justify-center text-slate-400 dark:text-slate-500 text-xs">
              <FileText className="w-10 h-10 mb-2 stroke-1 text-slate-300 dark:text-slate-600" />
              <span>Sélectionnez un dossier dans la liste de gauche pour afficher l instruction.</span>
            </div>
          )}
        </div>
      </div>

      {/* REJECTION MODAL WITH MANDATORY REMARK */}
      {isRejectModalOpen && selectedItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4">
          <div className="bg-white dark:bg-slate-800 rounded-2xl max-w-lg w-full p-6 space-y-4 border border-slate-200 dark:border-slate-700 shadow-2xl">
            <div className="flex items-start space-x-3">
              <div className="w-10 h-10 rounded-full bg-red-100 dark:bg-red-950/60 flex items-center justify-center text-red-600 dark:text-red-400 shrink-0">
                <XCircle className="w-6 h-6" />
              </div>
              <div>
                <h3 className="text-base font-black text-slate-900 dark:text-white">
                  Rejeter le Dossier d Enrôlement
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Dossier : <span className="font-mono font-bold text-slate-700 dark:text-slate-300">{selectedItem.requestNumber}</span> ({selectedItem.applicantName})
                </p>
              </div>
            </div>

            <p className="text-xs text-slate-600 dark:text-slate-300">
              Veuillez saisir une explication claire et précise détaillant la non-conformité. Cette remarque sera <strong>conservée en base de données</strong> et affichée à l agent enrôleur.
            </p>

            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider mb-1">
                Remarque Officielle de Rejet (Obligatoire)
              </label>
              <textarea
                rows={4}
                value={rejectionComment}
                onChange={(e) => {
                  setRejectionComment(e.target.value);
                  setRejectionError(null);
                }}
                placeholder="Ex : Document de visite technique expiré. Le numéro de châssis relevé sur la carte grise ne correspond pas à la photo du véhicule..."
                className="w-full text-xs p-3 bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#CE1126]"
              />
              <div className="flex justify-between items-center text-[10px] text-slate-400 mt-1">
                <span>Minimum 5 caractères requis.</span>
                <span>{rejectionComment.trim().length} caractère(s)</span>
              </div>
              {rejectionError && (
                <div className="text-xs text-red-600 dark:text-red-400 font-bold mt-1.5 flex items-center space-x-1">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  <span>{rejectionError}</span>
                </div>
              )}
            </div>

            <div className="flex items-center justify-end space-x-2.5 pt-2">
              <button
                type="button"
                onClick={() => {
                  setIsRejectModalOpen(false);
                  setRejectionComment('');
                  setRejectionError(null);
                }}
                disabled={isSubmitting}
                className="px-4 py-2.5 rounded-xl text-xs font-bold text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700 transition cursor-pointer"
              >
                Annuler
              </button>
              <button
                type="button"
                onClick={handleConfirmRejection}
                disabled={isSubmitting}
                className="px-5 py-2.5 bg-[#CE1126] hover:bg-red-700 text-white rounded-xl text-xs font-bold flex items-center space-x-1.5 transition disabled:opacity-50 cursor-pointer shadow-md shadow-red-500/20"
              >
                {isSubmitting ? (
                  <span>Enregistrement...</span>
                ) : (
                  <>
                    <XCircle className="w-4 h-4" />
                    <span>Confirmer le Rejet</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* RETURN FOR CORRECTION MODAL WITH MANDATORY REMARK */}
      {isReturnModalOpen && selectedItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4">
          <div className="bg-white dark:bg-slate-800 rounded-2xl max-w-lg w-full p-6 space-y-4 border border-slate-200 dark:border-slate-700 shadow-2xl">
            <div className="flex items-start space-x-3">
              <div className="w-10 h-10 rounded-full bg-amber-100 dark:bg-amber-950/60 flex items-center justify-center text-amber-600 dark:text-amber-400 shrink-0">
                <RotateCcw className="w-6 h-6" />
              </div>
              <div>
                <h3 className="text-base font-black text-slate-900 dark:text-white">
                  Renvoyer le Dossier pour Correction
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Dossier : <span className="font-mono font-bold text-slate-700 dark:text-slate-300">{selectedItem.requestNumber}</span> ({selectedItem.applicantName})
                </p>
              </div>
            </div>

            <p className="text-xs text-slate-600 dark:text-slate-300">
              Précisez à l agent enrôleur les pièces ou informations à rectifier. Le dossier repassera en statut <strong>À CORRIGER</strong>.
            </p>

            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider mb-1">
                Remarques &amp; Corrections Attendues (Obligatoire)
              </label>
              <textarea
                rows={4}
                value={returnComment}
                onChange={(e) => {
                  setReturnComment(e.target.value);
                  setReturnError(null);
                }}
                placeholder="Ex : La photo du permis est floue ou illisible. Veuillez re-scanner le recto et vérifier la date de validité..."
                className="w-full text-xs p-3 bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-500"
              />
              <div className="flex justify-between items-center text-[10px] text-slate-400 mt-1">
                <span>Minimum 5 caractères requis.</span>
                <span>{returnComment.trim().length} caractère(s)</span>
              </div>
              {returnError && (
                <div className="text-xs text-red-600 dark:text-red-400 font-bold mt-1.5 flex items-center space-x-1">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  <span>{returnError}</span>
                </div>
              )}
            </div>

            <div className="flex items-center justify-end space-x-2.5 pt-2">
              <button
                type="button"
                onClick={() => {
                  setIsReturnModalOpen(false);
                  setReturnComment('');
                  setReturnError(null);
                }}
                disabled={isSubmitting}
                className="px-4 py-2.5 rounded-xl text-xs font-bold text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700 transition cursor-pointer"
              >
                Annuler
              </button>
              <button
                type="button"
                onClick={handleConfirmReturn}
                disabled={isSubmitting}
                className="px-5 py-2.5 bg-amber-500 hover:bg-amber-600 text-white rounded-xl text-xs font-bold flex items-center space-x-1.5 transition disabled:opacity-50 cursor-pointer shadow-md shadow-amber-500/20"
              >
                {isSubmitting ? (
                  <span>Envoi...</span>
                ) : (
                  <>
                    <RotateCcw className="w-4 h-4" />
                    <span>Renvoyer à l Agent</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* AUTHENTICATED DOCUMENT PREVIEW MODAL */}
      {previewDoc && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4">
          <div className="bg-white dark:bg-slate-800 rounded-2xl max-w-3xl w-full overflow-hidden border border-slate-200 dark:border-slate-700 shadow-2xl flex flex-col max-h-[90vh]">
            <div className="px-5 py-3.5 bg-slate-900 text-white flex items-center justify-between shrink-0">
              <div className="flex items-center space-x-2 min-w-0">
                <FileText className="w-4 h-4 text-emerald-400 shrink-0" />
                <h3 className="text-sm font-extrabold truncate">{previewDoc.label}</h3>
              </div>
              <button
                type="button"
                onClick={handleCloseDocPreview}
                className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 flex-1 overflow-auto flex flex-col items-center justify-center bg-slate-100 dark:bg-slate-900 min-h-[300px]">
              {previewDoc.loading ? (
                <div className="text-center text-xs text-slate-500 space-y-2">
                  <RefreshCw className="w-6 h-6 mx-auto animate-spin text-emerald-600" />
                  <p>Déchiffrement et chargement sécurisé de la pièce...</p>
                </div>
              ) : previewDoc.error ? (
                <div className="p-6 text-center max-w-md space-y-2">
                  <AlertTriangle className="w-8 h-8 mx-auto text-amber-500" />
                  <p className="text-xs font-bold text-slate-800 dark:text-slate-200">{previewDoc.error}</p>
                </div>
              ) : previewDoc.blobUrl ? (
                previewDoc.mimeType.includes('pdf') ? (
                  <iframe
                    src={previewDoc.blobUrl}
                    title={previewDoc.label}
                    className="w-full h-[65vh] rounded-xl border border-slate-200 bg-white"
                  />
                ) : (
                  <img
                    src={previewDoc.blobUrl}
                    alt={previewDoc.label}
                    className="max-h-[65vh] max-w-full object-contain rounded-xl shadow-md bg-white"
                  />
                )
              ) : null}
            </div>

            <div className="px-5 py-3 border-t border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 flex items-center justify-end space-x-2 shrink-0">
              {previewDoc.blobUrl && (
                <>
                  <a
                    href={previewDoc.blobUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center space-x-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-slate-100 hover:bg-slate-200 dark:bg-slate-700 dark:hover:bg-slate-600 text-slate-800 dark:text-white"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>Ouvrir dans un nouvel onglet</span>
                  </a>
                  <a
                    href={previewDoc.blobUrl}
                    download={previewDoc.label.replace(/[^a-z0-9_\-\.]/gi, '_')}
                    className="inline-flex items-center space-x-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Télécharger</span>
                  </a>
                </>
              )}
              <button
                type="button"
                onClick={handleCloseDocPreview}
                className="px-4 py-2 rounded-xl text-xs font-bold bg-slate-900 hover:bg-slate-800 text-white cursor-pointer"
              >
                Fermer
              </button>
            </div>
          </div>
        </div>
      )}

      {/* AUTHORIZED DOSSIER CORRECTION MODAL (AUDITED - NEVER BYPASSES VALIDATION) */}
      {isEditModalOpen && selectedItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4">
          <form
            onSubmit={handleSaveCorrection}
            className="bg-white dark:bg-slate-800 rounded-2xl max-w-xl w-full overflow-hidden border border-slate-200 dark:border-slate-700 shadow-2xl flex flex-col max-h-[90vh]"
          >
            <div className="px-6 py-4 bg-slate-900 text-white flex items-center justify-between shrink-0">
              <div>
                <h3 className="text-sm font-black">
                  Corriger les Informations du Dossier ({selectedItem.requestNumber})
                </h3>
                <p className="text-[11px] text-slate-300">
                  Modification administrative/technique journalisée dans AuditLog (sans contournement de validation).
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsEditModalOpen(false)}
                className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-3 overflow-y-auto flex-1 text-xs">
              {editError && (
                <div className="p-3 bg-red-50 border border-red-200 text-red-800 rounded-xl font-bold flex items-center space-x-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{editError}</span>
                </div>
              )}

              {selectedItem.entityType === 'DRIVER_ENROLMENT' ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Prénom</label>
                    <input
                      type="text"
                      required
                      value={editForm.firstName || ''}
                      onChange={(e) => setEditForm((f) => ({ ...f, firstName: e.target.value }))}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                    />
                  </div>
                  <div>
                    <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Nom</label>
                    <input
                      type="text"
                      required
                      value={editForm.lastName || ''}
                      onChange={(e) => setEditForm((f) => ({ ...f, lastName: e.target.value }))}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                    />
                  </div>
                  <div>
                    <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Téléphone Principal</label>
                    <input
                      type="text"
                      required
                      value={editForm.phoneNumber || ''}
                      onChange={(e) => setEditForm((f) => ({ ...f, phoneNumber: e.target.value }))}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-white font-mono"
                    />
                  </div>
                  <div>
                    <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">N° Permis (optionnel)</label>
                    <input
                      type="text"
                      value={editForm.drivingLicenseNumber || ''}
                      onChange={(e) => setEditForm((f) => ({ ...f, drivingLicenseNumber: e.target.value }))}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-white font-mono"
                    />
                  </div>
                  <div>
                    <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Catégorie Permis</label>
                    <select
                      value={editForm.licenseCategory || 'B'}
                      onChange={(e) => setEditForm((f) => ({ ...f, licenseCategory: e.target.value }))}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                    >
                      {['A', 'B', 'C', 'C1', 'D', 'E'].map((c) => (
                        <option key={c} value={c}>{c}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Catégorie Transport (Badge)</label>
                    <select
                      value={editForm.transportSector || ''}
                      onChange={(e) => setEditForm((f) => ({ ...f, transportSector: e.target.value }))}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                    >
                      <option value="">Auto / Par défaut</option>
                      {AOTUC_CHAUFFEUR_CATEGORIES.map((cat) => (
                        <option key={cat.code} value={cat.code}>{cat.badgeTitle}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Expiration Permis</label>
                    <input
                      type="date"
                      value={editForm.licenseExpirationDate || ''}
                      onChange={(e) => setEditForm((f) => ({ ...f, licenseExpirationDate: e.target.value }))}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                    />
                  </div>
                  {isIntercommunalScope && (
                    <div>
                      <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Commune</label>
                      <select
                        value={editForm.commune || 'Matoto'}
                        onChange={(e) => setEditForm((f) => ({ ...f, commune: e.target.value }))}
                        className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                      >
                        {CONAKRY_COMMUNES.map((c) => (
                          <option key={c} value={c}>{c}</option>
                        ))}
                      </select>
                    </div>
                  )}
                  <div>
                    <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Contact d Urgence (Nom)</label>
                    <input
                      type="text"
                      value={editForm.emergencyContactName || ''}
                      onChange={(e) => setEditForm((f) => ({ ...f, emergencyContactName: e.target.value }))}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                    />
                  </div>
                  <div>
                    <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Téléphone d Urgence</label>
                    <input
                      type="text"
                      value={editForm.emergencyContactPhone || ''}
                      onChange={(e) => setEditForm((f) => ({ ...f, emergencyContactPhone: e.target.value }))}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-white font-mono"
                    />
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Immatriculation</label>
                    <input
                      type="text"
                      required
                      value={editForm.plateNumber || ''}
                      onChange={(e) => setEditForm((f) => ({ ...f, plateNumber: e.target.value }))}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-white font-mono"
                    />
                  </div>
                  <div>
                    <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Carte Grise (optionnel)</label>
                    <input
                      type="text"
                      value={editForm.registrationCardNumber || ''}
                      onChange={(e) => setEditForm((f) => ({ ...f, registrationCardNumber: e.target.value }))}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-white font-mono"
                    />
                  </div>
                  <div>
                    <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Châssis (VIN 17 car.)</label>
                    <input
                      type="text"
                      value={editForm.chassisVin || ''}
                      onChange={(e) => setEditForm((f) => ({ ...f, chassisVin: e.target.value.toUpperCase() }))}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-white font-mono"
                    />
                  </div>
                  <div>
                    <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Numéro ATR (optionnel)</label>
                    <input
                      type="text"
                      value={editForm.atrNumber || ''}
                      onChange={(e) => setEditForm((f) => ({ ...f, atrNumber: e.target.value.toUpperCase() }))}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-white font-mono"
                    />
                  </div>
                  <div>
                    <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Marque</label>
                    <input
                      type="text"
                      required
                      value={editForm.make || ''}
                      onChange={(e) => setEditForm((f) => ({ ...f, make: e.target.value }))}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                    />
                  </div>
                  <div>
                    <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Modèle</label>
                    <input
                      type="text"
                      required
                      value={editForm.model || ''}
                      onChange={(e) => setEditForm((f) => ({ ...f, model: e.target.value }))}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                    />
                  </div>
                  {isIntercommunalScope && (
                    <div>
                      <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Commune</label>
                      <select
                        value={editForm.commune || 'Matoto'}
                        onChange={(e) => setEditForm((f) => ({ ...f, commune: e.target.value }))}
                        className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                      >
                        {CONAKRY_COMMUNES.map((c) => (
                          <option key={c} value={c}>{c}</option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>
              )}

              {/* Document Statuses & Replacement Photo Uploads */}
              {Object.keys(editDocEdits).length > 0 && (
                <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-slate-700">
                  <div className="font-bold text-slate-700 dark:text-slate-300">
                    Statut &amp; Pièces Justificatives
                  </div>
                  {Object.entries(editDocEdits).map(([cat, info]) => (
                    <div
                      key={cat}
                      className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/50 space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-slate-800 dark:text-slate-200">
                          {cat === 'CARTE_GRISE'
                            ? 'Carte Grise (Recto)'
                            : cat === 'CARTE_GRISE_VERSO'
                            ? 'Carte Grise (Verso — Optionnel)'
                            : cat}
                        </span>
                        <select
                          value={info.status}
                          onChange={(e) =>
                            setEditDocEdits((prev) => ({
                              ...prev,
                              [cat]: { ...prev[cat], status: e.target.value as any },
                            }))
                          }
                          className="px-2 py-1 rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-white text-[11px] font-bold"
                        >
                          <option value="VALIDE">VALIDE (Photo obligatoire)</option>
                          <option value="NON_VALIDE">NON VALIDE (Photo optionnelle)</option>
                          <option value="PAS_DISPONIBLE">PAS DISPONIBLE (Photo optionnelle)</option>
                        </select>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <input
                          type="text"
                          placeholder="Note / commentaire document (optionnel)"
                          value={info.statusNote}
                          onChange={(e) =>
                            setEditDocEdits((prev) => ({
                              ...prev,
                              [cat]: { ...prev[cat], statusNote: e.target.value },
                            }))
                          }
                          className="px-2.5 py-1 rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-white text-[11px]"
                        />
                        <input
                          type="file"
                          accept="image/*"
                          onChange={async (e) => {
                            if (!e.target.files?.length) return;
                            const encoded = await readFilesAsEncodedPhotos(e.target.files, 1);
                            if (encoded[0]) {
                              setEditDocEdits((prev) => ({
                                ...prev,
                                [cat]: {
                                  ...prev[cat],
                                  file: {
                                    originalName: encoded[0].originalName,
                                    mimeType: encoded[0].mimeType,
                                    base64Data: encoded[0].base64Data,
                                  },
                                },
                              }));
                            }
                          }}
                          className="text-[10px] file:mr-2 file:py-1 file:px-2 file:rounded file:border-0 file:bg-blue-50 file:text-blue-700"
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {getItemStatus(selectedItem) === 'RETOURNE_POUR_CORRECTION' && (
                <label className="flex items-center space-x-2 p-2.5 rounded-lg bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={editResubmit}
                    onChange={(e) => setEditResubmit(e.target.checked)}
                    className="rounded border-slate-300 text-blue-600"
                  />
                  <span className="font-bold text-blue-900 dark:text-blue-200">
                    Soumettre automatiquement à nouveau au Chef des Agents après sauvegarde
                  </span>
                </label>
              )}

              <div>
                <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Motif de la correction (AuditLog)</label>
                <input
                  type="text"
                  placeholder="Ex : Rectification orthographe / numéro de permis / téléphone..."
                  value={editForm.correctionReason || ''}
                  onChange={(e) => setEditForm((f) => ({ ...f, correctionReason: e.target.value }))}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                />
              </div>
            </div>

            <div className="px-6 py-3.5 border-t border-slate-200 dark:border-slate-700 flex items-center justify-end space-x-2 shrink-0">
              <button
                type="button"
                onClick={() => setIsEditModalOpen(false)}
                className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer"
              >
                Annuler
              </button>
              <button
                type="submit"
                disabled={isSubmitting}
                className="px-5 py-2 rounded-xl text-xs font-bold bg-slate-900 hover:bg-slate-800 dark:bg-emerald-600 dark:hover:bg-emerald-700 text-white disabled:opacity-50 cursor-pointer"
              >
                {isSubmitting ? 'Enregistrement...' : 'Enregistrer la correction'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};

export default ValidationQueue;
