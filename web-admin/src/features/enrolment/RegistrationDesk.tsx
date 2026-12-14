import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  UserPlus,
  Car,
  Upload,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  Search,
  FileCheck,
  Shield,
  BadgeCheck,
  Lock,
  Camera,
  RefreshCw,
  PhoneCall,
  UserCheck,
  X,
  Eye,
  FileText,
  ExternalLink,
  Wifi,
  WifiOff,
  Layers,
  Edit3,
  ChevronLeft,
  ChevronRight,
  Archive,
  RotateCcw,
  Trash2,
  Building2,
  MapPin,
} from 'lucide-react';
import { UserContext } from '../../types';
import {
  buildApiUrl,
  getStoredAuthToken,
  getStoredAuthUser,
  parseApiResponse,
  prepareUploadDocumentFile,
} from '../../utils/api';
import { hasRolePermission, PERMISSIONS } from '../../utils/permissions';
import { ITLifecycleModal, LifecycleActionMode, LifecycleEntityType } from '../../components/ITLifecycleModal';
import {
  AOTUC_CHAUFFEUR_CATEGORIES,
  TransportSectorCode,
} from '../../utils/sectorColors';

const VIN_REGEX = /^[A-HJ-NPR-Z0-9]{17}$/;
import { CONAKRY_COMMUNES } from '../../config/communes';
import {
  saveOfflineDraft,
  listAgentDrafts,
  deleteOfflineDraft,
  cacheReferenceData,
  getCachedReferenceData,
  generateUuidV4,
  OfflineDraftRecord,
} from '../../utils/offlineStore';
import { syncManager, SyncManagerStats, SyncProgressSnapshot } from '../../utils/offlineSyncManager';
import { OfflineQueueModal } from './OfflineQueueModal';

interface DocumentItem {
  id: string;
  category: string;
  fileName?: string;
  mimeType?: string;
  fileSizeBytes?: number | null;
  status?: 'VALIDE' | 'NON_VALIDE' | 'PAS_DISPONIBLE' | string;
  statusNote?: string | null;
  hasPhoto?: boolean;
  verificationStatus?: string;
}

interface DriverRecord {
  id: string;
  personId: string;
  drivingLicenseNumber: string;
  licenseCategory: string;
  licenseExpirationDate: string;
  status: string;
  emergencyContactName?: string | null;
  emergencyContactPhone?: string | null;
  emergencyContactRelation?: string | null;
  unionId?: string | null;
  union?: { id: string; code: string; name: string } | null;
  createdAt: string;
  isArchived?: boolean;
  archivedAt?: string | null;
  archiveReason?: string | null;
  rejectionReason?: string | null;
  rejectionReviewer?: string | null;
  rejectionDate?: string | null;
  validationRequest?: any;
  person: {
    id: string;
    firstName: string;
    lastName: string;
    nin: string;
    phoneNumber: string;
    email?: string | null;
    address?: string | null;
    latitude?: number | null;
    longitude?: number | null;
    commune?: { id: string; name: string; code: string } | null;
    documents?: DocumentItem[];
  };
  documents?: DocumentItem[];
}

interface OwnerRecord {
  id: string;
  personId: string;
  ownerType: 'INDIVIDU' | 'ENTREPRISE';
  businessName?: string | null;
  taxNumber?: string | null;
  unionId?: string | null;
  isArchived?: boolean;
  archivedAt?: string | null;
  archiveReason?: string | null;
  union?: { id: string; code: string; name: string } | null;
  person: {
    id: string;
    firstName: string;
    lastName: string;
    nin: string;
    phoneNumber: string;
    commune?: { id: string; name: string; code: string } | null;
  };
}

interface VehicleRecord {
  id: string;
  ownerId: string;
  plateNumber: string;
  registrationCardNumber: string;
  chassisVin: string;
  atrNumber?: string | null;
  aotucLicenseNumber?: string | null;
  vehicleType: string;
  make: string;
  model: string;
  year?: number | null;
  seatingCapacity?: number | null;
  status: string;
  createdAt: string;
  isArchived?: boolean;
  archivedAt?: string | null;
  archiveReason?: string | null;
  rejectionReason?: string | null;
  rejectionReviewer?: string | null;
  rejectionDate?: string | null;
  validationRequest?: any;
  documents?: DocumentItem[];
  owner?: {
    id: string;
    ownerType: string;
    businessName?: string | null;
    person?: {
      firstName: string;
      lastName: string;
      nin: string;
      phoneNumber: string;
      commune?: { id: string; name: string; code: string } | null;
    };
  };
  assignments?: Array<{
    id: string;
    driver?: {
      id: string;
      drivingLicenseNumber: string;
      person?: { firstName: string; lastName: string; phoneNumber: string };
    };
  }>;
}

interface RegistrationDeskProps {
  currentUser?: UserContext & { commune?: string };
  onOpenValidationQueue?: () => void;
}

const VEHICLE_TYPE_LABELS: Record<string, string> = {
  TAXI_COLLECTIF: 'Taxi Collectif',
  MAGBANA_MINIBUS: 'Minibus Magbana',
  BUS_URBAIN: 'Bus Urbain',
  MOTOTAXI: 'Moto-Taxi',
  CAMION: 'Camion / Poids Lourd',
  AUTRE: 'Autre',
};

export const RegistrationDesk: React.FC<RegistrationDeskProps> = ({
  currentUser,
  onOpenValidationQueue,
}) => {
  const rawCommuneName =
    typeof (currentUser as any)?.commune === 'string'
      ? (currentUser as any).commune
      : (currentUser as any)?.commune?.name || currentUser?.communeName;
  const isIntercommunalRole =
    currentUser?.role === 'SUPER_ADMIN' ||
    currentUser?.role === 'DIRECTOR' ||
    currentUser?.role === 'IT' ||
    currentUser?.role === 'AUTHORITY' ||
    currentUser?.role === 'CHEF_SERVICE' ||
    currentUser?.role === 'AGENT_TERRAIN';
  const assignedCommune = !isIntercommunalRole && currentUser?.communeId ? rawCommuneName || null : null;
  const isCommuneLocked = Boolean(assignedCommune);
  const lockedCommune = assignedCommune || rawCommuneName || 'Matoto';
  const canEditRecords = hasRolePermission(currentUser?.role || 'AGENT_TERRAIN', PERMISSIONS.DRIVERS_UPDATE);
  const isITRole = currentUser?.role === 'IT';
  const canArchiveRecords = hasRolePermission(currentUser?.role || 'AGENT_TERRAIN', PERMISSIONS.RECORDS_ARCHIVE);
  const canDeleteRecords = hasRolePermission(currentUser?.role || 'AGENT_TERRAIN', PERMISSIONS.RECORDS_DELETE);

  const [activeTab, setActiveTab] = useState<'drivers' | 'vehicles' | 'owners'>('drivers');
  const [drivers, setDrivers] = useState<DriverRecord[]>([]);
  const [vehicles, setVehicles] = useState<VehicleRecord[]>([]);
  const [owners, setOwners] = useState<OwnerRecord[]>([]);
  const [archiveFilter, setArchiveFilter] = useState<'ACTIVE' | 'ARCHIVED' | 'ALL'>('ACTIVE');
  const [lifecycleTarget, setLifecycleTarget] = useState<{
    entityType: LifecycleEntityType;
    entityId: string;
    entityLabel: string;
    entitySubtitle?: string;
    initialMode: LifecycleActionMode;
  } | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [communeFilter, setCommuneFilter] = useState<string>(isCommuneLocked ? lockedCommune : 'ALL');
  const [driversPage, setDriversPage] = useState<number>(1);
  const [vehiclesPage, setVehiclesPage] = useState<number>(1);
  const [driversPagination, setDriversPagination] = useState<{ page: number; limit: number; total: number; totalPages: number }>({
    page: 1,
    limit: 50,
    total: 0,
    totalPages: 1,
  });
  const [vehiclesPagination, setVehiclesPagination] = useState<{ page: number; limit: number; total: number; totalPages: number }>({
    page: 1,
    limit: 50,
    total: 0,
    totalPages: 1,
  });
  const [editModal, setEditModal] = useState<{
    type: 'driver' | 'vehicle';
    record: any;
    form: Record<string, string>;
    error: string | null;
    saving: boolean;
  } | null>(null);
  const [docStreamErrorNotice, setDocStreamErrorNotice] = useState<string | null>(null);
  const [showSuccessBanner, setShowSuccessBanner] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Offline & Synchronization State
  const activeUserId = currentUser?.id || getStoredAuthUser()?.id || 'agent-default';
  const activeUserName = currentUser?.name || getStoredAuthUser()?.name || 'Agent AOTUC';

  const [isOnline, setIsOnline] = useState<boolean>(typeof navigator !== 'undefined' ? navigator.onLine : true);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [syncProgress, setSyncProgress] = useState<SyncProgressSnapshot | null>(null);
  const [agentDrafts, setAgentDrafts] = useState<OfflineDraftRecord[]>([]);
  const [showQueueModal, setShowQueueModal] = useState<boolean>(false);

  const resetDriverFormState = () => {
    setDriverFirstName('');
    setDriverLastName('');
    setDriverNin('');
    setDriverPhone('');
    setDriverEmergencyPhone('');
    setDriverEmergencyName('');
    setDriverEmergencyRelation('Famille');
    setDriverLicense('');
    setLicenceStatus('VALIDE');
    setLicenceStatusNote('');
    setCniStatus('VALIDE');
    setCniStatusNote('');
    setDriverAddress('');
    setDriverPhotoBase64(null);
    setLicenceRectoBase64(null);
    setLicenceRectoName('permis_recto.jpg');
    setLicenceVersoBase64(null);
    setLicenceVersoName('permis_verso.jpg');
    setCniDocBase64(null);
    setCniDocName('');
    driverIdempotencyKeyRef.current = generateUuidV4();
  };

  const resetVehicleFormState = () => {
    setVehiclePlate('');
    setVehicleRegistrationCard('');
    setCarteGriseStatus('VALIDE');
    setCarteGriseStatusNote('');
    setCarteGriseVersoStatus('');
    setCarteGriseVersoStatusNote('');
    setVehicleVin('');
    setVehicleAtrNumber('');
    setVehicleMake('');
    setVehicleModel('');
    setVehicleDriverId('');
    setCarteGriseBase64(null);
    setCarteGriseVersoBase64(null);
    setPhotoVehiculeBase64(null);
    setNewOwnerFirstName('');
    setNewOwnerLastName('');
    setNewOwnerNin('');
    setNewOwnerPhone('');
    setNewOwnerBusinessName('');
    vehicleIdempotencyKeyRef.current = generateUuidV4();
    inlineOwnerIdempotencyKeyRef.current = generateUuidV4();
  };

  useEffect(() => {
    syncManager.setAgentUserId(activeUserId);
    syncManager
      .recoverStuckDrafts()
      .catch(() => {})
      .finally(() => {
        listAgentDrafts(activeUserId).then(setAgentDrafts).catch(() => {});
      });

    const unsubscribe = syncManager.subscribe((stats: SyncManagerStats) => {
      setIsOnline(stats.isOnline);
      setIsSyncing(stats.isSyncing);
      setSyncProgress(stats.progress || null);
      listAgentDrafts(activeUserId).then(setAgentDrafts).catch(() => {});
    });

    return () => {
      unsubscribe();
    };
  }, [activeUserId]);

  // Driver Details Modal state
  const [selectedDriver, setSelectedDriver] = useState<DriverRecord | null>(null);
  const [selectedDriverPhotoUrl, setSelectedDriverPhotoUrl] = useState<string | null>(null);
  const [selectedDriverLicenceRectoUrl, setSelectedDriverLicenceRectoUrl] = useState<string | null>(null);
  const [selectedDriverLicenceVersoUrl, setSelectedDriverLicenceVersoUrl] = useState<string | null>(null);
  const [selectedDriverCniUrl, setSelectedDriverCniUrl] = useState<string | null>(null);

  // Vehicle Details Modal state
  const [selectedVehicle, setSelectedVehicle] = useState<VehicleRecord | null>(null);
  const [selectedVehicleCarteGriseUrl, setSelectedVehicleCarteGriseUrl] = useState<string | null>(null);
  const [selectedVehicleCarteGriseVersoUrl, setSelectedVehicleCarteGriseVersoUrl] = useState<string | null>(null);
  const [selectedVehiclePhotoUrl, setSelectedVehiclePhotoUrl] = useState<string | null>(null);

  // Driver Form State
  const [driverFirstName, setDriverFirstName] = useState('');
  const [driverLastName, setDriverLastName] = useState('');
  const [driverNin, setDriverNin] = useState('');
  const [driverPhone, setDriverPhone] = useState('');
  const [driverEmergencyPhone, setDriverEmergencyPhone] = useState('');
  const [driverEmergencyName, setDriverEmergencyName] = useState('');
  const [driverEmergencyRelation, setDriverEmergencyRelation] = useState('Famille');
  const [driverLicense, setDriverLicense] = useState('');
  const [driverLicenseCat, setDriverLicenseCat] = useState<'A' | 'B' | 'C' | 'C1' | 'D' | 'E'>('B');
  const [driverTransportSector, setDriverTransportSector] =
    useState<TransportSectorCode>('TAXI');
  const [driverLicenseExp, setDriverLicenseExp] = useState('2029-12-31');
  const [driverAddress, setDriverAddress] = useState('');
  const [driverCommune, setDriverCommune] = useState(lockedCommune);
  const [driverUnionId, setDriverUnionId] = useState<string>('');
  const [availableUnions, setAvailableUnions] = useState<Array<{ id: string; code: string; name: string }>>([]);

  // Camera Target: 'portrait' | 'licence_recto' | 'licence_verso' | 'cni' | 'carte_grise' | 'carte_grise_verso' | 'photo_vehicule'
  type CameraTarget =
    | 'portrait'
    | 'licence_recto'
    | 'licence_verso'
    | 'cni'
    | 'carte_grise'
    | 'carte_grise_verso'
    | 'photo_vehicule';
  const [cameraTarget, setCameraTarget] = useState<CameraTarget | null>(null);

  // Driver Photograph (Portrait)
  const [driverPhotoBase64, setDriverPhotoBase64] = useState<string | null>(null);
  const [driverPhotoName, setDriverPhotoName] = useState<string>('photo_chauffeur.jpg');
  const [driverPhotoMime, setDriverPhotoMime] = useState<string>('image/jpeg');

  // Driving Licence (Permis de Conduire) Documents: Front & Back
  const [licenceRectoBase64, setLicenceRectoBase64] = useState<string | null>(null);
  const [licenceRectoName, setLicenceRectoName] = useState<string>('permis_recto.jpg');
  const [licenceRectoMime, setLicenceRectoMime] = useState<string>('image/jpeg');

  const [licenceVersoBase64, setLicenceVersoBase64] = useState<string | null>(null);
  const [licenceVersoName, setLicenceVersoName] = useState<string>('permis_verso.jpg');
  const [licenceVersoMime, setLicenceVersoMime] = useState<string>('image/jpeg');
  const [licenceStatus, setLicenceStatus] = useState<'VALIDE' | 'NON_VALIDE' | 'PAS_DISPONIBLE'>('VALIDE');
  const [licenceStatusNote, setLicenceStatusNote] = useState<string>('');

  // CNI / Identity Document
  const [cniDocBase64, setCniDocBase64] = useState<string | null>(null);
  const [cniDocName, setCniDocName] = useState<string>('');
  const [cniDocMime, setCniDocMime] = useState<string>('image/jpeg');
  const [cniStatus, setCniStatus] = useState<'VALIDE' | 'NON_VALIDE' | 'PAS_DISPONIBLE'>('VALIDE');
  const [cniStatusNote, setCniStatusNote] = useState<string>('');

  // Vehicle Documents: Carte Grise (Recto & Verso optionnel) & Photo Véhicule
  const [carteGriseBase64, setCarteGriseBase64] = useState<string | null>(null);
  const [carteGriseName, setCarteGriseName] = useState<string>('carte_grise.jpg');
  const [carteGriseMime, setCarteGriseMime] = useState<string>('image/jpeg');
  const [carteGriseStatus, setCarteGriseStatus] = useState<'VALIDE' | 'NON_VALIDE' | 'PAS_DISPONIBLE'>('VALIDE');
  const [carteGriseStatusNote, setCarteGriseStatusNote] = useState<string>('');

  const [carteGriseVersoBase64, setCarteGriseVersoBase64] = useState<string | null>(null);
  const [carteGriseVersoName, setCarteGriseVersoName] = useState<string>('carte_grise_verso.jpg');
  const [carteGriseVersoMime, setCarteGriseVersoMime] = useState<string>('image/jpeg');
  const [carteGriseVersoStatus, setCarteGriseVersoStatus] = useState<
    '' | 'VALIDE' | 'NON_VALIDE' | 'PAS_DISPONIBLE'
  >('');
  const [carteGriseVersoStatusNote, setCarteGriseVersoStatusNote] = useState<string>('');

  const [photoVehiculeBase64, setPhotoVehiculeBase64] = useState<string | null>(null);
  const [photoVehiculeName, setPhotoVehiculeName] = useState<string>('photo_vehicule.jpg');
  const [photoVehiculeMime, setPhotoVehiculeMime] = useState<string>('image/jpeg');

  const [isCameraOpen, setIsCameraOpen] = useState<boolean>(false);
  const [isVideoReady, setIsVideoReady] = useState<boolean>(false);
  const [cameraFacingMode, setCameraFacingMode] = useState<'user' | 'environment'>('user');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const mobileCameraInputRef = useRef<HTMLInputElement | null>(null);

  const licenceRectoFileInputRef = useRef<HTMLInputElement | null>(null);
  const mobileCameraLicenceRectoRef = useRef<HTMLInputElement | null>(null);

  const licenceVersoFileInputRef = useRef<HTMLInputElement | null>(null);
  const mobileCameraLicenceVersoRef = useRef<HTMLInputElement | null>(null);

  const carteGriseFileInputRef = useRef<HTMLInputElement | null>(null);
  const mobileCameraCarteGriseRef = useRef<HTMLInputElement | null>(null);

  const carteGriseVersoFileInputRef = useRef<HTMLInputElement | null>(null);
  const mobileCameraCarteGriseVersoRef = useRef<HTMLInputElement | null>(null);

  const photoVehiculeFileInputRef = useRef<HTMLInputElement | null>(null);
  const mobileCameraPhotoVehiculeRef = useRef<HTMLInputElement | null>(null);

  const cniFileInputRef = useRef<HTMLInputElement | null>(null);
  const mobileCameraCniRef = useRef<HTMLInputElement | null>(null);
  const driverIdempotencyKeyRef = useRef<string>(generateUuidV4());
  const vehicleIdempotencyKeyRef = useRef<string>(generateUuidV4());
  const inlineOwnerIdempotencyKeyRef = useRef<string>(generateUuidV4());

  // Vehicle Form State
  const [ownerMode, setOwnerMode] = useState<'existing' | 'new'>('existing');
  const [selectedOwnerId, setSelectedOwnerId] = useState<string>('');
  const [ownerSearchQuery, setOwnerSearchQuery] = useState<string>('');
  const [newOwnerFirstName, setNewOwnerFirstName] = useState('');
  const [newOwnerLastName, setNewOwnerLastName] = useState('');
  const [newOwnerNin, setNewOwnerNin] = useState('');
  const [newOwnerPhone, setNewOwnerPhone] = useState('');
  const [newOwnerType, setNewOwnerType] = useState<'INDIVIDU' | 'ENTREPRISE'>('INDIVIDU');
  const [newOwnerBusinessName, setNewOwnerBusinessName] = useState('');
  const [newOwnerUnionId, setNewOwnerUnionId] = useState<string>('');

  const [vehiclePlate, setVehiclePlate] = useState('');
  const [vehicleRegistrationCard, setVehicleRegistrationCard] = useState('');
  const [vehicleVin, setVehicleVin] = useState('');
  const [vehicleAtrNumber, setVehicleAtrNumber] = useState('');
  const [vehicleMake, setVehicleMake] = useState('');
  const [vehicleModel, setVehicleModel] = useState('');
  const [vehicleYear, setVehicleYear] = useState<string>('2022');
  const [vehicleCapacity, setVehicleCapacity] = useState<string>('18');
  const [vehicleType, setVehicleType] = useState<
    'TAXI_COLLECTIF' | 'MAGBANA_MINIBUS' | 'BUS_URBAIN' | 'MOTOTAXI' | 'CAMION' | 'AUTRE'
  >('MAGBANA_MINIBUS');
  const [vehicleDriverId, setVehicleDriverId] = useState<string>('');
  const [vehicleCommune, setVehicleCommune] = useState(lockedCommune);

  const stopCameraStream = useCallback(() => {
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((track) => track.stop());
      mediaStreamRef.current = null;
    }
    setIsVideoReady(false);
    setIsCameraOpen(false);
    setCameraTarget(null);
  }, []);

  useEffect(() => {
    if (isCameraOpen && videoRef.current && mediaStreamRef.current) {
      videoRef.current.srcObject = mediaStreamRef.current;
      videoRef.current.play().catch(() => {});
    }
  }, [isCameraOpen, cameraFacingMode]);

  useEffect(() => {
    return () => {
      stopCameraStream();
    };
  }, [stopCameraStream]);

  // Debounce server search query
  useEffect(() => {
    const timer = setTimeout(() => {
      setDriversPage(1);
      setVehiclesPage(1);
      setAppliedSearch(searchQuery.trim());
    }, 250);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const fetchAllRegistrationData = useCallback(async () => {
    setIsLoading(true);
    const token = getStoredAuthToken();
    if (!token) {
      setIsLoading(false);
      return;
    }

    try {
      const headers = {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      };

      const driverParams = new URLSearchParams({
        page: String(driversPage),
        limit: '50',
      });
      const vehicleParams = new URLSearchParams({
        page: String(vehiclesPage),
        limit: '50',
      });
      const ownerParams = new URLSearchParams({
        limit: '200',
      });
      if (appliedSearch) {
        driverParams.append('search', appliedSearch);
        vehicleParams.append('search', appliedSearch);
        ownerParams.append('search', appliedSearch);
      }
      if (statusFilter !== 'ALL') {
        driverParams.append('status', statusFilter);
        vehicleParams.append('status', statusFilter);
      }
      if (!isCommuneLocked && communeFilter !== 'ALL') {
        driverParams.append('communeId', communeFilter);
        vehicleParams.append('communeId', communeFilter);
        ownerParams.append('communeId', communeFilter);
      }
      if (isITRole) {
        if (archiveFilter === 'ARCHIVED') {
          driverParams.append('archivedOnly', 'true');
          vehicleParams.append('archivedOnly', 'true');
          ownerParams.append('archivedOnly', 'true');
        } else if (archiveFilter === 'ALL') {
          driverParams.append('includeArchived', 'true');
          vehicleParams.append('includeArchived', 'true');
          ownerParams.append('includeArchived', 'true');
        }
      }

      const [driversRes, vehiclesRes, ownersRes, unionsRes] = await Promise.all([
        fetch(buildApiUrl(`/api/v1/registration/drivers?${driverParams.toString()}`), { headers }),
        fetch(buildApiUrl(`/api/v1/registration/vehicles?${vehicleParams.toString()}`), { headers }),
        fetch(buildApiUrl(`/api/v1/registration/owners?${ownerParams.toString()}`), { headers }),
        fetch(buildApiUrl('/api/v1/unions?limit=100'), { headers }),
      ]);

      const [driversBody, vehiclesBody, ownersBody, unionsBody] = await Promise.all([
        parseApiResponse<any>(driversRes),
        parseApiResponse<any>(vehiclesRes),
        parseApiResponse<any>(ownersRes),
        parseApiResponse<any>(unionsRes),
      ]);

      if (unionsRes.ok && unionsBody?.data?.items) {
        setAvailableUnions(unionsBody.data.items);
        cacheReferenceData('unions', unionsBody.data.items).catch(() => {});
      } else if (unionsRes.ok && unionsBody?.items) {
        setAvailableUnions(unionsBody.items);
        cacheReferenceData('unions', unionsBody.items).catch(() => {});
      }

      if (driversRes.ok && driversBody?.data?.items) {
        setDrivers(driversBody.data.items);
        if (driversBody.data.pagination) {
          setDriversPagination(driversBody.data.pagination);
        }
        cacheReferenceData('drivers', driversBody.data.items).catch(() => {});
      }
      if (vehiclesRes.ok && vehiclesBody?.data?.items) {
        setVehicles(vehiclesBody.data.items);
        if (vehiclesBody.data.pagination) {
          setVehiclesPagination(vehiclesBody.data.pagination);
        }
        cacheReferenceData('vehicles', vehiclesBody.data.items).catch(() => {});
      }
      if (ownersRes.ok && ownersBody?.data?.items) {
        const loadedOwners: OwnerRecord[] = ownersBody.data.items;
        setOwners(loadedOwners);
        cacheReferenceData('owners', loadedOwners).catch(() => {});
        if (loadedOwners.length > 0) {
          setSelectedOwnerId((prev) => prev || loadedOwners[0].id);
          setOwnerMode('existing');
        } else {
          setOwnerMode('new');
        }
      }
    } catch (err: any) {
      // Offline fallback: load cached reference data from IndexedDB
      try {
        const [cachedUnions, cachedDrivers, cachedVehicles, cachedOwners] = await Promise.all([
          getCachedReferenceData<any[]>('unions'),
          getCachedReferenceData<any[]>('drivers'),
          getCachedReferenceData<any[]>('vehicles'),
          getCachedReferenceData<any[]>('owners'),
        ]);

        if (cachedUnions && cachedUnions.length > 0) setAvailableUnions(cachedUnions);
        if (cachedDrivers && cachedDrivers.length > 0) setDrivers(cachedDrivers);
        if (cachedVehicles && cachedVehicles.length > 0) setVehicles(cachedVehicles);
        if (cachedOwners && cachedOwners.length > 0) {
          setOwners(cachedOwners);
          setSelectedOwnerId((prev) => prev || cachedOwners[0].id);
          setOwnerMode('existing');
        }

        const isNetworkFailure =
          err?.name === 'TypeError' ||
          err?.message?.includes('Failed to fetch') ||
          err?.message?.includes('NetworkError');

        if (!isNetworkFailure) {
          setErrorMessage(
            err?.message || 'Impossible de charger les dossiers depuis le serveur PostgreSQL.'
          );
        }
      } catch (_) {
        setErrorMessage(
          err?.message || 'Impossible de charger les dossiers depuis le serveur PostgreSQL.'
        );
      }
    } finally {
      setIsLoading(false);
    }
  }, [driversPage, vehiclesPage, appliedSearch, statusFilter, communeFilter, isCommuneLocked, isITRole, archiveFilter]);

  useEffect(() => {
    fetchAllRegistrationData();
  }, [fetchAllRegistrationData]);

  const handleOpenEditDriverModal = (driver: DriverRecord) => {
    setEditModal({
      type: 'driver',
      record: driver,
      error: null,
      saving: false,
      form: {
        firstName: driver.person?.firstName || '',
        lastName: driver.person?.lastName || '',
        phoneNumber: driver.person?.phoneNumber || '',
        commune: driver.person?.commune?.name || 'Matoto',
        drivingLicenseNumber: driver.drivingLicenseNumber || '',
        licenseCategory: driver.licenseCategory || 'B',
        transportSector: (driver as any).transportSector || '',
        licenseExpirationDate: driver.licenseExpirationDate ? String(driver.licenseExpirationDate).slice(0, 10) : '',
        unionId: driver.unionId || '',
        emergencyContactName: driver.emergencyContactName || '',
        emergencyContactPhone: driver.emergencyContactPhone || '',
        emergencyContactRelation: driver.emergencyContactRelation || '',
        address: driver.person?.address || '',
        correctionReason: '',
      },
    });
  };

  const handleOpenEditVehicleModal = (vehicle: VehicleRecord) => {
    setEditModal({
      type: 'vehicle',
      record: vehicle,
      error: null,
      saving: false,
      form: {
        plateNumber: vehicle.plateNumber || '',
        registrationCardNumber: vehicle.registrationCardNumber || '',
        chassisVin: vehicle.chassisVin || '',
        atrNumber: vehicle.atrNumber || '',
        vehicleType: vehicle.vehicleType || 'TAXI_COLLECTIF',
        make: vehicle.make || '',
        model: vehicle.model || '',
        year: vehicle.year ? String(vehicle.year) : '',
        seatingCapacity: vehicle.seatingCapacity ? String(vehicle.seatingCapacity) : '',
        commune: vehicle.owner?.person?.commune?.name || 'Matoto',
        correctionReason: '',
      },
    });
  };

  const handleSaveEditModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editModal) return;

    setEditModal((prev) => (prev ? { ...prev, saving: true, error: null } : null));
    try {
      const token = getStoredAuthToken();
      if (!token) throw new Error('Authentification requise.');

      const isDriver = editModal.type === 'driver';
      const endpoint = isDriver
        ? `/api/v1/registration/drivers/${editModal.record.id}`
        : `/api/v1/registration/vehicles/${editModal.record.id}`;

      const payload: Record<string, any> = isDriver
        ? {
            firstName: editModal.form.firstName.trim(),
            lastName: editModal.form.lastName.trim(),
            phoneNumber: editModal.form.phoneNumber.trim(),
            drivingLicenseNumber: editModal.form.drivingLicenseNumber?.trim() || null,
            licenseCategory: editModal.form.licenseCategory,
            transportSector: editModal.form.transportSector || null,
            licenseExpirationDate: editModal.form.licenseExpirationDate || null,
            unionId: editModal.form.unionId || null,
            emergencyContactName: editModal.form.emergencyContactName.trim() || null,
            emergencyContactPhone: editModal.form.emergencyContactPhone.trim() || null,
            emergencyContactRelation: editModal.form.emergencyContactRelation.trim() || null,
            address: editModal.form.address.trim() || null,
            correctionReason: editModal.form.correctionReason.trim() || null,
          }
        : {
            plateNumber: editModal.form.plateNumber.trim(),
            registrationCardNumber: editModal.form.registrationCardNumber?.trim() || null,
            atrNumber: editModal.form.atrNumber?.trim() || null,
            vehicleType: editModal.form.vehicleType,
            make: editModal.form.make.trim(),
            model: editModal.form.model.trim(),
            year: editModal.form.year ? Number(editModal.form.year) : null,
            seatingCapacity: editModal.form.seatingCapacity ? Number(editModal.form.seatingCapacity) : null,
            correctionReason: editModal.form.correctionReason.trim() || null,
          };

      if (
        !isDriver &&
        editModal.form.chassisVin &&
        editModal.form.chassisVin.trim() !== (editModal.record.chassisVin || '').trim()
      ) {
        payload.chassisVin = editModal.form.chassisVin.trim().toUpperCase();
      }
      if (!isCommuneLocked && editModal.form.commune) {
        payload.commune = editModal.form.commune;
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
        throw new Error(body?.message || 'Erreur lors de la sauvegarde des corrections.');
      }

      setEditModal(null);
      setShowSuccessBanner(
        isDriver
          ? `✓ Dossier conducteur corrigé et journalisé dans PostgreSQL.`
          : `✓ Dossier véhicule corrigé et journalisé dans PostgreSQL.`
      );
      if (selectedDriver && isDriver && selectedDriver.id === editModal.record.id) {
        setSelectedDriver(body.data);
      }
      if (selectedVehicle && !isDriver && selectedVehicle.id === editModal.record.id) {
        setSelectedVehicle(body.data);
      }
      window.dispatchEvent(new CustomEvent('aotuc:validation-updated'));
      fetchAllRegistrationData();
    } catch (err: any) {
      setEditModal((prev) =>
        prev
          ? {
              ...prev,
              saving: false,
              error: err?.message || 'Impossible d enregistrer les modifications.',
            }
          : null
      );
    }
  };

  // Start device camera via WebRTC getUserMedia with fallback for desktop/mobile webcams
  const handleStartCamera = async (
    target: CameraTarget = 'portrait',
    preferredFacing?: 'user' | 'environment'
  ) => {
    setCameraError(null);
    setCameraTarget(target);
    const targetFacing = preferredFacing || (target === 'portrait' ? 'user' : 'environment');

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      if (target === 'portrait' && mobileCameraInputRef.current) {
        mobileCameraInputRef.current.click();
        return;
      }
      if (target === 'licence_recto' && mobileCameraLicenceRectoRef.current) {
        mobileCameraLicenceRectoRef.current.click();
        return;
      }
      if (target === 'licence_verso' && mobileCameraLicenceVersoRef.current) {
        mobileCameraLicenceVersoRef.current.click();
        return;
      }
      if (target === 'cni' && mobileCameraCniRef.current) {
        mobileCameraCniRef.current.click();
        return;
      }
      if (target === 'carte_grise' && mobileCameraCarteGriseRef.current) {
        mobileCameraCarteGriseRef.current.click();
        return;
      }
      if (target === 'carte_grise_verso' && mobileCameraCarteGriseVersoRef.current) {
        mobileCameraCarteGriseVersoRef.current.click();
        return;
      }
      if (target === 'photo_vehicule' && mobileCameraPhotoVehiculeRef.current) {
        mobileCameraPhotoVehiculeRef.current.click();
        return;
      }
      setCameraError(
        "La capture caméra directe n'est pas disponible sur ce navigateur. Veuillez sélectionner une photo."
      );
      return;
    }

    try {
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach((track) => track.stop());
        mediaStreamRef.current = null;
      }
      setIsVideoReady(false);

      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: targetFacing, width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        });
      } catch (_) {
        stream = await navigator.mediaDevices.getUserMedia({
          video: true,
          audio: false,
        });
      }

      mediaStreamRef.current = stream;
      setCameraFacingMode(targetFacing);
      setIsCameraOpen(true);
    } catch (err: any) {
      if (err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError') {
        setCameraError(
          "Accès à la caméra refusé. Veuillez autoriser l'accès à la caméra dans la barre d'adresse du navigateur ou choisir une image."
        );
      } else {
        setCameraError(
          "Caméra WebRTC indisponible ou occupée. Utilisez le bouton « Choisir une Image » ou l'appareil photo natif."
        );
      }
    }
  };

  const handleToggleCameraFacing = () => {
    const nextFacing = cameraFacingMode === 'user' ? 'environment' : 'user';
    handleStartCamera(cameraTarget || 'portrait', nextFacing);
  };

  const assignDocumentPayload = (
    target: CameraTarget,
    payload: { dataUrl: string; originalName: string; mimeType: string }
  ) => {
    if (target === 'portrait') {
      setDriverPhotoBase64(payload.dataUrl);
      setDriverPhotoName(payload.originalName);
      setDriverPhotoMime(payload.mimeType);
    } else if (target === 'licence_recto') {
      setLicenceRectoBase64(payload.dataUrl);
      setLicenceRectoName(payload.originalName);
      setLicenceRectoMime(payload.mimeType);
    } else if (target === 'licence_verso') {
      setLicenceVersoBase64(payload.dataUrl);
      setLicenceVersoName(payload.originalName);
      setLicenceVersoMime(payload.mimeType);
    } else if (target === 'cni') {
      setCniDocBase64(payload.dataUrl);
      setCniDocName(payload.originalName);
      setCniDocMime(payload.mimeType);
    } else if (target === 'carte_grise') {
      setCarteGriseBase64(payload.dataUrl);
      setCarteGriseName(payload.originalName);
      setCarteGriseMime(payload.mimeType);
    } else if (target === 'carte_grise_verso') {
      setCarteGriseVersoBase64(payload.dataUrl);
      setCarteGriseVersoName(payload.originalName);
      setCarteGriseVersoMime(payload.mimeType);
      setCarteGriseVersoStatus((prev) => prev || 'VALIDE');
    } else if (target === 'photo_vehicule') {
      setPhotoVehiculeBase64(payload.dataUrl);
      setPhotoVehiculeName(payload.originalName);
      setPhotoVehiculeMime(payload.mimeType);
    }
  };

  const handleCapturePhotoFromCamera = () => {
    if (!videoRef.current) return;
    const video = videoRef.current;
    const rawW = video.videoWidth || 640;
    const rawH = video.videoHeight || 480;
    const scale = Math.min(1, 1400 / Math.max(rawW, rawH));
    const width = Math.max(1, Math.round(rawW * scale));
    const height = Math.max(1, Math.round(rawH * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
    const activeTarget: CameraTarget = cameraTarget || 'portrait';
    assignDocumentPayload(activeTarget, {
      dataUrl,
      originalName: `${activeTarget}_${Date.now()}.jpg`,
      mimeType: 'image/jpeg',
    });

    stopCameraStream();
  };

  const handleDocumentFileSelection = async (
    target: CameraTarget,
    allowPdf: boolean,
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    setCameraError(null);
    setErrorMessage(null);
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    try {
      const prepared = await prepareUploadDocumentFile(file, { allowPdf });
      assignDocumentPayload(target, prepared);
    } catch (err: any) {
      setCameraError(
        err?.message || 'Impossible de traiter le fichier sélectionné. Veuillez choisir une image JPEG/PNG valide.'
      );
    }
  };

  const handlePhotoFileChange = (e: React.ChangeEvent<HTMLInputElement>) =>
    handleDocumentFileSelection('portrait', false, e);

  const handleLicenceRectoFileChange = (e: React.ChangeEvent<HTMLInputElement>) =>
    handleDocumentFileSelection('licence_recto', true, e);

  const handleLicenceVersoFileChange = (e: React.ChangeEvent<HTMLInputElement>) =>
    handleDocumentFileSelection('licence_verso', true, e);

  const handleCniFileChange = (e: React.ChangeEvent<HTMLInputElement>) =>
    handleDocumentFileSelection('cni', true, e);

  const handleCarteGriseFileChange = (e: React.ChangeEvent<HTMLInputElement>) =>
    handleDocumentFileSelection('carte_grise', true, e);

  const handleCarteGriseVersoFileChange = (e: React.ChangeEvent<HTMLInputElement>) =>
    handleDocumentFileSelection('carte_grise_verso', true, e);

  const handlePhotoVehiculeFileChange = (e: React.ChangeEvent<HTMLInputElement>) =>
    handleDocumentFileSelection('photo_vehicule', false, e);

  const handleOpenVehicleDetails = async (vehicle: VehicleRecord) => {
    setSelectedVehicle(vehicle);
    setSelectedVehicleCarteGriseUrl(null);
    setSelectedVehicleCarteGriseVersoUrl(null);
    setSelectedVehiclePhotoUrl(null);
    setDocStreamErrorNotice(null);

    const allDocs = vehicle.documents || [];
    const token = getStoredAuthToken();
    if (!token || allDocs.length === 0) return;

    const fetchDocBlobUrl = async (docId: string) => {
      try {
        const res = await fetch(buildApiUrl(`/api/v1/documents/${docId}/stream`), {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.ok) {
          const blob = await res.blob();
          return { url: URL.createObjectURL(blob), mimeType: blob.type || '' };
        }
        if (res.status === 404) {
          setDocStreamErrorNotice('Certaines pièces anciennes ne sont plus disponibles sur le serveur de stockage.');
        }
      } catch (_) {}
      return null;
    };

    const cgDoc = allDocs.find((d) => d.category === 'CARTE_GRISE');
    if (cgDoc && (cgDoc.hasPhoto !== false && cgDoc.fileSizeBytes !== 0)) {
      fetchDocBlobUrl(cgDoc.id).then((res) => {
        if (res?.url) setSelectedVehicleCarteGriseUrl(res.url);
      });
    }

    const cgVersoDoc = allDocs.find((d) => d.category === 'CARTE_GRISE_VERSO');
    if (cgVersoDoc && (cgVersoDoc.hasPhoto !== false && cgVersoDoc.fileSizeBytes !== 0)) {
      fetchDocBlobUrl(cgVersoDoc.id).then((res) => {
        if (res?.url) setSelectedVehicleCarteGriseVersoUrl(res.url);
      });
    }

    const photoDoc = allDocs.find((d) => d.category === 'PHOTO_VEHICULE_AVANT' || d.category === 'AUTRE');
    if (photoDoc && (photoDoc.hasPhoto !== false && photoDoc.fileSizeBytes !== 0)) {
      fetchDocBlobUrl(photoDoc.id).then((res) => {
        if (res?.url && !res.mimeType.includes('pdf')) setSelectedVehiclePhotoUrl(res.url);
      });
    }
  };

  const handleCloseVehicleDetails = () => {
    if (selectedVehicleCarteGriseUrl) URL.revokeObjectURL(selectedVehicleCarteGriseUrl);
    if (selectedVehicleCarteGriseVersoUrl) URL.revokeObjectURL(selectedVehicleCarteGriseVersoUrl);
    if (selectedVehiclePhotoUrl) URL.revokeObjectURL(selectedVehiclePhotoUrl);

    setSelectedVehicle(null);
    setSelectedVehicleCarteGriseUrl(null);
    setSelectedVehicleCarteGriseVersoUrl(null);
    setSelectedVehiclePhotoUrl(null);
    setDocStreamErrorNotice(null);
  };

  const handleOpenDriverDetails = async (driver: DriverRecord) => {
    setSelectedDriver(driver);
    setSelectedDriverPhotoUrl(null);
    setSelectedDriverLicenceRectoUrl(null);
    setSelectedDriverLicenceVersoUrl(null);
    setSelectedDriverCniUrl(null);
    setDocStreamErrorNotice(null);

    const allDocs = driver.person?.documents || driver.documents || [];
    const token = getStoredAuthToken();
    if (!token || allDocs.length === 0) return;

    const fetchDocBlobUrl = async (docId: string) => {
      try {
        const res = await fetch(buildApiUrl(`/api/v1/documents/${docId}/stream`), {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.ok) {
          const blob = await res.blob();
          return URL.createObjectURL(blob);
        }
        if (res.status === 404) {
          setDocStreamErrorNotice('Certaines pièces numérisées antérieures ne sont plus disponibles sur le serveur.');
        }
      } catch (_) {}
      return null;
    };

    // 1. Portrait
    const portraitDoc = allDocs.find((d) => d.category === 'PHOTO_PORTRAIT');
    if (portraitDoc && portraitDoc.hasPhoto !== false && portraitDoc.fileSizeBytes !== 0) {
      fetchDocBlobUrl(portraitDoc.id).then((url) => {
        if (url) setSelectedDriverPhotoUrl(url);
      });
    }

    // 2. Licence Recto (or single PERMIS_CONDUIRE)
    const licenceRectoDoc = allDocs.find(
      (d) => d.category === 'PERMIS_CONDUIRE_RECTO' || d.category === 'PERMIS_CONDUIRE'
    );
    if (licenceRectoDoc && licenceRectoDoc.hasPhoto !== false && licenceRectoDoc.fileSizeBytes !== 0) {
      fetchDocBlobUrl(licenceRectoDoc.id).then((url) => {
        if (url) setSelectedDriverLicenceRectoUrl(url);
      });
    }

    // 3. Licence Verso
    const licenceVersoDoc = allDocs.find((d) => d.category === 'PERMIS_CONDUIRE_VERSO');
    if (licenceVersoDoc && licenceVersoDoc.hasPhoto !== false && licenceVersoDoc.fileSizeBytes !== 0) {
      fetchDocBlobUrl(licenceVersoDoc.id).then((url) => {
        if (url) setSelectedDriverLicenceVersoUrl(url);
      });
    }

    // 4. CNI
    const cniDoc = allDocs.find((d) => d.category === 'CNI_RECTO' || d.category === 'CNI_VERSO');
    if (cniDoc && cniDoc.hasPhoto !== false && cniDoc.fileSizeBytes !== 0) {
      fetchDocBlobUrl(cniDoc.id).then((url) => {
        if (url) setSelectedDriverCniUrl(url);
      });
    }
  };

  const handleCloseDriverDetails = () => {
    if (selectedDriverPhotoUrl) URL.revokeObjectURL(selectedDriverPhotoUrl);
    if (selectedDriverLicenceRectoUrl) URL.revokeObjectURL(selectedDriverLicenceRectoUrl);
    if (selectedDriverLicenceVersoUrl) URL.revokeObjectURL(selectedDriverLicenceVersoUrl);
    if (selectedDriverCniUrl) URL.revokeObjectURL(selectedDriverCniUrl);

    setSelectedDriver(null);
    setSelectedDriverPhotoUrl(null);
    setSelectedDriverLicenceRectoUrl(null);
    setSelectedDriverLicenceVersoUrl(null);
    setSelectedDriverCniUrl(null);
  };

  const handleRegisterDriver = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setShowSuccessBanner(null);

    const trimmedFirst = driverFirstName.trim();
    const trimmedLast = driverLastName.trim();
    const trimmedNin = driverNin.trim().toUpperCase();
    const trimmedPhone = driverPhone.trim();
    const trimmedEmergencyPhone = driverEmergencyPhone.trim();
    const trimmedLicense = driverLicense.trim().toUpperCase();

    if (!trimmedFirst || !trimmedLast || !trimmedPhone) {
      setErrorMessage(
        'Veuillez renseigner le prénom, le nom et le téléphone principal du chauffeur.'
      );
      return;
    }

    if (!trimmedEmergencyPhone) {
      setErrorMessage(
        "Veuillez renseigner un numéro de téléphone d'urgence valide pour le conducteur."
      );
      return;
    }

    if (
      trimmedEmergencyPhone.replace(/[\s\-\.\(\)]/g, '') ===
      trimmedPhone.replace(/[\s\-\.\(\)]/g, '')
    ) {
      setErrorMessage(
        "Le numéro de téléphone d'urgence doit être différent du numéro de téléphone principal du conducteur."
      );
      return;
    }

    if (!driverPhotoBase64) {
      setErrorMessage('La photographie portrait du chauffeur est obligatoire pour tout nouvel enrôlement.');
      return;
    }
    if (licenceStatus === 'VALIDE' && !licenceRectoBase64) {
      setErrorMessage('La numérisation du permis de conduire (Face Avant / Recto) est obligatoire lorsque le permis est VALIDE.');
      return;
    }
    if (licenceStatus === 'VALIDE' && !licenceVersoBase64) {
      setErrorMessage('La numérisation du permis de conduire (Face Arrière / Verso) est obligatoire lorsque le permis est VALIDE.');
      return;
    }
    if (cniStatus === 'VALIDE' && !cniDocBase64) {
      setErrorMessage(
        "La copie de la pièce d'identité nationale (CNI Recto) est obligatoire lorsque son statut est VALIDE."
      );
      return;
    }

    const token = getStoredAuthToken();
    if (!token) {
      setErrorMessage('Session expirée. Veuillez vous reconnecter.');
      return;
    }

    const inlineDocuments: Array<{
      category: string;
      status?: 'VALIDE' | 'NON_VALIDE' | 'PAS_DISPONIBLE';
      statusNote?: string | null;
      originalName?: string;
      mimeType?: string;
      base64Data?: string;
    }> = [];

    if (driverPhotoBase64) {
      inlineDocuments.push({
        category: 'PHOTO_PORTRAIT',
        status: 'VALIDE',
        originalName: driverPhotoName || 'portrait_chauffeur.jpg',
        mimeType: driverPhotoMime || 'image/jpeg',
        base64Data: driverPhotoBase64,
      });
    }

    inlineDocuments.push({
      category: 'PERMIS_CONDUIRE_RECTO',
      status: licenceStatus,
      statusNote: licenceStatusNote.trim() || null,
      ...(licenceRectoBase64
        ? {
            originalName: licenceRectoName || 'permis_conduire_recto.jpg',
            mimeType: licenceRectoMime || 'image/jpeg',
            base64Data: licenceRectoBase64,
          }
        : {}),
    });

    inlineDocuments.push({
      category: 'PERMIS_CONDUIRE_VERSO',
      status: licenceStatus,
      statusNote: licenceStatusNote.trim() || null,
      ...(licenceVersoBase64
        ? {
            originalName: licenceVersoName || 'permis_conduire_verso.jpg',
            mimeType: licenceVersoMime || 'image/jpeg',
            base64Data: licenceVersoBase64,
          }
        : {}),
    });

    inlineDocuments.push({
      category: 'CNI_RECTO',
      status: cniStatus,
      statusNote: cniStatusNote.trim() || null,
      ...(cniDocBase64
        ? {
            originalName: cniDocName || 'cni_piece_identite.jpg',
            mimeType: cniDocMime || 'image/jpeg',
            base64Data: cniDocBase64,
          }
        : {}),
    });

    const driverPayload = {
      firstName: trimmedFirst,
      lastName: trimmedLast,
      nin: trimmedNin || null,
      phoneNumber: trimmedPhone,
      emergencyContactPhone: trimmedEmergencyPhone,
      emergencyContactName: driverEmergencyName.trim() || null,
      emergencyContactRelation: driverEmergencyRelation || null,
      drivingLicenseNumber: trimmedLicense || null,
      licenseCategory: driverLicenseCat,
      transportSector: driverTransportSector,
      licenseExpirationDate: driverLicenseExp || null,
      address: driverAddress.trim() || null,
      commune: isCommuneLocked ? lockedCommune : driverCommune,
      unionId: driverUnionId || null,
    };

    // If browser is offline, store draft locally in IndexedDB with AES-GCM encryption
    if (!navigator.onLine) {
      try {
        const draft = await saveOfflineDraft({
          agentUserId: activeUserId,
          agentName: activeUserName,
          entityType: 'DRIVER',
          payload: driverPayload,
          documents: inlineDocuments,
          summary: {
            title: `Chauffeur : ${trimmedFirst} ${trimmedLast}`,
            subtitle: `NIM: ${trimmedNin || 'Non renseigné'} • Permis: ${trimmedLicense || 'Non renseigné'}`,
            commune: isCommuneLocked ? lockedCommune : driverCommune,
            referenceCode: trimmedLicense || trimmedPhone,
          },
        });

        resetDriverFormState();
        setShowSuccessBanner(
          `✓ Mode Hors-Ligne : Dossier du conducteur "${trimmedFirst} ${trimmedLast}" sauvegardé localement sur cet appareil (ID: ${draft.clientGeneratedId.slice(0, 8).toUpperCase()}). Il sera synchronisé dès le retour d'Internet.`
        );
        const updated = await listAgentDrafts(activeUserId);
        setAgentDrafts(updated);
      } catch (saveErr: any) {
        setErrorMessage(
          saveErr?.message || "Échec de l'enregistrement hors-ligne dans le stockage local."
        );
      } finally {
        setIsSubmitting(false);
      }
      return;
    }

    setIsSubmitting(true);
    try {
      const response = await fetch(buildApiUrl('/api/v1/registration/drivers'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'Idempotency-Key': driverIdempotencyKeyRef.current,
        },
        body: JSON.stringify({
          ...driverPayload,
          clientGeneratedId: driverIdempotencyKeyRef.current,
          documents: inlineDocuments,
        }),
      });

      const body = await parseApiResponse<any>(response);

      if (!response.ok || !body?.success || !body?.data?.id) {
        const validationDetails = Array.isArray(body?.errors)
          ? body.errors.map((errItem: any) => errItem.message).join(' | ')
          : null;
        throw new Error(
          validationDetails ||
            body?.message ||
            `Échec de l'enregistrement du conducteur (HTTP ${response.status}).`
        );
      }

      const persistedDriver: DriverRecord = body.data;
      resetDriverFormState();

      setShowSuccessBanner(
        `✓ Conducteur "${persistedDriver.person?.firstName || trimmedFirst} ${persistedDriver.person?.lastName || trimmedLast}" enregistré dans PostgreSQL (ID : ${persistedDriver.id.slice(0, 8).toUpperCase()})`
      );
      window.dispatchEvent(new CustomEvent('aotuc:validation-updated'));

      // Refresh live list from PostgreSQL
      await fetchAllRegistrationData();
    } catch (err: any) {
      const isNetworkFailure =
        err?.name === 'TypeError' ||
        err?.message?.includes('Failed to fetch') ||
        err?.message?.includes('NetworkError');

      if (isNetworkFailure) {
        // Network connection dropped during submission -> securely persist to IndexedDB
        try {
          const draft = await saveOfflineDraft({
            agentUserId: activeUserId,
            agentName: activeUserName,
            entityType: 'DRIVER',
            payload: driverPayload,
            documents: inlineDocuments,
            summary: {
              title: `Chauffeur : ${trimmedFirst} ${trimmedLast}`,
              subtitle: `NIM: ${trimmedNin || 'Non renseigné'} • Permis: ${trimmedLicense || 'Non renseigné'}`,
              commune: isCommuneLocked ? lockedCommune : driverCommune,
              referenceCode: trimmedLicense || trimmedPhone,
            },
          });

          resetDriverFormState();
          setShowSuccessBanner(
            `✓ Mode Hors-Ligne : La connexion a été interrompue. Le dossier du conducteur "${trimmedFirst} ${trimmedLast}" a été sécurisé localement (ID: ${draft.clientGeneratedId.slice(0, 8).toUpperCase()}) pour synchronisation ultérieure.`
          );
          const updated = await listAgentDrafts(activeUserId);
          setAgentDrafts(updated);
          return;
        } catch (saveErr: any) {
          setErrorMessage(saveErr?.message || "Échec de l'enregistrement hors-ligne.");
          return;
        }
      }

      setErrorMessage(
        err?.message || "Erreur lors de l'enregistrement du conducteur dans la base de données."
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRegisterVehicle = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setShowSuccessBanner(null);

    const cleanedPlate = vehiclePlate.trim().toUpperCase();
    const cleanedCard = vehicleRegistrationCard.trim().toUpperCase();
    const cleanedVin = vehicleVin.replace(/\s+/g, '').trim().toUpperCase();
    const cleanedAtr = vehicleAtrNumber.trim().toUpperCase();
    const cleanedMake = vehicleMake.trim();
    const cleanedModel = vehicleModel.trim();

    if (
      !cleanedPlate ||
      !cleanedVin ||
      !cleanedMake ||
      !cleanedModel
    ) {
      setErrorMessage(
        "Veuillez renseigner la plaque d'immatriculation, le châssis (VIN), la marque et le modèle."
      );
      return;
    }

    if (/[IOQ]/.test(cleanedVin)) {
      setErrorMessage(
        'Le numéro de châssis (VIN) est invalide : les lettres I, O et Q ne sont pas autorisées.'
      );
      return;
    }

    if (!VIN_REGEX.test(cleanedVin)) {
      setErrorMessage(
        `Le numéro de châssis (VIN) doit contenir exactement 17 caractères alphanumériques majuscules sans espaces (${cleanedVin.length}/17 saisis).`
      );
      return;
    }

    if (cleanedAtr && cleanedAtr.length < 3) {
      setErrorMessage('Le numéro ATR doit contenir au moins 3 caractères lorsqu il est saisi.');
      return;
    }

    if (carteGriseStatus === 'VALIDE' && !carteGriseBase64) {
      setErrorMessage('La numérisation de la Carte Grise (Recto) du véhicule est obligatoire lorsque son statut est VALIDE.');
      return;
    }

    if (carteGriseVersoStatus === 'VALIDE' && !carteGriseVersoBase64) {
      setErrorMessage('La numérisation du verso de la Carte Grise est obligatoire lorsque vous sélectionnez le statut VALIDE.');
      return;
    }

    if (!photoVehiculeBase64) {
      setErrorMessage('La photographie avant du véhicule est obligatoire.');
      return;
    }

    const token = getStoredAuthToken();
    if (!token) {
      setErrorMessage('Session expirée. Veuillez vous reconnecter.');
      return;
    }

    const vehicleDocs: Array<{
      category: string;
      status?: 'VALIDE' | 'NON_VALIDE' | 'PAS_DISPONIBLE';
      statusNote?: string | null;
      originalName?: string;
      mimeType?: string;
      base64Data?: string;
    }> = [];

    vehicleDocs.push({
      category: 'CARTE_GRISE',
      status: carteGriseStatus,
      statusNote: carteGriseStatusNote.trim() || null,
      ...(carteGriseBase64
        ? {
            originalName: carteGriseName || 'carte_grise.jpg',
            mimeType: carteGriseMime || 'image/jpeg',
            base64Data: carteGriseBase64,
          }
        : {}),
    });

    if (carteGriseVersoBase64 || carteGriseVersoStatus) {
      vehicleDocs.push({
        category: 'CARTE_GRISE_VERSO',
        status: (carteGriseVersoStatus || 'VALIDE') as 'VALIDE' | 'NON_VALIDE' | 'PAS_DISPONIBLE',
        statusNote: carteGriseVersoStatusNote.trim() || null,
        ...(carteGriseVersoBase64
          ? {
              originalName: carteGriseVersoName || 'carte_grise_verso.jpg',
              mimeType: carteGriseVersoMime || 'image/jpeg',
              base64Data: carteGriseVersoBase64,
            }
          : {}),
      });
    }

    if (photoVehiculeBase64) {
      vehicleDocs.push({
        category: 'PHOTO_VEHICULE_AVANT',
        status: 'VALIDE',
        originalName: photoVehiculeName || 'photo_vehicule.jpg',
        mimeType: photoVehiculeMime || 'image/jpeg',
        base64Data: photoVehiculeBase64,
      });
    }

    const saveVehicleOffline = async () => {
      let offlineOwnerId = selectedOwnerId;
      let newOwnerClientId: string | null = null;

      if (ownerMode === 'new') {
        if (
          !newOwnerFirstName.trim() ||
          !newOwnerLastName.trim() ||
          !newOwnerPhone.trim()
        ) {
          throw new Error(
            'Veuillez renseigner le prénom, le nom et le téléphone du nouveau propriétaire.'
          );
        }

        newOwnerClientId = generateUuidV4();
        await saveOfflineDraft({
          clientGeneratedId: newOwnerClientId,
          agentUserId: activeUserId,
          agentName: activeUserName,
          entityType: 'OWNER',
          payload: {
            firstName: newOwnerFirstName.trim(),
            lastName: newOwnerLastName.trim(),
            nin: newOwnerNin.trim() ? newOwnerNin.trim().toUpperCase() : null,
            phoneNumber: newOwnerPhone.trim(),
            ownerType: newOwnerType,
            businessName: newOwnerBusinessName.trim() || null,
            unionId: newOwnerUnionId || null,
            commune: isCommuneLocked ? lockedCommune : vehicleCommune,
          },
          summary: {
            title: `Propriétaire : ${newOwnerFirstName.trim()} ${newOwnerLastName.trim()}`,
            subtitle: `NIM: ${newOwnerNin.trim() ? newOwnerNin.trim().toUpperCase() : 'Non renseigné'} • Tél: ${newOwnerPhone.trim()}`,
            commune: isCommuneLocked ? lockedCommune : vehicleCommune,
          },
        });
      }

      const vehicleDraft = await saveOfflineDraft({
        agentUserId: activeUserId,
        agentName: activeUserName,
        entityType: 'VEHICLE',
        parentClientMutationId: ownerMode === 'new' ? newOwnerClientId : null,
        payload: {
          ownerId: ownerMode === 'existing' ? offlineOwnerId : null,
          ownerClientGeneratedId: ownerMode === 'new' ? newOwnerClientId : null,
          driverId: vehicleDriverId || null,
          plateNumber: cleanedPlate,
          registrationCardNumber: cleanedCard || null,
          chassisVin: cleanedVin,
          atrNumber: cleanedAtr || null,
          aotucLicenseNumber: null,
          vehicleType,
          make: cleanedMake,
          model: cleanedModel,
          year: vehicleYear ? Number(vehicleYear) : null,
          seatingCapacity: vehicleCapacity ? Number(vehicleCapacity) : null,
          commune: isCommuneLocked ? lockedCommune : vehicleCommune,
        },
        documents: vehicleDocs,
        summary: {
          title: `Véhicule : ${cleanedPlate}`,
          subtitle: `${cleanedMake} ${cleanedModel} • Châssis: ${cleanedVin}`,
          commune: isCommuneLocked ? lockedCommune : vehicleCommune,
          referenceCode: cleanedPlate,
        },
      });

      resetVehicleFormState();
      setShowSuccessBanner(
        `✓ Mode Hors-Ligne : Dossier du véhicule "${cleanedPlate}" sauvegardé localement sur cet appareil (ID: ${vehicleDraft.clientGeneratedId.slice(0, 8).toUpperCase()}). Il sera synchronisé dès le retour d'Internet.`
      );
      const updated = await listAgentDrafts(activeUserId);
      setAgentDrafts(updated);
    };

    if (!navigator.onLine) {
      try {
        await saveVehicleOffline();
      } catch (saveErr: any) {
        setErrorMessage(saveErr?.message || "Échec de l'enregistrement hors-ligne du véhicule.");
      } finally {
        setIsSubmitting(false);
      }
      return;
    }

    setIsSubmitting(true);
    try {
      let targetOwnerId = selectedOwnerId;

      // If creating a new owner inline, persist the Owner in PostgreSQL first
      if (ownerMode === 'new') {
        if (
          !newOwnerFirstName.trim() ||
          !newOwnerLastName.trim() ||
          !newOwnerPhone.trim()
        ) {
          throw new Error(
            'Veuillez renseigner le prénom, le nom et le téléphone du nouveau propriétaire.'
          );
        }

        const ownerRes = await fetch(buildApiUrl('/api/v1/registration/owners'), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
            'Idempotency-Key': inlineOwnerIdempotencyKeyRef.current,
          },
          body: JSON.stringify({
            clientGeneratedId: inlineOwnerIdempotencyKeyRef.current,
            firstName: newOwnerFirstName.trim(),
            lastName: newOwnerLastName.trim(),
            nin: newOwnerNin.trim() ? newOwnerNin.trim().toUpperCase() : null,
            phoneNumber: newOwnerPhone.trim(),
            ownerType: newOwnerType,
            businessName: newOwnerBusinessName.trim() || null,
            unionId: newOwnerUnionId || null,
            commune: isCommuneLocked ? lockedCommune : vehicleCommune,
          }),
        });

        const ownerBody = await parseApiResponse<any>(ownerRes);
        if (!ownerRes.ok || !ownerBody?.success || !ownerBody?.data?.id) {
          // If the owner already exists in DB, automatically bind that existing owner so the agent isn't blocked!
          if (ownerRes.status === 409 && ownerBody?.details?.existingOwner?.id) {
            const foundExisting = ownerBody.details.existingOwner;
            const reusedOwnerRecord: OwnerRecord = {
              id: foundExisting.id,
              personId: foundExisting.personId,
              ownerType: 'INDIVIDU',
              businessName: foundExisting.businessName || null,
              person: {
                id: foundExisting.personId,
                firstName: foundExisting.firstName || newOwnerFirstName.trim(),
                lastName: foundExisting.lastName || newOwnerLastName.trim(),
                nin: foundExisting.nin || '',
                phoneNumber: foundExisting.phoneNumber || newOwnerPhone.trim(),
              },
            };
            setOwners((prev) =>
              prev.some((o) => o.id === reusedOwnerRecord.id)
                ? prev
                : [reusedOwnerRecord, ...prev]
            );
            setSelectedOwnerId(reusedOwnerRecord.id);
            setOwnerMode('existing');
            throw new Error(
              `Propriétaire déjà enregistré (${reusedOwnerRecord.person.firstName} ${reusedOwnerRecord.person.lastName}). Il vient d'être sélectionné dans la liste : vérifiez puis cliquez à nouveau sur « Enregistrer le Véhicule » pour lui rattacher ce véhicule.`
            );
          }

          const ownerValidation = Array.isArray(ownerBody?.errors)
            ? ownerBody.errors.map((errItem: any) => errItem.message).join(' | ')
            : null;
          throw new Error(
            ownerValidation ||
              ownerBody?.message ||
              `Échec de la création du propriétaire (HTTP ${ownerRes.status}).`
          );
        }

        const createdOwner: OwnerRecord = ownerBody.data;
        targetOwnerId = createdOwner.id;

        // Immediately switch to the persisted owner BEFORE creating the vehicle so a vehicle error never causes duplicate owner re-submission on retry
        setOwners((prev) =>
          prev.some((o) => o.id === createdOwner.id) ? prev : [createdOwner, ...prev]
        );
        setSelectedOwnerId(createdOwner.id);
        setOwnerMode('existing');
        inlineOwnerIdempotencyKeyRef.current = generateUuidV4();
      }

      if (!targetOwnerId) {
        throw new Error('Veuillez sélectionner ou créer un propriétaire légal pour ce véhicule.');
      }

      const response = await fetch(buildApiUrl('/api/v1/registration/vehicles'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'Idempotency-Key': vehicleIdempotencyKeyRef.current,
        },
        body: JSON.stringify({
          clientGeneratedId: vehicleIdempotencyKeyRef.current,
          ownerId: targetOwnerId,
          driverId: vehicleDriverId || null,
          plateNumber: cleanedPlate,
          registrationCardNumber: cleanedCard || null,
          chassisVin: cleanedVin,
          atrNumber: cleanedAtr || null,
          aotucLicenseNumber: null,
          vehicleType,
          make: cleanedMake,
          model: cleanedModel,
          year: vehicleYear ? Number(vehicleYear) : null,
          seatingCapacity: vehicleCapacity ? Number(vehicleCapacity) : null,
          commune: isCommuneLocked ? lockedCommune : vehicleCommune,
          documents: vehicleDocs,
        }),
      });

      const body = await parseApiResponse<any>(response);

      if (!response.ok || !body?.success || !body?.data?.id) {
        const validationDetails = Array.isArray(body?.errors)
          ? body.errors.map((errItem: any) => errItem.message).join(' | ')
          : null;
        throw new Error(
          validationDetails ||
            body?.message ||
            `Échec de l'enregistrement du véhicule (HTTP ${response.status}).`
        );
      }

      const persistedVehicle: VehicleRecord = body.data;
      resetVehicleFormState();

      setShowSuccessBanner(
        `✓ Véhicule "${persistedVehicle.plateNumber}" enregistré dans PostgreSQL (ID : ${persistedVehicle.id.slice(0, 8).toUpperCase()})`
      );
      window.dispatchEvent(new CustomEvent('aotuc:validation-updated'));

      await fetchAllRegistrationData();
    } catch (err: any) {
      const isNetworkFailure =
        err?.name === 'TypeError' ||
        err?.message?.includes('Failed to fetch') ||
        err?.message?.includes('NetworkError');

      if (isNetworkFailure) {
        try {
          await saveVehicleOffline();
          return;
        } catch (saveErr: any) {
          setErrorMessage(saveErr?.message || "Échec de l'enregistrement hors-ligne du véhicule.");
          return;
        }
      }

      setErrorMessage(
        err?.message || "Erreur lors de l'enregistrement du véhicule dans la base de données."
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const filteredDrivers = drivers.filter((d) => {
    const fullName = `${d.person?.firstName || ''} ${d.person?.lastName || ''}`.trim().toLowerCase();
    const nin = (d.person?.nin || '').toLowerCase();
    const license = (d.drivingLicenseNumber || '').toLowerCase();
    const phone = (d.person?.phoneNumber || '').toLowerCase();
    const emergencyPhone = (d.emergencyContactPhone || '').toLowerCase();
    const q = searchQuery.toLowerCase();

    const matchesSearch =
      !q ||
      fullName.includes(q) ||
      nin.includes(q) ||
      license.includes(q) ||
      phone.includes(q) ||
      emergencyPhone.includes(q);

    const driverCommuneName = d.person?.commune?.name || '';
    const matchesCommune =
      communeFilter === 'ALL' ||
      !driverCommuneName ||
      driverCommuneName.toLowerCase() === communeFilter.toLowerCase();

    return matchesSearch && matchesCommune;
  });

  const filteredVehicles = vehicles.filter((v) => {
    const plate = (v.plateNumber || '').toLowerCase();
    const vin = (v.chassisVin || '').toLowerCase();
    const card = (v.registrationCardNumber || '').toLowerCase();
    const atr = (v.atrNumber || '').toLowerCase();
    const aotucLic = (v.aotucLicenseNumber || '').toLowerCase();
    const makeModel = `${v.make || ''} ${v.model || ''}`.toLowerCase();
    const ownerName = `${v.owner?.person?.firstName || ''} ${v.owner?.person?.lastName || ''} ${v.owner?.businessName || ''}`
      .trim()
      .toLowerCase();
    const q = searchQuery.toLowerCase();

    const matchesSearch =
      !q ||
      plate.includes(q) ||
      vin.includes(q) ||
      card.includes(q) ||
      atr.includes(q) ||
      aotucLic.includes(q) ||
      makeModel.includes(q) ||
      ownerName.includes(q);

    const vCommuneName = v.owner?.person?.commune?.name || '';
    const matchesCommune =
      communeFilter === 'ALL' ||
      !vCommuneName ||
      vCommuneName.toLowerCase() === communeFilter.toLowerCase();

    return matchesSearch && matchesCommune;
  });

  const filteredOwners = owners.filter((o) => {
    const fullName = `${o.person?.firstName || ''} ${o.person?.lastName || ''} ${o.businessName || ''}`
      .trim()
      .toLowerCase();
    const nin = (o.person?.nin || '').toLowerCase();
    const phone = (o.person?.phoneNumber || '').toLowerCase();
    const tax = (o.taxNumber || '').toLowerCase();
    const q = searchQuery.toLowerCase();

    const matchesSearch =
      !q || fullName.includes(q) || nin.includes(q) || phone.includes(q) || tax.includes(q);

    const oCommuneName = o.person?.commune?.name || '';
    const matchesCommune =
      communeFilter === 'ALL' ||
      !oCommuneName ||
      oCommuneName.toLowerCase() === communeFilter.toLowerCase();

    return matchesSearch && matchesCommune;
  });

  const renderDocStatusBadge = (
    docs: DocumentItem[] | undefined,
    categories: string[],
    fallbackHasUrl: boolean
  ) => {
    const doc = (docs || []).find((d) => categories.includes(d.category));
    const st = String(doc?.status || (fallbackHasUrl ? 'VALIDE' : 'PAS_DISPONIBLE')).toUpperCase();
    if (st === 'NON_VALIDE') {
      return (
        <span className="px-1.5 py-0.5 bg-amber-100 text-amber-800 text-[10px] font-bold rounded">
          NON VALIDE
        </span>
      );
    }
    if (st === 'PAS_DISPONIBLE') {
      return (
        <span className="px-1.5 py-0.5 bg-slate-200 text-slate-700 text-[10px] font-bold rounded">
          PAS DISPONIBLE
        </span>
      );
    }
    if (!fallbackHasUrl) {
      return (
        <span className="px-1.5 py-0.5 bg-slate-100 text-slate-600 text-[10px] font-bold rounded">
          VALIDE (Sans scan)
        </span>
      );
    }
    return (
      <span className="px-1.5 py-0.5 bg-emerald-100 text-emerald-800 text-[10px] font-bold rounded">
        ✓ VALIDE
      </span>
    );
  };

  const renderStatusBadge = (status: string, rejectionReason?: string | null) => {
    switch (status) {
      case 'ACTIF':
      case 'VALIDE':
        return (
          <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800">
            <BadgeCheck className="w-3.5 h-3.5 mr-1 text-emerald-600" /> ACTIF / VALIDÉ
          </span>
        );
      case 'EN_ATTENTE_VALIDATION':
      case 'SOUMIS_NIVEAU2':
        return (
          <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-bold bg-blue-100 text-blue-800">
            <Shield className="w-3.5 h-3.5 mr-1 text-blue-600" /> EN ATTENTE VALIDATION
          </span>
        );
      case 'SUSPENDU':
      case 'INACTIF':
      case 'REJETE':
        return (
          <span
            className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-bold bg-red-100 text-red-800 cursor-help"
            title={rejectionReason ? `Motif : ${rejectionReason}` : undefined}
          >
            <AlertCircle className="w-3.5 h-3.5 mr-1 text-red-600" /> {rejectionReason ? 'REJETÉ (Voir motif)' : status}
          </span>
        );
      case 'BROUILLON':
      case 'RETOURNE_POUR_CORRECTION':
        return (
          <span
            className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-bold bg-orange-100 text-orange-800 cursor-help"
            title={rejectionReason ? `À corriger : ${rejectionReason}` : undefined}
          >
            <RotateCcw className="w-3.5 h-3.5 mr-1 text-orange-600" /> {rejectionReason ? 'À CORRIGER' : 'BROUILLON'}
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-bold bg-slate-100 text-slate-800">
            {status}
          </span>
        );
    }
  };

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-6 flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <div className="flex items-center space-x-2">
            <span className="px-2.5 py-1 bg-emerald-100 text-emerald-800 text-xs font-extrabold rounded-md uppercase tracking-wider">
              Enrôlement Officiel PostgreSQL
            </span>
            <span className="text-xs text-slate-400 font-semibold">
              • Conformité biométrique, photo & contact d'urgence
            </span>
          </div>
          <h2 className="text-xl font-extrabold text-slate-800 mt-1">
            Guichet d'Enrôlement des Conducteurs & Véhicules
          </h2>
          <p className="text-sm text-slate-500">
            Enregistrement direct dans la base de données PostgreSQL AOTUC avec prise de photo par caméra et contact d'urgence.
          </p>
        </div>

        <div className="flex items-center space-x-3">
          <div className="flex bg-slate-100 p-1 rounded-lg border border-slate-200">
            <button
              type="button"
              onClick={() => {
                setActiveTab('drivers');
                setErrorMessage(null);
              }}
              className={`flex items-center space-x-2 px-4 py-2 rounded-md text-sm font-bold transition-all ${
                activeTab === 'drivers'
                  ? 'bg-white text-emerald-800 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <UserPlus className="w-4 h-4" />
              <span>Conducteurs ({driversPagination.total || drivers.length})</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTab('vehicles');
                setErrorMessage(null);
              }}
              className={`flex items-center space-x-2 px-4 py-2 rounded-md text-sm font-bold transition-all ${
                activeTab === 'vehicles'
                  ? 'bg-white text-emerald-800 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Car className="w-4 h-4" />
              <span>Véhicules ({vehiclesPagination.total || vehicles.length})</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTab('owners');
                setErrorMessage(null);
              }}
              className={`flex items-center space-x-2 px-4 py-2 rounded-md text-sm font-bold transition-all ${
                activeTab === 'owners'
                  ? 'bg-white text-emerald-800 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Building2 className="w-4 h-4" />
              <span>Propriétaires ({owners.length})</span>
            </button>
          </div>

          <button
            type="button"
            onClick={fetchAllRegistrationData}
            disabled={isLoading}
            className="p-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 transition-colors"
            title="Actualiser depuis PostgreSQL"
          >
            <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin text-emerald-600' : ''}`} />
          </button>
        </div>
      </div>

      {/* Offline Connectivity & Pending Queue Notification Bar */}
      <div className="bg-slate-900 text-white rounded-xl p-4 shadow-sm border border-slate-800 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex items-center space-x-3">
          <div
            className={`p-2 rounded-lg flex items-center justify-center ${
              isOnline ? 'bg-emerald-500/20 text-emerald-400' : 'bg-amber-500/20 text-amber-400'
            }`}
          >
            {isOnline ? <Wifi className="w-5 h-5" /> : <WifiOff className="w-5 h-5" />}
          </div>
          <div>
            <div className="flex items-center space-x-2">
              <span className="text-sm font-extrabold">
                {isOnline ? 'Réseau Connecté' : 'Mode Hors-Ligne Actif'}
              </span>
              <span
                className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider ${
                  isOnline ? 'bg-emerald-400/20 text-emerald-300' : 'bg-amber-400/20 text-amber-300'
                }`}
              >
                {isOnline ? 'PostgreSQL synchronisé' : 'Sauvegarde locale chiffrée'}
              </span>
            </div>
            <p className="text-xs text-slate-400 mt-0.5">
              {(() => {
                const actionableDrafts = agentDrafts.filter(
                  (d) =>
                    d.syncStatus === 'PENDING' ||
                    d.syncStatus === 'FAILED' ||
                    (!isSyncing && d.syncStatus === 'SYNCING')
                );
                const conflictCount = agentDrafts.filter((d) => d.syncStatus === 'CONFLICT').length;
                if (isSyncing && syncProgress && syncProgress.total > 0) {
                  return `Synchronisation en cours (${syncProgress.processed}/${syncProgress.total})${
                    syncProgress.currentLabel ? ` — ${syncProgress.currentLabel}` : ''
                  }`;
                }
                if (actionableDrafts.length > 0) {
                  return `${actionableDrafts.length} dossier(s) à synchroniser sur ce terminal${
                    conflictCount > 0 ? ` • ${conflictCount} conflit(s)` : ''
                  }.`;
                }
                if (conflictCount > 0) {
                  return `${conflictCount} conflit(s) nécessitant une vérification.`;
                }
                return 'Aucun enregistrement local en attente. Prêt pour les enrôlements.';
              })()}
            </p>
          </div>
        </div>

        <div className="flex items-center space-x-2">
          {agentDrafts.length > 0 && (
            <button
              type="button"
              onClick={() => setShowQueueModal(true)}
              className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold rounded-lg border border-slate-700 flex items-center space-x-1.5 transition-colors"
            >
              <Layers className="w-3.5 h-3.5 text-slate-400" />
              <span>File Locale ({agentDrafts.length})</span>
            </button>
          )}

          <button
            type="button"
            onClick={async () => {
              const res = await syncManager.syncPendingDrafts();
              if (res.message) {
                if (res.success && res.synced > 0) {
                  setShowSuccessBanner(
                    `✓ Synchronisation réussie : ${res.synced} dossier(s) enregistrés dans PostgreSQL.`
                  );
                  fetchAllRegistrationData();
                } else if (!res.success && res.failed > 0) {
                  setErrorMessage(`Attention : ${res.message}`);
                }
              }
              const updated = await listAgentDrafts(activeUserId);
              setAgentDrafts(updated);
            }}
            disabled={
              isSyncing ||
              !isOnline ||
              agentDrafts.filter(
                (d) =>
                  d.syncStatus === 'PENDING' ||
                  d.syncStatus === 'FAILED' ||
                  (!isSyncing && d.syncStatus === 'SYNCING')
              ).length === 0
            }
            className="px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-800 disabled:text-slate-500 disabled:border-slate-700 text-white text-xs font-bold rounded-lg shadow-sm flex items-center space-x-1.5 transition-all"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
            <span>{isSyncing ? 'Synchronisation...' : 'Synchroniser maintenant'}</span>
          </button>
        </div>
      </div>

      {/* Confirmed Persistence Success Banner */}
      {showSuccessBanner && (
        <div className="bg-emerald-50 border border-emerald-300 text-emerald-900 px-4 py-3 rounded-xl flex items-center justify-between shadow-sm">
          <div className="flex items-center space-x-2.5">
            <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
            <span className="text-sm font-bold">{showSuccessBanner}</span>
          </div>
          <button
            type="button"
            onClick={() => setShowSuccessBanner(null)}
            className="text-xs font-bold text-emerald-700 hover:underline"
          >
            Fermer
          </button>
        </div>
      )}

      {/* Real Backend Error Banner */}
      {errorMessage && (
        <div className="bg-red-50 border border-red-300 text-red-900 px-4 py-3 rounded-xl flex items-center justify-between shadow-sm">
          <div className="flex items-center space-x-2.5">
            <AlertCircle className="w-5 h-5 text-red-600 shrink-0" />
            <span className="text-sm font-bold">{errorMessage}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorMessage(null)}
            className="text-xs font-bold text-red-700 hover:underline"
          >
            Fermer
          </button>
        </div>
      )}

      {/* Main Grid: Form + Live Registry List */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left Column: Registration Form */}
        <div className="lg:col-span-5 bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden">
          <div className="bg-slate-900 text-white px-6 py-4 flex items-center justify-between">
            <div className="flex items-center space-x-2.5">
              {activeTab === 'drivers' ? (
                <UserPlus className="w-5 h-5 text-amber-400" />
              ) : activeTab === 'vehicles' ? (
                <Car className="w-5 h-5 text-amber-400" />
              ) : (
                <Building2 className="w-5 h-5 text-amber-400" />
              )}
              <h3 className="font-bold text-base">
                {activeTab === 'drivers'
                  ? 'Nouveau Dossier Conducteur'
                  : activeTab === 'vehicles'
                  ? 'Nouveau Dossier Véhicule'
                  : 'Gestion des Propriétaires'}
              </h3>
            </div>
            <span className="text-[11px] bg-white/10 px-2.5 py-1 rounded text-slate-300 font-semibold">
              Persistance PostgreSQL
            </span>
          </div>

          {activeTab === 'owners' ? (
            <div className="p-6 space-y-4">
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-700 space-y-2">
                <p className="font-bold text-slate-900">
                  Enrôlement &amp; Cycle de vie Propriétaires
                </p>
                <p>
                  Les propriétaires individuels ou entreprises sont enregistrés lors de la création d&apos;un dossier véhicule.
                  {isITRole
                    ? ' En tant que rôle IT, vous pouvez également consulter, archiver, restaurer ou supprimer définitivement un propriétaire directement depuis le répertoire à droite.'
                    : ' Utilisez le répertoire à droite pour consulter les propriétaires enregistrés.'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActiveTab('vehicles')}
                className="w-full py-2.5 px-4 bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold rounded-lg transition-colors flex items-center justify-center space-x-2"
              >
                <Car className="w-4 h-4" />
                <span>Aller au formulaire Véhicule / Nouveau Propriétaire</span>
              </button>
            </div>
          ) : activeTab === 'drivers' ? (
            <form onSubmit={handleRegisterDriver} className="p-4 sm:p-6 space-y-4">
              {/* Driver Identity */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase mb-1">
                    Prénom(s) (CNI) *
                  </label>
                  <input
                    type="text"
                    required
                    value={driverFirstName}
                    onChange={(e) => setDriverFirstName(e.target.value)}
                    placeholder="Ex: Mamadou"
                    className="w-full px-3.5 py-2 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-emerald-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase mb-1">
                    Nom de Famille *
                  </label>
                  <input
                    type="text"
                    required
                    value={driverLastName}
                    onChange={(e) => setDriverLastName(e.target.value)}
                    placeholder="Ex: Diallo"
                    className="w-full px-3.5 py-2 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-emerald-600 focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase mb-1">
                    N° NIM / NIN Biométrique (Optionnel)
                  </label>
                  <input
                    type="text"
                    value={driverNin}
                    onChange={(e) => setDriverNin(e.target.value)}
                    placeholder="GN-1990-XXXXXXX (facultatif)"
                    className="w-full px-3.5 py-2 border border-slate-300 rounded-lg text-sm font-mono focus:ring-2 focus:ring-emerald-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase mb-1">
                    Téléphone Principal *
                  </label>
                  <input
                    type="tel"
                    required
                    value={driverPhone}
                    onChange={(e) => setDriverPhone(e.target.value)}
                    placeholder="+224 622 00 00 00"
                    className="w-full px-3.5 py-2 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-emerald-600 focus:outline-none"
                  />
                </div>
              </div>

              {/* Emergency Contact Section */}
              <div className="p-3.5 rounded-xl bg-amber-50/70 border border-amber-200 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-extrabold text-amber-900 uppercase tracking-wider flex items-center">
                    <PhoneCall className="w-3.5 h-3.5 mr-1.5 text-amber-700" />
                    Contact en Cas d'Urgence
                  </span>
                  <span className="text-[10px] font-bold text-amber-700 bg-amber-100 px-2 py-0.5 rounded">
                    Distinct du N° principal
                  </span>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase mb-1">
                    N° Téléphone d'Urgence *
                  </label>
                  <input
                    type="tel"
                    required
                    value={driverEmergencyPhone}
                    onChange={(e) => setDriverEmergencyPhone(e.target.value)}
                    placeholder="+224 628 11 22 33"
                    className="w-full px-3.5 py-2 border border-amber-300 bg-white rounded-lg text-sm focus:ring-2 focus:ring-amber-600 focus:outline-none"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-bold text-slate-700 uppercase mb-1">
                      Nom du Contact (Optionnel)
                    </label>
                    <input
                      type="text"
                      value={driverEmergencyName}
                      onChange={(e) => setDriverEmergencyName(e.target.value)}
                      placeholder="Ex: Fatoumata Diallo"
                      className="w-full px-3 py-2 border border-amber-300 bg-white rounded-lg text-sm focus:ring-2 focus:ring-amber-600 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-700 uppercase mb-1">
                      Lien avec le Chauffeur
                    </label>
                    <select
                      value={driverEmergencyRelation}
                      onChange={(e) => setDriverEmergencyRelation(e.target.value)}
                      className="w-full px-3 py-2 border border-amber-300 bg-white rounded-lg text-sm focus:ring-2 focus:ring-amber-600 focus:outline-none"
                    >
                      <option value="Famille">Membre de la famille</option>
                      <option value="Conjoint(e)">Conjoint(e) / Époux(se)</option>
                      <option value="Parent">Parent (Père / Mère)</option>
                      <option value="Frère/Sœur">Frère / Sœur</option>
                      <option value="Ami(e)">Ami(e) proche</option>
                      <option value="Collègue">Collègue / Syndicat</option>
                      <option value="Autre">Autre</option>
                    </select>
                  </div>
                </div>
              </div>

              {/* Driving License Fields */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-bold text-slate-700 uppercase mb-1">
                    N° Permis de Conduire (Optionnel)
                  </label>
                  <input
                    type="text"
                    value={driverLicense}
                    onChange={(e) => setDriverLicense(e.target.value)}
                    placeholder="PC-GN-2026-XXXXX (facultatif)"
                    className="w-full px-3.5 py-2 border border-slate-300 rounded-lg text-sm font-mono focus:ring-2 focus:ring-emerald-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase mb-1">
                    Catégorie *
                  </label>
                  <select
                    value={driverLicenseCat}
                    onChange={(e) => setDriverLicenseCat(e.target.value as any)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm font-bold focus:ring-2 focus:ring-emerald-600 focus:outline-none"
                  >
                    <option value="B">Cat. B</option>
                    <option value="C">Cat. C</option>
                    <option value="C1">Cat. C1</option>
                    <option value="D">Cat. D</option>
                    <option value="A">Cat. A</option>
                    <option value="E">Cat. E</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase mb-1">
                    Expiration du Permis (Optionnel)
                  </label>
                  <input
                    type="date"
                    value={driverLicenseExp}
                    onChange={(e) => setDriverLicenseExp(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-emerald-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase mb-1">
                    Commune d'Affectation *
                  </label>
                  {isCommuneLocked ? (
                    <div className="w-full px-3 py-2 border border-slate-200 bg-slate-100 rounded-lg text-sm font-bold text-slate-700 flex items-center justify-between">
                      <span>{lockedCommune}</span>
                      <Lock className="w-3.5 h-3.5 text-slate-400" />
                    </div>
                  ) : (
                    <select
                      value={driverCommune}
                      onChange={(e) => setDriverCommune(e.target.value)}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-emerald-600 focus:outline-none"
                    >
                      {CONAKRY_COMMUNES.map((comm) => (
                        <option key={comm} value={comm}>
                          {comm}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              </div>

              {/* Official 5 Chauffeur Categories (Determines CR80 Badge Color & Header Title) */}
              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase mb-1">
                  Catégorie Officielle du Chauffeur (Couleur Badge CR80) *
                </label>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                  {AOTUC_CHAUFFEUR_CATEGORIES.map((sec) => {
                    const isSelected = driverTransportSector === sec.code;
                    return (
                      <button
                        key={sec.code}
                        type="button"
                        onClick={() => setDriverTransportSector(sec.code)}
                        className={`px-2.5 py-2 rounded-lg text-[10px] font-black uppercase tracking-wider flex items-center justify-center text-center border transition cursor-pointer ${
                          isSelected
                            ? 'ring-2 ring-offset-1 ring-slate-900 shadow-md'
                            : 'opacity-80 hover:opacity-100'
                        }`}
                        style={{
                          backgroundColor: sec.colorHex,
                          color: sec.textColorHex,
                          borderColor: sec.colorHex,
                        }}
                      >
                        <span className="truncate">{sec.badgeTitle}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Driver Syndicat Selection Form Input */}
              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase mb-1">
                  Syndicat / Organisation Professionnelle
                </label>
                <select
                  value={driverUnionId}
                  onChange={(e) => setDriverUnionId(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white focus:ring-2 focus:ring-emerald-600 focus:outline-none"
                >
                  <option value="">Indépendant (Aucune affiliation syndicale)</option>
                  {availableUnions.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.code} — {u.name}
                    </option>
                  ))}
                </select>
              </div>

              {/* Driver Photograph Section: Camera Capture + Preview + Retake + File Upload */}
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-extrabold text-slate-800 uppercase tracking-wider flex items-center">
                    <Camera className="w-4 h-4 mr-1.5 text-emerald-700" />
                    Photographie du Conducteur (Portrait) *
                  </span>
                  <span className="text-[10px] font-bold text-rose-700 bg-rose-50 px-2 py-0.5 rounded">
                    Obligatoire • JPEG / PNG • Max 5 Mo
                  </span>
                </div>

                {cameraError && (
                  <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg p-2.5 font-medium">
                    {cameraError}
                  </div>
                )}

                {isCameraOpen && (
                  <div className="space-y-2.5 bg-slate-900 p-3 rounded-xl text-white">
                    <div className="flex items-center justify-between text-xs font-bold text-emerald-400">
                      <span>
                        {cameraTarget === 'portrait'
                          ? '📷 Portrait du Conducteur'
                          : cameraTarget === 'licence_recto'
                          ? '📷 Permis de Conduire — Face Avant (Recto)'
                          : '📷 Permis de Conduire — Face Arrière (Verso)'}
                      </span>
                      <span className="text-[10px] text-slate-400">
                        {cameraFacingMode === 'user' ? 'Caméra Frontale' : 'Caméra Arrière'}
                      </span>
                    </div>
                    <div className="relative rounded-lg overflow-hidden bg-black aspect-video flex items-center justify-center">
                      <video
                        ref={videoRef}
                        autoPlay
                        playsInline
                        muted
                        onLoadedMetadata={() => setIsVideoReady(true)}
                        className="w-full h-full object-cover"
                      />
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={handleCapturePhotoFromCamera}
                        disabled={!isVideoReady}
                        className="flex-1 py-2 px-3 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-xs font-bold rounded-lg flex items-center justify-center space-x-1.5"
                      >
                        <Camera className="w-4 h-4" />
                        <span>{isVideoReady ? 'Capturer la Photo' : 'Initialisation caméra...'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleToggleCameraFacing}
                        className="py-2 px-2.5 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold rounded-lg flex items-center space-x-1"
                        title="Basculer caméra avant / arrière"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        <span>Basculer</span>
                      </button>
                      <button
                        type="button"
                        onClick={stopCameraStream}
                        className="py-2 px-3 bg-slate-700 hover:bg-slate-600 text-slate-200 text-xs font-bold rounded-lg"
                      >
                        Annuler
                      </button>
                    </div>
                  </div>
                )}

                {driverPhotoBase64 && !isCameraOpen && (
                  <div className="flex items-center space-x-3 bg-white p-2.5 rounded-xl border border-emerald-200">
                    <img
                      src={driverPhotoBase64}
                      alt="Aperçu portrait chauffeur"
                      className="w-16 h-16 rounded-lg object-cover border border-slate-200 shrink-0"
                    />
                    <div className="flex-1 min-w-0">
                      <p className="text-xs font-bold text-emerald-800 truncate">
                        ✓ Photo capturée ({driverPhotoName})
                      </p>
                      <p className="text-[11px] text-slate-500">
                        Prête à être enregistrée avec le dossier
                      </p>
                      <div className="flex items-center space-x-2 mt-1.5">
                        <button
                          type="button"
                          onClick={() => handleStartCamera('portrait', 'user')}
                          className="inline-flex items-center px-2.5 py-1 bg-amber-100 hover:bg-amber-200 text-amber-900 rounded text-[11px] font-bold"
                        >
                          <RotateCcw className="w-3 h-3 mr-1" />
                          Reprendre la photo
                        </button>
                        <button
                          type="button"
                          onClick={() => setDriverPhotoBase64(null)}
                          className="inline-flex items-center px-2 py-1 bg-slate-100 hover:bg-slate-200 text-slate-600 rounded text-[11px] font-bold"
                        >
                          Supprimer
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {!isCameraOpen && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onClick={() => handleStartCamera('portrait', 'user')}
                      className="min-h-[44px] py-2.5 px-3 bg-emerald-700 hover:bg-emerald-800 text-white rounded-lg text-xs font-bold flex items-center justify-center space-x-1.5 shadow-sm transition-colors"
                    >
                      <Camera className="w-4 h-4" />
                      <span>{driverPhotoBase64 ? 'Reprendre (Caméra)' : 'Prendre une Photo'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="min-h-[44px] py-2.5 px-3 bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 rounded-lg text-xs font-bold flex items-center justify-center space-x-1.5 transition-colors"
                    >
                      <Upload className="w-4 h-4 text-slate-500" />
                      <span>Choisir une Image</span>
                    </button>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/jpeg,image/png"
                      onChange={handlePhotoFileChange}
                      className="hidden"
                    />
                    <input
                      ref={mobileCameraInputRef}
                      type="file"
                      accept="image/jpeg,image/png"
                      capture="user"
                      onChange={handlePhotoFileChange}
                      className="hidden"
                    />
                  </div>
                )}
              </div>

              {/* Dedicated Driving Licence Document Section */}
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-extrabold text-slate-800 uppercase tracking-wider flex items-center">
                    <FileText className="w-4 h-4 mr-1.5 text-emerald-700" />
                    Permis de Conduire — Statut &amp; Numérisation
                  </span>
                  <span
                    className={`px-2 py-0.5 text-[10px] font-bold rounded ${
                      licenceStatus === 'VALIDE'
                        ? 'bg-emerald-100 text-emerald-800'
                        : licenceStatus === 'NON_VALIDE'
                        ? 'bg-amber-100 text-amber-800'
                        : 'bg-slate-200 text-slate-700'
                    }`}
                  >
                    {licenceStatus === 'VALIDE'
                      ? 'Photo obligatoire (VALIDE)'
                      : 'Photo optionnelle (non bloquant)'}
                  </span>
                </div>

                {/* Separate Status Selection: VALIDE / NON VALIDE / PAS DISPONIBLE */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 bg-white p-2.5 rounded-xl border border-slate-200">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      Statut du Permis de Conduire *
                    </label>
                    <select
                      value={licenceStatus}
                      onChange={(e) => setLicenceStatus(e.target.value as any)}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs font-bold bg-white"
                    >
                      <option value="VALIDE">VALIDE (Photo obligatoire)</option>
                      <option value="NON_VALIDE">NON VALIDE (Photo optionnelle)</option>
                      <option value="PAS_DISPONIBLE">PAS DISPONIBLE (Photo optionnelle)</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      Observation document (optionnel)
                    </label>
                    <input
                      type="text"
                      value={licenceStatusNote}
                      onChange={(e) => setLicenceStatusNote(e.target.value)}
                      placeholder="Ex: Permis expiré, en renouvellement..."
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs"
                    />
                  </div>
                </div>

                <p className="text-[11px] text-slate-500">
                  {licenceStatus === 'VALIDE'
                    ? 'Prenez en photo ou joignez les deux faces du permis de conduire physique du chauffeur.'
                    : 'Document signalé NON VALIDE ou PAS DISPONIBLE : la photo est facultative et ne bloque pas le dossier.'}
                </p>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {/* Face Avant (Recto) */}
                  <div className="bg-white p-3 rounded-xl border border-slate-200 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-slate-700">Face Avant (Recto) *</span>
                      {licenceRectoBase64 && (
                        <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded">
                          ✓ Capturé
                        </span>
                      )}
                    </div>

                    {licenceRectoBase64 ? (
                      <div className="space-y-2">
                        <div className="relative rounded-lg overflow-hidden border border-slate-200 aspect-[16/10] bg-slate-100">
                          <img
                            src={licenceRectoBase64}
                            alt="Aperçu Permis Recto"
                            className="w-full h-full object-cover"
                          />
                        </div>
                        <div className="flex items-center justify-between gap-1 text-[11px]">
                          <button
                            type="button"
                            onClick={() => handleStartCamera('licence_recto', 'environment')}
                            className="px-2 py-1 bg-amber-100 hover:bg-amber-200 text-amber-900 rounded font-bold flex items-center space-x-1"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>Reprendre</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => licenceRectoFileInputRef.current?.click()}
                            className="px-2 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded font-bold"
                          >
                            Remplacer
                          </button>
                          <button
                            type="button"
                            onClick={() => setLicenceRectoBase64(null)}
                            className="px-2 py-1 text-red-600 hover:bg-red-50 rounded font-bold"
                          >
                            Supprimer
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        <div className="rounded-lg border border-dashed border-slate-300 aspect-[16/10] flex flex-col items-center justify-center p-3 text-center text-slate-400 bg-slate-50">
                          <FileText className="w-6 h-6 mb-1 text-slate-300" />
                          <span className="text-[10px] font-medium">Aucune photo du recto</span>
                        </div>
                        <div className="grid grid-cols-2 gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleStartCamera('licence_recto', 'environment')}
                            className="py-1.5 px-2 bg-emerald-700 hover:bg-emerald-800 text-white rounded-lg text-xs font-bold flex items-center justify-center space-x-1"
                          >
                            <Camera className="w-3.5 h-3.5" />
                            <span>Photo Recto</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => licenceRectoFileInputRef.current?.click()}
                            className="py-1.5 px-2 bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 rounded-lg text-xs font-bold flex items-center justify-center space-x-1"
                          >
                            <Upload className="w-3.5 h-3.5 text-slate-500" />
                            <span>Fichier</span>
                          </button>
                        </div>
                      </div>
                    )}
                    <input
                      ref={licenceRectoFileInputRef}
                      type="file"
                      accept="image/jpeg,image/png,application/pdf"
                      onChange={handleLicenceRectoFileChange}
                      className="hidden"
                    />
                    <input
                      ref={mobileCameraLicenceRectoRef}
                      type="file"
                      accept="image/jpeg,image/png"
                      capture="environment"
                      onChange={handleLicenceRectoFileChange}
                      className="hidden"
                    />
                  </div>

                  {/* Face Arrière (Verso) */}
                  <div className="bg-white p-3 rounded-xl border border-slate-200 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-slate-700">Face Arrière (Verso) *</span>
                      {licenceVersoBase64 && (
                        <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded">
                          ✓ Capturé
                        </span>
                      )}
                    </div>

                    {licenceVersoBase64 ? (
                      <div className="space-y-2">
                        <div className="relative rounded-lg overflow-hidden border border-slate-200 aspect-[16/10] bg-slate-100">
                          <img
                            src={licenceVersoBase64}
                            alt="Aperçu Permis Verso"
                            className="w-full h-full object-cover"
                          />
                        </div>
                        <div className="flex items-center justify-between gap-1 text-[11px]">
                          <button
                            type="button"
                            onClick={() => handleStartCamera('licence_verso', 'environment')}
                            className="px-2 py-1 bg-amber-100 hover:bg-amber-200 text-amber-900 rounded font-bold flex items-center space-x-1"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>Reprendre</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => licenceVersoFileInputRef.current?.click()}
                            className="px-2 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded font-bold"
                          >
                            Remplacer
                          </button>
                          <button
                            type="button"
                            onClick={() => setLicenceVersoBase64(null)}
                            className="px-2 py-1 text-red-600 hover:bg-red-50 rounded font-bold"
                          >
                            Supprimer
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        <div className="rounded-lg border border-dashed border-slate-300 aspect-[16/10] flex flex-col items-center justify-center p-3 text-center text-slate-400 bg-slate-50">
                          <FileText className="w-6 h-6 mb-1 text-slate-300" />
                          <span className="text-[10px] font-medium">Photo du verso obligatoire</span>
                        </div>
                        <div className="grid grid-cols-2 gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleStartCamera('licence_verso', 'environment')}
                            className="py-1.5 px-2 bg-emerald-700 hover:bg-emerald-800 text-white rounded-lg text-xs font-bold flex items-center justify-center space-x-1"
                          >
                            <Camera className="w-3.5 h-3.5" />
                            <span>Photo Verso</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => licenceVersoFileInputRef.current?.click()}
                            className="py-1.5 px-2 bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 rounded-lg text-xs font-bold flex items-center justify-center space-x-1"
                          >
                            <Upload className="w-3.5 h-3.5 text-slate-500" />
                            <span>Fichier</span>
                          </button>
                        </div>
                      </div>
                    )}
                    <input
                      ref={licenceVersoFileInputRef}
                      type="file"
                      accept="image/jpeg,image/png,application/pdf"
                      onChange={handleLicenceVersoFileChange}
                      className="hidden"
                    />
                    <input
                      ref={mobileCameraLicenceVersoRef}
                      type="file"
                      accept="image/jpeg,image/png"
                      capture="environment"
                      onChange={handleLicenceVersoFileChange}
                      className="hidden"
                    />
                  </div>
                </div>
              </div>

              {/* Pièce d'Identité Nationale (CNI Recto - Statut & Photo conditionnelle) */}
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <label className="block text-xs font-bold text-slate-700 uppercase">
                    Pièce d'Identité Nationale (CNI / Passeport)
                  </label>
                  <span
                    className={`px-2 py-0.5 text-[10px] font-bold rounded ${
                      cniStatus === 'VALIDE'
                        ? 'bg-emerald-100 text-emerald-800'
                        : cniStatus === 'NON_VALIDE'
                        ? 'bg-amber-100 text-amber-800'
                        : 'bg-slate-200 text-slate-700'
                    }`}
                  >
                    {cniStatus === 'VALIDE'
                      ? 'Photo obligatoire (VALIDE)'
                      : 'Photo optionnelle (non bloquant)'}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 bg-white p-2.5 rounded-xl border border-slate-200">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      Statut Carte d'Identité *
                    </label>
                    <select
                      aria-label="Statut Carte d'Identité"
                      value={cniStatus}
                      onChange={(e) => setCniStatus(e.target.value as any)}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs font-bold bg-white"
                    >
                      <option value="VALIDE">VALIDE (Photo obligatoire)</option>
                      <option value="NON_VALIDE">NON VALIDE (Photo optionnelle)</option>
                      <option value="PAS_DISPONIBLE">PAS DISPONIBLE (Photo optionnelle)</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      Observation CNI (optionnel)
                    </label>
                    <input
                      type="text"
                      value={cniStatusNote}
                      onChange={(e) => setCniStatusNote(e.target.value)}
                      placeholder="Ex: Récépissé en cours, CNI perdue..."
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs"
                    />
                  </div>
                </div>

                {cniDocBase64 ? (
                  <div className="bg-white p-2.5 rounded-lg border border-emerald-200 flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-emerald-800 truncate">
                      ✓ Pièce CNI jointe : {cniDocName || 'cni.jpg'}
                    </span>
                    <div className="flex items-center space-x-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleStartCamera('cni', 'environment')}
                        className="px-2 py-1 bg-amber-100 hover:bg-amber-200 text-amber-900 rounded text-[11px] font-bold"
                      >
                        Reprendre
                      </button>
                      <button
                        type="button"
                        onClick={() => cniFileInputRef.current?.click()}
                        className="px-2 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded text-[11px] font-bold"
                      >
                        Remplacer
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setCniDocBase64(null);
                          setCniDocName('');
                        }}
                        className="px-2 py-1 text-red-600 hover:bg-red-50 rounded text-[11px] font-bold"
                      >
                        Supprimer
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => handleStartCamera('cni', 'environment')}
                      className="py-2 px-3 bg-emerald-700 hover:bg-emerald-800 text-white rounded-lg text-xs font-bold flex items-center justify-center space-x-1.5"
                    >
                      <Camera className="w-3.5 h-3.5" />
                      <span>Photographier la CNI</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => cniFileInputRef.current?.click()}
                      className="py-2 px-3 bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 rounded-lg text-xs font-bold flex items-center justify-center space-x-1.5"
                    >
                      <Upload className="w-3.5 h-3.5 text-slate-500" />
                      <span>
                        {cniStatus === 'VALIDE'
                          ? 'Joindre CNI / Passeport (Obligatoire)'
                          : 'Joindre CNI (Optionnel)'}
                      </span>
                    </button>
                  </div>
                )}

                <input
                  ref={cniFileInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp,application/pdf,.pdf,.jpg,.jpeg,.png,.webp"
                  onChange={handleCniFileChange}
                  className="hidden"
                />
                <input
                  ref={mobileCameraCniRef}
                  type="file"
                  accept="image/jpeg,image/png"
                  capture="environment"
                  onChange={handleCniFileChange}
                  className="hidden"
                />
              </div>

              <button
                type="submit"
                disabled={isSubmitting}
                className="w-full py-3 px-4 bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white font-bold rounded-lg shadow-md transition-all flex items-center justify-center space-x-2 text-sm"
              >
                <FileCheck className="w-4 h-4" />
                <span>
                  {isSubmitting
                    ? 'Enregistrement dans PostgreSQL en cours...'
                    : 'Enregistrer le Conducteur'}
                </span>
              </button>
            </form>
          ) : (
            /* Vehicle Form */
            <form onSubmit={handleRegisterVehicle} className="p-4 sm:p-6 space-y-4">
              {/* Marque and Modèle at the top */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase mb-1">
                    Marque du Véhicule *
                  </label>
                  <input
                    type="text"
                    required
                    value={vehicleMake}
                    onChange={(e) => setVehicleMake(e.target.value)}
                    placeholder="Ex: Toyota"
                    className="w-full px-3.5 py-2 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-emerald-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase mb-1">
                    Modèle *
                  </label>
                  <input
                    type="text"
                    required
                    value={vehicleModel}
                    onChange={(e) => setVehicleModel(e.target.value)}
                    placeholder="Ex: HiAce / Corolla"
                    className="w-full px-3.5 py-2 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-emerald-600 focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase mb-1">
                    N° Plaque Immatriculation *
                  </label>
                  <input
                    type="text"
                    required
                    value={vehiclePlate}
                    onChange={(e) => setVehiclePlate(e.target.value)}
                    placeholder="RC-1234-A"
                    className="w-full px-3.5 py-2 border border-slate-300 rounded-lg text-sm font-mono uppercase focus:ring-2 focus:ring-emerald-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase mb-1">
                    N° Carte Grise (Optionnel)
                  </label>
                  <input
                    type="text"
                    value={vehicleRegistrationCard}
                    onChange={(e) => setVehicleRegistrationCard(e.target.value)}
                    placeholder="CG-2026-XXXXX (facultatif)"
                    className="w-full px-3.5 py-2 border border-slate-300 rounded-lg text-sm font-mono uppercase focus:ring-2 focus:ring-emerald-600 focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-xs font-bold text-slate-700 uppercase">
                      N° Châssis (VIN — 17 caractères) *
                    </label>
                    <span
                      className={`text-[10px] font-mono font-bold ${
                        VIN_REGEX.test(vehicleVin.replace(/\s+/g, '').toUpperCase())
                          ? 'text-emerald-700'
                          : 'text-slate-500'
                      }`}
                    >
                      {vehicleVin.replace(/\s+/g, '').length}/17
                    </span>
                  </div>
                  <input
                    type="text"
                    required
                    maxLength={17}
                    value={vehicleVin}
                    onChange={(e) =>
                      setVehicleVin(e.target.value.toUpperCase().replace(/[^A-HJ-NPR-Z0-9]/g, ''))
                    }
                    placeholder="1HGCM82633A004352"
                    className={`w-full px-3.5 py-2 border rounded-lg text-sm font-mono uppercase focus:ring-2 focus:outline-none ${
                      vehicleVin.length > 0 && !VIN_REGEX.test(vehicleVin)
                        ? 'border-amber-400 focus:ring-amber-500 bg-amber-50/40'
                        : 'border-slate-300 focus:ring-emerald-600'
                    }`}
                  />
                  <span className="text-[10px] text-slate-500 mt-0.5 block">
                    Exactement 17 caractères alphanumériques majuscules (sans espaces ni lettres I, O, Q)
                  </span>
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase mb-1">
                    Catégorie de Transport *
                  </label>
                  <select
                    value={vehicleType}
                    onChange={(e) => setVehicleType(e.target.value as any)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm font-semibold focus:ring-2 focus:ring-emerald-600 focus:outline-none"
                  >
                    <option value="MAGBANA_MINIBUS">Minibus Magbana</option>
                    <option value="TAXI_COLLECTIF">Taxi Collectif</option>
                    <option value="BUS_URBAIN">Bus Urbain</option>
                    <option value="MOTOTAXI">Moto-Taxi</option>
                    <option value="CAMION">Camion / Poids Lourd</option>
                    <option value="AUTRE">Autre</option>
                  </select>
                </div>
              </div>

              {/* Dedicated Identifiers: Numéro ATR (Optional) & Auto-Generated AOTUC Licence */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3.5 rounded-xl bg-amber-50/60 border border-amber-200">
                <div>
                  <label className="block text-xs font-extrabold text-amber-900 uppercase mb-1">
                    Numéro ATR (Optionnel)
                  </label>
                  <input
                    type="text"
                    value={vehicleAtrNumber}
                    onChange={(e) => setVehicleAtrNumber(e.target.value.toUpperCase())}
                    placeholder="Ex: ATR-GN-2026-001 (facultatif)"
                    className="w-full px-3 py-2 border border-amber-300 bg-white rounded-lg text-xs font-mono uppercase focus:ring-2 focus:ring-emerald-600 focus:outline-none"
                  />
                  <span className="text-[10px] text-amber-800/80 mt-0.5 block">
                    Facultatif • Numéro d'autorisation du transporteur en Guinée
                  </span>
                </div>
                <div className="p-2.5 rounded-lg bg-emerald-50/90 border border-emerald-200 flex flex-col justify-center">
                  <span className="text-[10px] font-extrabold text-emerald-900 uppercase">
                    Licence d'Exploitation AOTUC (Automatique)
                  </span>
                  <p className="text-[11px] font-semibold text-emerald-800 mt-0.5">
                    Générée automatiquement et de façon unique (AOTUC-LIC-AAAA-XXXXXX) dès l'approbation officielle du véhicule.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase mb-1">
                    Année
                  </label>
                  <input
                    type="number"
                    min={1975}
                    max={2030}
                    value={vehicleYear}
                    onChange={(e) => setVehicleYear(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-emerald-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase mb-1">
                    Places
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={120}
                    value={vehicleCapacity}
                    onChange={(e) => setVehicleCapacity(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-emerald-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase mb-1">
                    Commune *
                  </label>
                  {isCommuneLocked ? (
                    <div className="w-full px-3 py-2 border border-slate-200 bg-slate-100 rounded-lg text-sm font-bold text-slate-700 flex items-center justify-between">
                      <span>{lockedCommune}</span>
                      <Lock className="w-3.5 h-3.5 text-slate-400" />
                    </div>
                  ) : (
                    <select
                      value={vehicleCommune}
                      onChange={(e) => setVehicleCommune(e.target.value)}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-emerald-600 focus:outline-none"
                    >
                      {CONAKRY_COMMUNES.map((comm) => (
                        <option key={comm} value={comm}>
                          {comm}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              </div>

              {/* Legal Owner Relationship Section */}
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-extrabold text-slate-800 uppercase tracking-wider flex items-center">
                    <Building2 className="w-4 h-4 mr-1.5 text-emerald-700" />
                    Propriétaire Légal (Carte Grise) *
                  </span>
                  <div className="flex bg-white rounded-md border border-slate-200 p-0.5 text-[11px] font-bold">
                    <button
                      type="button"
                      onClick={() => setOwnerMode('existing')}
                      className={`px-2 py-0.5 rounded ${
                        ownerMode === 'existing'
                          ? 'bg-emerald-700 text-white'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      Existant ({owners.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setOwnerMode('new')}
                      className={`px-2 py-0.5 rounded ${
                        ownerMode === 'new'
                          ? 'bg-emerald-700 text-white'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      + Nouveau
                    </button>
                  </div>
                </div>

                {ownerMode === 'existing' ? (
                  owners.length > 0 ? (
                    <div className="space-y-2">
                      <div className="relative">
                        <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
                        <input
                          type="text"
                          value={ownerSearchQuery}
                          onChange={(e) => setOwnerSearchQuery(e.target.value)}
                          placeholder="Rechercher un propriétaire par nom, société, NIM ou téléphone..."
                          className="w-full pl-8 pr-3 py-1.5 border border-slate-300 bg-white rounded-lg text-xs focus:ring-2 focus:ring-emerald-600 focus:outline-none"
                        />
                      </div>
                      {(() => {
                        const q = ownerSearchQuery.trim().toLowerCase();
                        const matchingOwners = q
                          ? owners.filter((o) =>
                              `${o.person?.firstName || ''} ${o.person?.lastName || ''} ${o.businessName || ''} ${o.person?.nin || ''} ${o.person?.phoneNumber || ''}`
                                .toLowerCase()
                                .includes(q)
                            )
                          : owners;
                        return (
                          <select
                            value={selectedOwnerId}
                            onChange={(e) => setSelectedOwnerId(e.target.value)}
                            className="w-full px-3 py-2 border border-slate-300 bg-white rounded-lg text-sm focus:ring-2 focus:ring-emerald-600 focus:outline-none"
                          >
                            {matchingOwners.length === 0 ? (
                              <option value="">Aucun propriétaire correspondant à « {ownerSearchQuery} »</option>
                            ) : (
                              matchingOwners.map((o) => (
                                <option key={o.id} value={o.id}>
                                  {o.person?.firstName} {o.person?.lastName}
                                  {o.businessName ? ` (${o.businessName})` : ''} — NIM: {o.person?.nin || 'Sans NIM'} — Tél: {o.person?.phoneNumber || ''}
                                </option>
                              ))
                            )}
                          </select>
                        );
                      })()}
                      <p className="text-[11px] text-slate-500">
                        Astuce : un propriétaire déjà enregistré peut posséder plusieurs véhicules — sélectionnez-le ici sans créer de doublon.
                      </p>
                    </div>
                  ) : (
                    <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-2.5">
                      Aucun propriétaire trouvé. Cliquez sur <strong>+ Nouveau</strong> pour saisir le propriétaire.
                    </div>
                  )
                ) : (
                  <div className="space-y-2.5">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <input
                        type="text"
                        required
                        value={newOwnerFirstName}
                        onChange={(e) => setNewOwnerFirstName(e.target.value)}
                        placeholder="Prénom propriétaire *"
                        className="w-full px-3 py-1.5 border border-slate-300 bg-white rounded-lg text-xs"
                      />
                      <input
                        type="text"
                        required
                        value={newOwnerLastName}
                        onChange={(e) => setNewOwnerLastName(e.target.value)}
                        placeholder="Nom propriétaire *"
                        className="w-full px-3 py-1.5 border border-slate-300 bg-white rounded-lg text-xs"
                      />
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <input
                        type="text"
                        value={newOwnerNin}
                        onChange={(e) => setNewOwnerNin(e.target.value)}
                        placeholder="NIM / NIN propriétaire (optionnel)"
                        className="w-full px-3 py-1.5 border border-slate-300 bg-white rounded-lg text-xs font-mono"
                      />
                      <input
                        type="tel"
                        required
                        value={newOwnerPhone}
                        onChange={(e) => setNewOwnerPhone(e.target.value)}
                        placeholder="Tél (+224 6XX...) *"
                        className="w-full px-3 py-1.5 border border-slate-300 bg-white rounded-lg text-xs"
                      />
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <select
                        value={newOwnerType}
                        onChange={(e) => setNewOwnerType(e.target.value as any)}
                        className="w-full px-3 py-1.5 border border-slate-300 bg-white rounded-lg text-xs"
                      >
                        <option value="INDIVIDU">Personne Physique (Individu)</option>
                        <option value="ENTREPRISE">Société / Entreprise</option>
                      </select>
                      <input
                        type="text"
                        value={newOwnerBusinessName}
                        onChange={(e) => setNewOwnerBusinessName(e.target.value)}
                        placeholder="Raison sociale (si société)"
                        className="w-full px-3 py-1.5 border border-slate-300 bg-white rounded-lg text-xs"
                      />
                    </div>
                    <div>
                      <select
                        value={newOwnerUnionId}
                        onChange={(e) => setNewOwnerUnionId(e.target.value)}
                        className="w-full px-3 py-1.5 border border-slate-300 bg-white rounded-lg text-xs"
                      >
                        <option value="">Syndicat du propriétaire : Indépendant (Aucun)</option>
                        {availableUnions.map((u) => (
                          <option key={u.id} value={u.id}>
                            {u.code} — {u.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                )}
              </div>

              {/* Optional Driver Assignment */}
              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase mb-1">
                  Conducteur Titulaire Assigné (Optionnel)
                </label>
                <select
                  value={vehicleDriverId}
                  onChange={(e) => setVehicleDriverId(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-emerald-600 focus:outline-none"
                >
                  <option value="">-- Aucun conducteur assigné pour l'instant --</option>
                  {drivers.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.person?.firstName} {d.person?.lastName} — Permis: {d.drivingLicenseNumber}
                    </option>
                  ))}
                </select>
              </div>

              {/* Photographies & Documents Numérisés du Véhicule */}
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-extrabold text-slate-800 uppercase tracking-wider flex items-center">
                    <Camera className="w-4 h-4 mr-1.5 text-emerald-700" />
                    Documents &amp; Carte Grise Véhicule
                  </span>
                  <span className="text-[10px] text-emerald-800 bg-emerald-100 px-2 py-0.5 rounded font-bold">
                    {carteGriseStatus === 'VALIDE'
                      ? 'Carte Grise VALIDE (Photo obligatoire)'
                      : 'Carte Grise : Photo optionnelle (non bloquant)'}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 bg-white p-2.5 rounded-xl border border-slate-200">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      Statut de la Carte Grise *
                    </label>
                    <select
                      value={carteGriseStatus}
                      onChange={(e) => setCarteGriseStatus(e.target.value as any)}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs font-bold bg-white"
                    >
                      <option value="VALIDE">VALIDE (Photo obligatoire)</option>
                      <option value="NON_VALIDE">NON VALIDE (Photo optionnelle)</option>
                      <option value="PAS_DISPONIBLE">PAS DISPONIBLE (Photo optionnelle)</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      Observation Carte Grise (optionnel)
                    </label>
                    <input
                      type="text"
                      value={carteGriseStatusNote}
                      onChange={(e) => setCarteGriseStatusNote(e.target.value)}
                      placeholder="Ex: Dossier en cours de mutation..."
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {/* Carte Grise Recto */}
                  <div className="bg-white p-3 rounded-xl border border-slate-200 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-slate-700">
                        Carte Grise (Recto) {carteGriseStatus === 'VALIDE' ? '*' : '(Optionnel)'}
                      </span>
                      {carteGriseBase64 && (
                        <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded">
                          ✓ Capturé
                        </span>
                      )}
                    </div>

                    {carteGriseBase64 ? (
                      <div className="space-y-2">
                        <div className="relative rounded-lg overflow-hidden border border-slate-200 aspect-[16/10] bg-slate-100">
                          <img
                            src={carteGriseBase64}
                            alt="Aperçu Carte Grise"
                            className="w-full h-full object-cover"
                          />
                        </div>
                        <div className="flex items-center justify-between gap-1 text-[11px]">
                          <button
                            type="button"
                            onClick={() => handleStartCamera('carte_grise', 'environment')}
                            className="px-2 py-1 bg-amber-100 hover:bg-amber-200 text-amber-900 rounded font-bold flex items-center space-x-1"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>Reprendre</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => carteGriseFileInputRef.current?.click()}
                            className="px-2 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded font-bold"
                          >
                            Remplacer
                          </button>
                          <button
                            type="button"
                            onClick={() => setCarteGriseBase64(null)}
                            className="px-2 py-1 text-red-600 hover:bg-red-50 rounded font-bold"
                          >
                            Supprimer
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        <div className="rounded-lg border border-dashed border-slate-300 aspect-[16/10] flex flex-col items-center justify-center p-3 text-center text-slate-400 bg-slate-50">
                          <FileText className="w-6 h-6 mb-1 text-slate-300" />
                          <span className="text-[10px] font-medium">Photo Carte Grise</span>
                        </div>
                        <div className="grid grid-cols-2 gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleStartCamera('carte_grise', 'environment')}
                            className="py-1.5 px-2 bg-emerald-700 hover:bg-emerald-800 text-white rounded-lg text-xs font-bold flex items-center justify-center space-x-1"
                          >
                            <Camera className="w-3.5 h-3.5" />
                            <span>Photo CG</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => carteGriseFileInputRef.current?.click()}
                            className="py-1.5 px-2 bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 rounded-lg text-xs font-bold flex items-center justify-center space-x-1"
                          >
                            <Upload className="w-3.5 h-3.5 text-slate-500" />
                            <span>Fichier</span>
                          </button>
                        </div>
                      </div>
                    )}
                    <input
                      ref={carteGriseFileInputRef}
                      type="file"
                      accept="image/jpeg,image/png,application/pdf"
                      onChange={handleCarteGriseFileChange}
                      className="hidden"
                    />
                    <input
                      ref={mobileCameraCarteGriseRef}
                      type="file"
                      accept="image/jpeg,image/png"
                      capture="environment"
                      onChange={handleCarteGriseFileChange}
                      className="hidden"
                    />
                  </div>

                  {/* Carte Grise Verso (Optionnel) */}
                  <div className="bg-white p-3 rounded-xl border border-slate-200 space-y-2">
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-xs font-bold text-slate-700">
                        Carte Grise (Verso — Optionnel)
                      </span>
                      {carteGriseVersoBase64 && (
                        <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded">
                          ✓ Capturé
                        </span>
                      )}
                    </div>

                    <select
                      aria-label="Statut Carte Grise Verso"
                      value={carteGriseVersoStatus}
                      onChange={(e) => setCarteGriseVersoStatus(e.target.value as any)}
                      className="w-full px-2 py-1 rounded-lg border border-slate-300 text-[11px] font-semibold bg-white"
                    >
                      <option value="">Non renseigné (optionnel)</option>
                      <option value="VALIDE">VALIDE (Photo requise)</option>
                      <option value="NON_VALIDE">NON VALIDE (Photo optionnelle)</option>
                      <option value="PAS_DISPONIBLE">PAS DISPONIBLE (Photo optionnelle)</option>
                    </select>

                    {carteGriseVersoBase64 ? (
                      <div className="space-y-2">
                        <div className="relative rounded-lg overflow-hidden border border-slate-200 aspect-[16/10] bg-slate-100">
                          <img
                            src={carteGriseVersoBase64}
                            alt="Aperçu Carte Grise Verso"
                            className="w-full h-full object-cover"
                          />
                        </div>
                        <div className="flex items-center justify-between gap-1 text-[11px]">
                          <button
                            type="button"
                            onClick={() => handleStartCamera('carte_grise_verso', 'environment')}
                            className="px-2 py-1 bg-amber-100 hover:bg-amber-200 text-amber-900 rounded font-bold flex items-center space-x-1"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>Reprendre</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => carteGriseVersoFileInputRef.current?.click()}
                            className="px-2 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded font-bold"
                          >
                            Remplacer
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setCarteGriseVersoBase64(null);
                              if (carteGriseVersoStatus === 'VALIDE') {
                                setCarteGriseVersoStatus('');
                              }
                            }}
                            className="px-2 py-1 text-red-600 hover:bg-red-50 rounded font-bold"
                          >
                            Supprimer
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        <div className="rounded-lg border border-dashed border-slate-300 aspect-[16/10] flex flex-col items-center justify-center p-3 text-center text-slate-400 bg-slate-50">
                          <FileText className="w-6 h-6 mb-1 text-slate-300" />
                          <span className="text-[10px] font-medium">Photo Verso Carte Grise</span>
                        </div>
                        <div className="grid grid-cols-2 gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleStartCamera('carte_grise_verso', 'environment')}
                            className="py-1.5 px-2 bg-emerald-700 hover:bg-emerald-800 text-white rounded-lg text-xs font-bold flex items-center justify-center space-x-1"
                          >
                            <Camera className="w-3.5 h-3.5" />
                            <span>Verso</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => carteGriseVersoFileInputRef.current?.click()}
                            className="py-1.5 px-2 bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 rounded-lg text-xs font-bold flex items-center justify-center space-x-1"
                          >
                            <Upload className="w-3.5 h-3.5 text-slate-500" />
                            <span>Fichier</span>
                          </button>
                        </div>
                      </div>
                    )}
                    <input
                      ref={carteGriseVersoFileInputRef}
                      type="file"
                      accept="image/jpeg,image/png,application/pdf"
                      onChange={handleCarteGriseVersoFileChange}
                      className="hidden"
                    />
                    <input
                      ref={mobileCameraCarteGriseVersoRef}
                      type="file"
                      accept="image/jpeg,image/png"
                      capture="environment"
                      onChange={handleCarteGriseVersoFileChange}
                      className="hidden"
                    />
                  </div>

                  {/* Photo Véhicule */}
                  <div className="bg-white p-3 rounded-xl border border-slate-200 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-slate-700">Photo Véhicule (Vue Avant) *</span>
                      {photoVehiculeBase64 && (
                        <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded">
                          ✓ Capturé
                        </span>
                      )}
                    </div>

                    {photoVehiculeBase64 ? (
                      <div className="space-y-2">
                        <div className="relative rounded-lg overflow-hidden border border-slate-200 aspect-[16/10] bg-slate-100">
                          <img
                            src={photoVehiculeBase64}
                            alt="Aperçu Photo Véhicule"
                            className="w-full h-full object-cover"
                          />
                        </div>
                        <div className="flex items-center justify-between gap-1 text-[11px]">
                          <button
                            type="button"
                            onClick={() => handleStartCamera('photo_vehicule', 'environment')}
                            className="px-2 py-1 bg-amber-100 hover:bg-amber-200 text-amber-900 rounded font-bold flex items-center space-x-1"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>Reprendre</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => photoVehiculeFileInputRef.current?.click()}
                            className="px-2 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded font-bold"
                          >
                            Remplacer
                          </button>
                          <button
                            type="button"
                            onClick={() => setPhotoVehiculeBase64(null)}
                            className="px-2 py-1 text-red-600 hover:bg-red-50 rounded font-bold"
                          >
                            Supprimer
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        <div className="rounded-lg border border-dashed border-slate-300 aspect-[16/10] flex flex-col items-center justify-center p-3 text-center text-slate-400 bg-slate-50">
                          <Camera className="w-6 h-6 mb-1 text-slate-300" />
                          <span className="text-[10px] font-medium">Photo du Véhicule</span>
                        </div>
                        <div className="grid grid-cols-2 gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleStartCamera('photo_vehicule', 'environment')}
                            className="py-1.5 px-2 bg-emerald-700 hover:bg-emerald-800 text-white rounded-lg text-xs font-bold flex items-center justify-center space-x-1"
                          >
                            <Camera className="w-3.5 h-3.5" />
                            <span>Photo Auto</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => photoVehiculeFileInputRef.current?.click()}
                            className="py-1.5 px-2 bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 rounded-lg text-xs font-bold flex items-center justify-center space-x-1"
                          >
                            <Upload className="w-3.5 h-3.5 text-slate-500" />
                            <span>Fichier</span>
                          </button>
                        </div>
                      </div>
                    )}
                    <input
                      ref={photoVehiculeFileInputRef}
                      type="file"
                      accept="image/jpeg,image/png,application/pdf"
                      onChange={handlePhotoVehiculeFileChange}
                      className="hidden"
                    />
                    <input
                      ref={mobileCameraPhotoVehiculeRef}
                      type="file"
                      accept="image/jpeg,image/png"
                      capture="environment"
                      onChange={handlePhotoVehiculeFileChange}
                      className="hidden"
                    />
                  </div>
                </div>
              </div>

              <button
                type="submit"
                disabled={isSubmitting}
                className="w-full py-3 px-4 bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white font-bold rounded-lg shadow-md transition-all flex items-center justify-center space-x-2 text-sm"
              >
                <FileCheck className="w-4 h-4" />
                <span>
                  {isSubmitting
                    ? 'Enregistrement dans PostgreSQL en cours...'
                    : 'Enregistrer le Véhicule'}
                </span>
              </button>
            </form>
          )}
        </div>

        {/* Right Column: Live PostgreSQL Records Table */}
        <div className="lg:col-span-7 bg-white rounded-xl shadow-sm border border-slate-200 flex flex-col">
          <div className="p-5 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <h3 className="font-extrabold text-slate-800 text-base">
                {activeTab === 'drivers'
                  ? 'Répertoire des Conducteurs Enregistrés (PostgreSQL)'
                  : activeTab === 'vehicles'
                  ? 'Répertoire du Parc Véhicules Enregistré (PostgreSQL)'
                  : 'Répertoire des Propriétaires Enregistrés (PostgreSQL)'}
              </h3>
              <p className="text-xs text-slate-500">
                {activeTab === 'drivers'
                  ? `${filteredDrivers.length} affiché(s) sur ${driversPagination.total || filteredDrivers.length} dossier(s) conducteur en base centrale`
                  : activeTab === 'vehicles'
                  ? `${filteredVehicles.length} affiché(s) sur ${vehiclesPagination.total || filteredVehicles.length} dossier(s) véhicule en base centrale`
                  : `${filteredOwners.length} affiché(s) sur ${owners.length} propriétaire(s) en base centrale`}
              </p>
            </div>

            <div className="flex flex-col sm:flex-row flex-wrap items-stretch sm:items-center gap-2">
              {onOpenValidationQueue && (
                <button
                  type="button"
                  onClick={onOpenValidationQueue}
                  className="inline-flex items-center justify-center space-x-1.5 px-3 py-1.5 bg-blue-50 hover:bg-blue-100 text-blue-800 border border-blue-200 rounded-lg text-xs font-bold transition-colors cursor-pointer"
                  title="Ouvrir l'espace dédié Dossiers de validation"
                >
                  <Shield className="w-3.5 h-3.5 text-blue-600" />
                  <span>Dossiers de validation</span>
                </button>
              )}
              <div className="relative flex-1 sm:flex-initial">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Rechercher NIN, Nom, Plaque..."
                  className="pl-9 pr-3 py-1.5 border border-slate-300 rounded-lg text-xs focus:ring-2 focus:ring-emerald-600 focus:outline-none w-full sm:w-44"
                />
              </div>

              <select
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value);
                  setDriversPage(1);
                  setVehiclesPage(1);
                }}
                aria-label="Filtrer par statut"
                className="px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs font-semibold focus:outline-none w-full sm:w-auto"
              >
                <option value="ALL">Tous statuts</option>
                <option value="EN_ATTENTE_VALIDATION">En attente validation</option>
                <option value="ACTIF">Actif / Validé</option>
                <option value="BROUILLON">À corriger / Brouillon</option>
                <option value="REJETE">Rejeté / Suspendu</option>
              </select>

              {isCommuneLocked ? (
                <span className="px-2.5 py-1.5 border border-emerald-200 bg-emerald-50 text-emerald-800 rounded-lg text-xs font-bold flex items-center justify-center space-x-1">
                  <Lock className="w-3 h-3" />
                  <span>{lockedCommune}</span>
                </span>
              ) : (
                <select
                  value={communeFilter}
                  onChange={(e) => {
                    setCommuneFilter(e.target.value);
                    setDriversPage(1);
                    setVehiclesPage(1);
                  }}
                  aria-label="Filtrer par commune"
                  className="px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs font-semibold focus:outline-none w-full sm:w-auto"
                >
                  <option value="ALL">Toutes Communes</option>
                  {CONAKRY_COMMUNES.map((comm) => (
                    <option key={comm} value={comm}>
                      {comm}
                    </option>
                  ))}
                </select>
              )}

              {isITRole && (
                <select
                  value={archiveFilter}
                  onChange={(e) => {
                    setArchiveFilter(e.target.value as 'ACTIVE' | 'ARCHIVED' | 'ALL');
                    setDriversPage(1);
                    setVehiclesPage(1);
                  }}
                  aria-label="Filtre archivage IT"
                  className="px-2.5 py-1.5 border border-indigo-300 bg-indigo-50/70 text-indigo-900 rounded-lg text-xs font-bold focus:outline-none w-full sm:w-auto"
                >
                  <option value="ACTIVE">Actifs uniquement</option>
                  <option value="ARCHIVED">Archivés uniquement</option>
                  <option value="ALL">Tous (Actifs + Archivés)</option>
                </select>
              )}
            </div>
          </div>

          <div className="flex-1">
            {isLoading ? (
              <div className="p-10 text-center text-slate-500 text-sm">
                Chargement des dossiers depuis PostgreSQL...
              </div>
            ) : activeTab === 'drivers' ? (
              filteredDrivers.length === 0 ? (
                <div className="p-10 text-center text-slate-500 text-sm">
                  Aucun conducteur trouvé. Utilisez le formulaire à gauche pour enregistrer un conducteur.
                </div>
              ) : (
                <>
                  {/* Mobile Card List for Drivers (< sm screens) */}
                  <div className="sm:hidden divide-y divide-slate-100">
                    {filteredDrivers.map((d) => {
                      const docs = d.person?.documents || d.documents || [];
                      const hasPhoto = docs.some((doc) => doc.category === 'PHOTO_PORTRAIT');
                      return (
                        <div key={d.id} className="p-4 space-y-2.5 hover:bg-slate-50 transition-colors">
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex items-center space-x-2.5 min-w-0">
                              <div
                                className={`w-9 h-9 rounded-full shrink-0 flex items-center justify-center text-xs font-extrabold ${
                                  hasPhoto
                                    ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                                    : 'bg-slate-100 text-slate-600'
                                }`}
                              >
                                {d.person?.firstName?.[0] || 'C'}
                                {d.person?.lastName?.[0] || ''}
                              </div>
                              <div className="min-w-0">
                                <div className="font-bold text-slate-900 text-sm truncate">
                                  {d.person?.firstName} {d.person?.lastName}
                                </div>
                                <div className="text-xs text-slate-400 font-mono truncate">
                                  NIN: {d.person?.nin} • {d.person?.commune?.name || 'Conakry'}
                                </div>
                              </div>
                            </div>
                            <div className="shrink-0">{renderStatusBadge(d.status, d.rejectionReason)}</div>
                          </div>

                          <div className="grid grid-cols-2 gap-2 text-xs bg-slate-50 p-2.5 rounded-lg border border-slate-100">
                            <div>
                              <span className="text-slate-400 font-bold block text-[10px] uppercase">Permis</span>
                              <span className="font-mono font-bold text-slate-800">{d.drivingLicenseNumber}</span>
                              <span className="ml-1 text-[10px] bg-slate-200 text-slate-700 px-1 py-0.5 rounded font-bold">
                                Cat. {d.licenseCategory}
                              </span>
                            </div>
                            <div>
                              <span className="text-slate-400 font-bold block text-[10px] uppercase">Téléphone</span>
                              <span className="font-bold text-slate-800">{d.person?.phoneNumber}</span>
                            </div>
                          </div>

                          {d.emergencyContactPhone && (
                            <div className="text-[11px] font-semibold text-amber-800 flex items-center">
                              <PhoneCall className="w-3 h-3 mr-1 text-amber-600 shrink-0" />
                              <span className="truncate">Urg: {d.emergencyContactPhone} ({d.emergencyContactName || 'Urgence'})</span>
                            </div>
                          )}

                          <button
                            type="button"
                            onClick={() => handleOpenDriverDetails(d)}
                            className="w-full min-h-[40px] flex items-center justify-center space-x-1.5 text-xs font-bold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 py-2 rounded-lg border border-emerald-200 transition-colors"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>Consulter la Fiche Conducteur</span>
                          </button>
                        </div>
                      );
                    })}
                  </div>

                  {/* Desktop / Tablet Table (>= sm screens) */}
                  <div className="hidden sm:block overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="bg-slate-50 text-slate-500 text-[11px] font-bold uppercase border-b border-slate-200">
                          <th className="py-3 px-4">Conducteur / NIN</th>
                          <th className="py-3 px-4">Permis</th>
                          <th className="py-3 px-4">Tél. Principal & Urgence</th>
                          <th className="py-3 px-4">Statut</th>
                          <th className="py-3 px-4 text-right">Dossier</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 text-sm">
                        {filteredDrivers.map((d) => {
                          const docs = d.person?.documents || d.documents || [];
                          const hasPhoto = docs.some((doc) => doc.category === 'PHOTO_PORTRAIT');
                          return (
                            <tr key={d.id} className="hover:bg-slate-50/80 transition-colors">
                              <td className="py-3.5 px-4">
                                <div className="flex items-center space-x-2.5">
                                  <div
                                    className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-extrabold ${
                                      hasPhoto
                                        ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                                        : 'bg-slate-100 text-slate-600'
                                    }`}
                                    title={hasPhoto ? 'Photo portrait enregistrée' : 'Aucune photo'}
                                  >
                                    {d.person?.firstName?.[0] || 'C'}
                                    {d.person?.lastName?.[0] || ''}
                                  </div>
                                  <div>
                                    <div className="font-bold text-slate-800">
                                      {d.person?.firstName} {d.person?.lastName}
                                    </div>
                                    <div className="text-xs text-slate-400 font-mono">
                                      NIN: {d.person?.nin} • {d.person?.commune?.name || 'Conakry'}
                                    </div>
                                  </div>
                                </div>
                              </td>
                              <td className="py-3.5 px-4">
                                <div className="font-mono text-xs font-bold text-slate-700">
                                  {d.drivingLicenseNumber}
                                </div>
                                <span className="inline-block mt-0.5 px-1.5 py-0.5 bg-slate-100 text-slate-700 rounded text-[10px] font-extrabold">
                                  Cat. {d.licenseCategory}
                                </span>
                                {d.union && (
                                  <span className="ml-1.5 inline-block mt-0.5 px-1.5 py-0.5 bg-emerald-100 text-emerald-800 border border-emerald-300 rounded text-[10px] font-extrabold font-mono" title={d.union.name}>
                                    {d.union.code}
                                  </span>
                                )}
                              </td>
                              <td className="py-3.5 px-4">
                                <div className="text-xs font-bold text-slate-800">
                                  Tél: {d.person?.phoneNumber}
                                </div>
                                {d.emergencyContactPhone ? (
                                  <div className="text-[11px] font-semibold text-amber-800 mt-0.5 flex items-center">
                                    <PhoneCall className="w-3 h-3 mr-1 text-amber-600 shrink-0" />
                                    <span>
                                      Urg: {d.emergencyContactPhone}
                                      {d.emergencyContactName ? ` (${d.emergencyContactName})` : ''}
                                    </span>
                                  </div>
                                ) : (
                                  <div className="text-[11px] text-slate-400 italic">
                                    Urgence: Non renseigné
                                  </div>
                                )}
                              </td>
                              <td className="py-3.5 px-4">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {renderStatusBadge(d.status, d.rejectionReason)}
                                  {d.isArchived && (
                                    <span className="px-2 py-0.5 bg-slate-200 text-slate-700 text-[10px] font-bold rounded-full">
                                      ARCHIVÉ
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="py-3.5 px-4 text-right space-x-1.5 whitespace-nowrap">
                                <button
                                  type="button"
                                  onClick={() => handleOpenDriverDetails(d)}
                                  className="inline-flex items-center text-xs font-bold text-emerald-700 hover:text-emerald-900 bg-emerald-50 hover:bg-emerald-100 px-2.5 py-1.5 rounded-lg transition-colors"
                                >
                                  <Eye className="w-3.5 h-3.5 mr-1" />
                                  Consulter
                                </button>
                                {canEditRecords && (
                                  <button
                                    type="button"
                                    onClick={() => handleOpenEditDriverModal(d)}
                                    className="inline-flex items-center text-xs font-bold text-slate-700 hover:text-slate-900 bg-slate-100 hover:bg-slate-200 px-2.5 py-1.5 rounded-lg transition-colors"
                                    title="Corriger les données du conducteur"
                                  >
                                    <Edit3 className="w-3.5 h-3.5 mr-1" />
                                    Corriger
                                  </button>
                                )}
                                {(canArchiveRecords || canDeleteRecords) && (
                                  <>
                                    {!d.isArchived && canArchiveRecords && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setLifecycleTarget({
                                            entityType: 'driver',
                                            entityId: d.id,
                                            entityLabel: `${d.person?.firstName || ''} ${d.person?.lastName || ''}`.trim() || d.id,
                                            entitySubtitle: `NIN: ${d.person?.nin || '—'} • Permis: ${d.drivingLicenseNumber || '—'}`,
                                            initialMode: 'archive',
                                          })
                                        }
                                        className="inline-flex items-center text-xs font-bold text-amber-800 hover:text-amber-950 bg-amber-50 hover:bg-amber-100 px-2 py-1.5 rounded-lg transition-colors"
                                        title="Archiver ce conducteur"
                                      >
                                        <Archive className="w-3.5 h-3.5" />
                                      </button>
                                    )}
                                    {d.isArchived && canArchiveRecords && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setLifecycleTarget({
                                            entityType: 'driver',
                                            entityId: d.id,
                                            entityLabel: `${d.person?.firstName || ''} ${d.person?.lastName || ''}`.trim() || d.id,
                                            entitySubtitle: `NIN: ${d.person?.nin || '—'}`,
                                            initialMode: 'restore',
                                          })
                                        }
                                        className="inline-flex items-center text-xs font-bold text-emerald-800 hover:text-emerald-950 bg-emerald-50 hover:bg-emerald-100 px-2 py-1.5 rounded-lg transition-colors"
                                        title="Restaurer ce conducteur"
                                      >
                                        <RotateCcw className="w-3.5 h-3.5" />
                                      </button>
                                    )}
                                    {canDeleteRecords && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setLifecycleTarget({
                                            entityType: 'driver',
                                            entityId: d.id,
                                            entityLabel: `${d.person?.firstName || ''} ${d.person?.lastName || ''}`.trim() || d.id,
                                            entitySubtitle: `NIN: ${d.person?.nin || '—'}`,
                                            initialMode: 'delete',
                                          })
                                        }
                                        className="inline-flex items-center text-xs font-bold text-rose-700 hover:text-rose-950 bg-rose-50 hover:bg-rose-100 px-2 py-1.5 rounded-lg transition-colors"
                                        title="Supprimer définitivement ce conducteur"
                                      >
                                        <Trash2 className="w-3.5 h-3.5" />
                                      </button>
                                    )}
                                  </>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </>
              )
            ) : activeTab === 'vehicles' ? (
              filteredVehicles.length === 0 ? (
                <div className="p-10 text-center text-slate-500 text-sm">
                  Aucun véhicule trouvé. Utilisez le formulaire à gauche pour enregistrer un véhicule.
                </div>
              ) : (
              <>
                {/* Mobile Card List for Vehicles (< sm screens) */}
                <div className="sm:hidden divide-y divide-slate-100">
                  {filteredVehicles.map((v) => {
                    const activeDriver = v.assignments?.[0]?.driver;
                    return (
                      <div key={v.id} className="p-4 space-y-2.5 hover:bg-slate-50 transition-colors">
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="font-mono font-extrabold text-slate-900 bg-amber-100 border border-amber-300 px-2 py-0.5 rounded inline-block text-xs">
                              {v.plateNumber}
                            </div>
                            <div className="font-bold text-slate-800 text-sm mt-1">
                              {v.make} {v.model} {v.year ? `(${v.year})` : ''}
                            </div>
                          </div>
                          <div className="shrink-0">{renderStatusBadge(v.status, v.rejectionReason)}</div>
                        </div>

                        <div className="flex flex-wrap gap-1 text-[10px]">
                          {v.atrNumber ? (
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded font-mono font-bold bg-amber-50 text-amber-900 border border-amber-300">
                              ATR: {v.atrNumber}
                            </span>
                          ) : (
                            <span className="text-slate-400 italic">Sans ATR</span>
                          )}
                          {v.aotucLicenseNumber && (
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded font-mono font-bold bg-emerald-50 text-emerald-900 border border-emerald-300">
                              LIC: {v.aotucLicenseNumber}
                            </span>
                          )}
                          <span className="bg-slate-100 text-slate-700 px-1.5 py-0.5 rounded font-medium">
                            {VEHICLE_TYPE_LABELS[v.vehicleType] || v.vehicleType}
                          </span>
                        </div>

                        <div className="text-xs text-slate-600 bg-slate-50 p-2.5 rounded-lg border border-slate-100 space-y-1">
                          <div>
                            <span className="text-slate-400 font-bold">Propriétaire: </span>
                            <span className="font-semibold text-slate-800">
                              {v.owner?.person?.firstName} {v.owner?.person?.lastName}
                            </span>
                          </div>
                          {activeDriver && (
                            <div className="text-emerald-700 flex items-center">
                              <UserCheck className="w-3 h-3 mr-1" />
                              <span>Chauffeur: {activeDriver.person?.firstName} {activeDriver.person?.lastName}</span>
                            </div>
                          )}
                          <div className="text-slate-500 flex items-center">
                            <MapPin className="w-3 h-3 mr-1 text-slate-400" />
                            <span>Commune: {v.owner?.person?.commune?.name || 'Conakry'}</span>
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => handleOpenVehicleDetails(v)}
                          className="w-full min-h-[40px] flex items-center justify-center space-x-1.5 text-xs font-bold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 py-2 rounded-lg border border-emerald-200 transition-colors"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>Consulter la Fiche Véhicule</span>
                        </button>
                      </div>
                    );
                  })}
                </div>

                {/* Desktop / Tablet Table (>= sm screens) */}
                <div className="hidden sm:block overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="bg-slate-50 text-slate-500 text-[11px] font-bold uppercase border-b border-slate-200">
                        <th className="py-3 px-4">Plaque / Châssis / Identifiants</th>
                        <th className="py-3 px-4">Véhicule / Type</th>
                        <th className="py-3 px-4">Propriétaire & Chauffeur</th>
                        <th className="py-3 px-4">Statut</th>
                        <th className="py-3 px-4 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 text-sm">
                      {filteredVehicles.map((v) => {
                        const activeDriver = v.assignments?.[0]?.driver;
                        return (
                          <tr key={v.id} className="hover:bg-slate-50/80 transition-colors">
                            <td className="py-3.5 px-4">
                              <div className="font-mono font-extrabold text-slate-900 bg-amber-100 border border-amber-300 px-2 py-0.5 rounded inline-block text-xs">
                                {v.plateNumber}
                              </div>
                              <div className="text-[11px] text-slate-400 font-mono mt-0.5">
                                VIN: {v.chassisVin} • CG: {v.registrationCardNumber}
                              </div>
                              <div className="flex flex-wrap gap-1 mt-1">
                                {v.atrNumber ? (
                                  <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-amber-50 text-amber-900 border border-amber-300" title="Numéro officiel d'autorisation du transporteur en Guinée">
                                    ATR: {v.atrNumber}
                                  </span>
                                ) : (
                                  <span className="text-[10px] text-slate-400 italic">Sans ATR</span>
                                )}
                                {v.aotucLicenseNumber && (
                                  <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-emerald-50 text-emerald-900 border border-emerald-300" title="Numéro de licence d'exploitation AOTUC">
                                    LIC: {v.aotucLicenseNumber}
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="py-3.5 px-4">
                              <div className="font-bold text-slate-800 text-xs">
                                {v.make} {v.model} {v.year ? `(${v.year})` : ''}
                              </div>
                              <div className="text-xs text-slate-500">
                                {VEHICLE_TYPE_LABELS[v.vehicleType] || v.vehicleType}
                                {v.seatingCapacity ? ` • ${v.seatingCapacity} places` : ''}
                              </div>
                            </td>
                            <td className="py-3.5 px-4">
                              <div className="text-xs font-bold text-slate-800">
                                Prop: {v.owner?.person?.firstName} {v.owner?.person?.lastName}
                                {v.owner?.businessName ? ` (${v.owner.businessName})` : ''}
                              </div>
                              {activeDriver && (
                                <div className="text-[11px] text-emerald-700 font-semibold mt-0.5 flex items-center">
                                  <UserCheck className="w-3 h-3 mr-1" />
                                  Chauffeur: {activeDriver.person?.firstName}{' '}
                                  {activeDriver.person?.lastName}
                                </div>
                              )}
                              <div className="text-[11px] text-slate-500 flex items-center mt-0.5">
                                <MapPin className="w-3 h-3 mr-1 text-slate-400" />
                                {v.owner?.person?.commune?.name || 'Conakry'}
                              </div>
                            </td>
                            <td className="py-3.5 px-4">
                              <div className="flex flex-wrap items-center gap-1.5">
                                {renderStatusBadge(v.status, v.rejectionReason)}
                                {v.isArchived && (
                                  <span className="px-2 py-0.5 bg-slate-200 text-slate-700 text-[10px] font-bold rounded-full">
                                    ARCHIVÉ
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="py-3.5 px-4 text-right space-x-1.5 whitespace-nowrap">
                              <button
                                type="button"
                                onClick={() => handleOpenVehicleDetails(v)}
                                className="inline-flex items-center text-xs font-bold text-emerald-700 hover:text-emerald-900 bg-emerald-50 hover:bg-emerald-100 px-2.5 py-1.5 rounded-lg transition-colors"
                              >
                                <Eye className="w-3.5 h-3.5 mr-1" />
                                Consulter
                              </button>
                              {canEditRecords && (
                                <button
                                  type="button"
                                  onClick={() => handleOpenEditVehicleModal(v)}
                                  className="inline-flex items-center text-xs font-bold text-slate-700 hover:text-slate-900 bg-slate-100 hover:bg-slate-200 px-2.5 py-1.5 rounded-lg transition-colors"
                                  title="Corriger les données du véhicule"
                                >
                                  <Edit3 className="w-3.5 h-3.5 mr-1" />
                                  Corriger
                                </button>
                              )}
                              {(canArchiveRecords || canDeleteRecords) && (
                                <>
                                  {!v.isArchived && canArchiveRecords && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setLifecycleTarget({
                                          entityType: 'vehicle',
                                          entityId: v.id,
                                          entityLabel: `${v.plateNumber} (${v.make} ${v.model})`.trim(),
                                          entitySubtitle: `VIN: ${v.chassisVin || '—'}`,
                                          initialMode: 'archive',
                                        })
                                      }
                                      className="inline-flex items-center text-xs font-bold text-amber-800 hover:text-amber-950 bg-amber-50 hover:bg-amber-100 px-2 py-1.5 rounded-lg transition-colors"
                                      title="Archiver ce véhicule"
                                    >
                                      <Archive className="w-3.5 h-3.5" />
                                    </button>
                                  )}
                                  {v.isArchived && canArchiveRecords && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setLifecycleTarget({
                                          entityType: 'vehicle',
                                          entityId: v.id,
                                          entityLabel: `${v.plateNumber} (${v.make} ${v.model})`.trim(),
                                          entitySubtitle: `VIN: ${v.chassisVin || '—'}`,
                                          initialMode: 'restore',
                                        })
                                      }
                                      className="inline-flex items-center text-xs font-bold text-emerald-800 hover:text-emerald-950 bg-emerald-50 hover:bg-emerald-100 px-2 py-1.5 rounded-lg transition-colors"
                                      title="Restaurer ce véhicule"
                                    >
                                      <RotateCcw className="w-3.5 h-3.5" />
                                    </button>
                                  )}
                                  {canDeleteRecords && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setLifecycleTarget({
                                          entityType: 'vehicle',
                                          entityId: v.id,
                                          entityLabel: `${v.plateNumber} (${v.make} ${v.model})`.trim(),
                                          entitySubtitle: `VIN: ${v.chassisVin || '—'}`,
                                          initialMode: 'delete',
                                        })
                                      }
                                      className="inline-flex items-center text-xs font-bold text-rose-700 hover:text-rose-950 bg-rose-50 hover:bg-rose-100 px-2 py-1.5 rounded-lg transition-colors"
                                      title="Supprimer définitivement ce véhicule"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  )}
                                </>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </>
              )
            ) : filteredOwners.length === 0 ? (
              <div className="p-10 text-center text-slate-500 text-sm">
                Aucun propriétaire trouvé.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-50 text-slate-500 text-[11px] font-bold uppercase border-b border-slate-200">
                      <th className="py-3 px-4">Propriétaire / Raison sociale</th>
                      <th className="py-3 px-4">Type &amp; NIF</th>
                      <th className="py-3 px-4">Contact &amp; Commune</th>
                      <th className="py-3 px-4">État</th>
                      <th className="py-3 px-4 text-right">Actions IT</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 text-sm">
                    {filteredOwners.map((o) => {
                      const label = o.businessName
                        ? `${o.businessName} (${o.person?.firstName || ''} ${o.person?.lastName || ''})`.trim()
                        : `${o.person?.firstName || ''} ${o.person?.lastName || ''}`.trim() || o.id;
                      return (
                        <tr key={o.id} className="hover:bg-slate-50/80 transition-colors">
                          <td className="py-3.5 px-4">
                            <div className="font-bold text-slate-900">{label}</div>
                            <div className="text-xs text-slate-500 font-mono">NIN: {o.person?.nin || '—'}</div>
                          </td>
                          <td className="py-3.5 px-4 text-xs">
                            <span className="px-2 py-0.5 bg-slate-100 text-slate-700 font-bold rounded">
                              {o.ownerType}
                            </span>
                            {o.taxNumber && <div className="text-slate-500 font-mono mt-1">NIF: {o.taxNumber}</div>}
                          </td>
                          <td className="py-3.5 px-4 text-xs">
                            <div className="font-semibold text-slate-800">{o.person?.phoneNumber || '—'}</div>
                            <div className="text-slate-500">{o.person?.commune?.name || 'Conakry'}</div>
                          </td>
                          <td className="py-3.5 px-4">
                            {o.isArchived ? (
                              <span className="px-2.5 py-1 bg-slate-200 text-slate-700 text-xs font-bold rounded-full">
                                ARCHIVÉ
                              </span>
                            ) : (
                              <span className="px-2.5 py-1 bg-emerald-100 text-emerald-800 text-xs font-bold rounded-full">
                                ACTIF
                              </span>
                            )}
                          </td>
                          <td className="py-3.5 px-4 text-right space-x-1.5 whitespace-nowrap">
                            {(canArchiveRecords || canDeleteRecords) ? (
                              <>
                                {!o.isArchived && canArchiveRecords && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setLifecycleTarget({
                                        entityType: 'owner',
                                        entityId: o.id,
                                        entityLabel: label,
                                        entitySubtitle: `NIN: ${o.person?.nin || '—'} • Type: ${o.ownerType}`,
                                        initialMode: 'archive',
                                      })
                                    }
                                    className="inline-flex items-center text-xs font-bold text-amber-800 hover:text-amber-950 bg-amber-50 hover:bg-amber-100 px-2.5 py-1.5 rounded-lg transition-colors"
                                  >
                                    <Archive className="w-3.5 h-3.5 mr-1" />
                                    Archiver
                                  </button>
                                )}
                                {o.isArchived && canArchiveRecords && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setLifecycleTarget({
                                        entityType: 'owner',
                                        entityId: o.id,
                                        entityLabel: label,
                                        entitySubtitle: `NIN: ${o.person?.nin || '—'}`,
                                        initialMode: 'restore',
                                      })
                                    }
                                    className="inline-flex items-center text-xs font-bold text-emerald-800 hover:text-emerald-950 bg-emerald-50 hover:bg-emerald-100 px-2.5 py-1.5 rounded-lg transition-colors"
                                  >
                                    <RotateCcw className="w-3.5 h-3.5 mr-1" />
                                    Restaurer
                                  </button>
                                )}
                                {canDeleteRecords && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setLifecycleTarget({
                                        entityType: 'owner',
                                        entityId: o.id,
                                        entityLabel: label,
                                        entitySubtitle: `NIN: ${o.person?.nin || '—'}`,
                                        initialMode: 'delete',
                                      })
                                    }
                                    className="inline-flex items-center text-xs font-bold text-rose-700 hover:text-rose-950 bg-rose-50 hover:bg-rose-100 px-2.5 py-1.5 rounded-lg transition-colors"
                                  >
                                    <Trash2 className="w-3.5 h-3.5 mr-1" />
                                    Supprimer définitivement
                                  </button>
                                )}
                              </>
                            ) : (
                              <span className="text-xs text-slate-400 italic">Lecture seule</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {/* Pagination Footer */}
            {!isLoading && (
              <div className="px-4 py-3 border-t border-slate-200 bg-slate-50 flex items-center justify-between text-xs">
                {activeTab === 'drivers' ? (
                  <>
                    <span className="text-slate-600 font-medium">
                      Page <strong>{driversPagination.page}</strong> / <strong>{driversPagination.totalPages}</strong> ({driversPagination.total} conducteur{driversPagination.total > 1 ? 's' : ''})
                    </span>
                    <div className="flex items-center space-x-1.5">
                      <button
                        type="button"
                        disabled={driversPagination.page <= 1}
                        onClick={() => setDriversPage((p) => Math.max(1, p - 1))}
                        className="p-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-40"
                        title="Page précédente"
                      >
                        <ChevronLeft className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        disabled={driversPagination.page >= driversPagination.totalPages}
                        onClick={() => setDriversPage((p) => Math.min(driversPagination.totalPages, p + 1))}
                        className="p-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-40"
                        title="Page suivante"
                      >
                        <ChevronRight className="w-4 h-4" />
                      </button>
                    </div>
                  </>
                ) : activeTab === 'vehicles' ? (
                  <>
                    <span className="text-slate-600 font-medium">
                      Page <strong>{vehiclesPagination.page}</strong> / <strong>{vehiclesPagination.totalPages}</strong> ({vehiclesPagination.total} véhicule{vehiclesPagination.total > 1 ? 's' : ''})
                    </span>
                    <div className="flex items-center space-x-1.5">
                      <button
                        type="button"
                        disabled={vehiclesPagination.page <= 1}
                        onClick={() => setVehiclesPage((p) => Math.max(1, p - 1))}
                        className="p-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-40"
                        title="Page précédente"
                      >
                        <ChevronLeft className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        disabled={vehiclesPagination.page >= vehiclesPagination.totalPages}
                        onClick={() => setVehiclesPage((p) => Math.min(vehiclesPagination.totalPages, p + 1))}
                        className="p-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-40"
                        title="Page suivante"
                      >
                        <ChevronRight className="w-4 h-4" />
                      </button>
                    </div>
                  </>
                ) : (
                  <span className="text-slate-600 font-medium">
                    <strong>{filteredOwners.length}</strong> propriétaire{filteredOwners.length > 1 ? 's' : ''} affiché{filteredOwners.length > 1 ? 's' : ''}
                  </span>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Driver Details / Profile Modal (Shows Photograph & Emergency Contact Information) */}
      {selectedDriver && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-lg w-full overflow-hidden max-h-[90vh] flex flex-col">
            <div className="bg-slate-900 text-white px-4 sm:px-6 py-3.5 sm:py-4 flex items-center justify-between shrink-0">
              <div className="min-w-0 pr-2">
                <span className="text-[10px] font-extrabold uppercase tracking-wider text-amber-400 block truncate">
                  Fiche Officielle Conducteur • PostgreSQL
                </span>
                <h4 className="text-sm sm:text-base font-extrabold truncate">
                  {selectedDriver.person?.firstName} {selectedDriver.person?.lastName}
                </h4>
              </div>
              <button
                type="button"
                onClick={handleCloseDriverDetails}
                className="p-2 min-w-[40px] min-h-[40px] flex items-center justify-center rounded-lg bg-white/10 hover:bg-white/20 text-white shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 sm:p-6 space-y-4 sm:space-y-5 overflow-y-auto flex-1">
              {/* Rejection / Correction Reason Alert */}
              {selectedDriver.rejectionReason && (
                <div className="p-3.5 sm:p-4 rounded-xl bg-rose-50 border border-rose-200 space-y-1.5">
                  <div className="flex items-center space-x-2 text-rose-900 font-bold text-xs uppercase tracking-wide">
                    <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
                    <span>Remarque du Chef des Agents (Instruction)</span>
                  </div>
                  <div className="p-2.5 bg-white rounded-lg border border-rose-100 text-xs text-rose-950 font-medium italic">
                    « {selectedDriver.rejectionReason} »
                  </div>
                  <div className="text-[11px] text-rose-700 flex justify-between items-center pt-0.5">
                    <span>
                      Notifié par : <strong>{selectedDriver.rejectionReviewer || 'Chef des Agents'}</strong>
                    </span>
                    {selectedDriver.rejectionDate && (
                      <span>{new Date(selectedDriver.rejectionDate).toLocaleString('fr-FR')}</span>
                    )}
                  </div>
                </div>
              )}

              {/* Top Profile Row with Photograph */}
              <div className="flex items-center space-x-3 sm:space-x-4">
                {selectedDriverPhotoUrl ? (
                  <img
                    src={selectedDriverPhotoUrl}
                    alt="Portrait officiel du conducteur"
                    className="w-20 h-20 sm:w-24 sm:h-24 rounded-xl object-cover border-2 border-emerald-500 shadow-sm shrink-0"
                  />
                ) : (
                  <div className="w-20 h-20 sm:w-24 sm:h-24 rounded-xl bg-slate-100 border border-slate-300 flex flex-col items-center justify-center text-slate-500 shrink-0">
                    <Camera className="w-6 h-6 mb-1 text-slate-400" />
                    <span className="text-[10px] font-bold">Sans photo</span>
                  </div>
                )}

                <div className="space-y-1 sm:space-y-1.5 min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {renderStatusBadge(selectedDriver.status, selectedDriver.rejectionReason)}
                    {selectedDriver.validationRequest?.requestNumber && (
                      <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded bg-blue-50 text-blue-800 border border-blue-200">
                        {selectedDriver.validationRequest.requestNumber}
                      </span>
                    )}
                  </div>
                  <div className="text-xs font-mono text-slate-600 truncate">
                    <strong>ID Base :</strong> {selectedDriver.id}
                  </div>
                  <div className="text-xs font-mono text-slate-700 truncate">
                    <strong>NIN :</strong> {selectedDriver.person?.nin}
                  </div>
                  <div className="text-xs text-slate-600 truncate">
                    <strong>Commune :</strong>{' '}
                    {selectedDriver.person?.commune?.name || 'Conakry'}
                  </div>
                </div>
              </div>

              {/* Primary Phone vs Emergency Contact Comparison */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200">
                  <span className="text-[10px] font-extrabold uppercase text-slate-500 block">
                    Téléphone Principal (Chauffeur)
                  </span>
                  <p className="text-sm font-extrabold text-slate-900 mt-1 font-mono">
                    {selectedDriver.person?.phoneNumber}
                  </p>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    Ligne directe du conducteur
                  </p>
                </div>

                <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200">
                  <span className="text-[10px] font-extrabold uppercase text-amber-800 flex items-center">
                    <PhoneCall className="w-3 h-3 mr-1 text-amber-700" />
                    Contact en Cas d'Urgence
                  </span>
                  {selectedDriver.emergencyContactPhone ? (
                    <>
                      <p className="text-sm font-extrabold text-amber-950 mt-1 font-mono">
                        {selectedDriver.emergencyContactPhone}
                      </p>
                      <p className="text-xs font-semibold text-amber-900 mt-0.5">
                        {selectedDriver.emergencyContactName || 'Contact désigné'}
                        {selectedDriver.emergencyContactRelation
                          ? ` • ${selectedDriver.emergencyContactRelation}`
                          : ''}
                      </p>
                    </>
                  ) : (
                    <p className="text-xs text-slate-500 italic mt-1">
                      Aucun numéro d'urgence enregistré
                    </p>
                  )}
                </div>
              </div>

              {/* Driver Syndicat Affiliation Display */}
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs flex items-center justify-between">
                <div>
                  <span className="text-slate-400 font-bold block">Syndicat / Organisation Affiliée</span>
                  <span className="font-semibold text-slate-800">
                    {selectedDriver.union ? `${selectedDriver.union.code} — ${selectedDriver.union.name}` : 'Indépendant (Aucune affiliation)'}
                  </span>
                </div>
                {selectedDriver.union && (
                  <span className="px-2 py-0.5 font-mono font-extrabold text-[11px] rounded bg-emerald-100 text-emerald-800 border border-emerald-300">
                    {selectedDriver.union.code}
                  </span>
                )}
              </div>

              {/* License Details */}
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
                <div>
                  <span className="text-slate-400 font-bold block">N° Permis</span>
                  <span className="font-mono font-bold text-slate-800">
                    {selectedDriver.drivingLicenseNumber}
                  </span>
                </div>
                <div>
                  <span className="text-slate-400 font-bold block">Catégorie</span>
                  <span className="font-bold text-slate-800">
                    Catégorie {selectedDriver.licenseCategory}
                  </span>
                </div>
                <div>
                  <span className="text-slate-400 font-bold block">Expiration</span>
                  <span className="font-bold text-slate-800">
                    {selectedDriver.licenseExpirationDate
                      ? new Date(selectedDriver.licenseExpirationDate).toLocaleDateString('fr-FR')
                      : 'N/A'}
                  </span>
                </div>
              </div>

              {/* Digitized Driving Licence Document Previews (Front & Back) */}
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-extrabold uppercase text-slate-500 flex items-center">
                    <FileText className="w-3.5 h-3.5 mr-1 text-emerald-700" />
                    Permis de Conduire Numérisé (Documents Officiels)
                  </span>
                  <span className="text-[10px] text-slate-400 font-semibold">
                    Stockage Sécurisé PostgreSQL & Disque
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {/* Face Avant (Recto) */}
                  <div className="bg-white p-2.5 rounded-lg border border-slate-200">
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="text-[11px] font-bold text-slate-700">Face Avant (Recto)</span>
                      {renderDocStatusBadge(
                        selectedDriver.person?.documents || selectedDriver.documents,
                        ['PERMIS_CONDUIRE_RECTO', 'PERMIS_CONDUIRE'],
                        Boolean(selectedDriverLicenceRectoUrl)
                      )}
                    </div>
                    {selectedDriverLicenceRectoUrl ? (
                      <div className="relative group rounded-lg overflow-hidden border border-slate-200 aspect-[16/10] bg-slate-100">
                        <img
                          src={selectedDriverLicenceRectoUrl}
                          alt="Permis de conduire - Recto"
                          className="w-full h-full object-cover cursor-pointer transition-transform group-hover:scale-105"
                          onClick={() => window.open(selectedDriverLicenceRectoUrl, '_blank')}
                        />
                        <a
                          href={selectedDriverLicenceRectoUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="absolute bottom-1.5 right-1.5 px-2 py-0.5 bg-slate-900/80 hover:bg-slate-900 text-white text-[10px] font-bold rounded flex items-center space-x-1"
                        >
                          <ExternalLink className="w-2.5 h-2.5" />
                          <span>Plein écran</span>
                        </a>
                      </div>
                    ) : (
                      <div className="rounded-lg border border-dashed border-slate-300 aspect-[16/10] flex flex-col items-center justify-center text-slate-400 p-3 text-center">
                        <FileText className="w-6 h-6 mb-1 text-slate-300" />
                        <span className="text-[11px] font-medium">Aucun scan recto joint</span>
                      </div>
                    )}
                  </div>

                  {/* Face Arrière (Verso) */}
                  <div className="bg-white p-2.5 rounded-lg border border-slate-200">
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="text-[11px] font-bold text-slate-700">Face Arrière (Verso)</span>
                      {renderDocStatusBadge(
                        selectedDriver.person?.documents || selectedDriver.documents,
                        ['PERMIS_CONDUIRE_VERSO'],
                        Boolean(selectedDriverLicenceVersoUrl)
                      )}
                    </div>
                    {selectedDriverLicenceVersoUrl ? (
                      <div className="relative group rounded-lg overflow-hidden border border-slate-200 aspect-[16/10] bg-slate-100">
                        <img
                          src={selectedDriverLicenceVersoUrl}
                          alt="Permis de conduire - Verso"
                          className="w-full h-full object-cover cursor-pointer transition-transform group-hover:scale-105"
                          onClick={() => window.open(selectedDriverLicenceVersoUrl, '_blank')}
                        />
                        <a
                          href={selectedDriverLicenceVersoUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="absolute bottom-1.5 right-1.5 px-2 py-0.5 bg-slate-900/80 hover:bg-slate-900 text-white text-[10px] font-bold rounded flex items-center space-x-1"
                        >
                          <ExternalLink className="w-2.5 h-2.5" />
                          <span>Plein écran</span>
                        </a>
                      </div>
                    ) : (
                      <div className="rounded-lg border border-dashed border-slate-300 aspect-[16/10] flex flex-col items-center justify-center text-slate-400 p-3 text-center">
                        <FileText className="w-6 h-6 mb-1 text-slate-300" />
                        <span className="text-[11px] font-medium">Aucun scan verso joint</span>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* CNI Status & Preview (always visible when CNI doc/status exists) */}
              {(() => {
                const cniDocItem = (selectedDriver.person?.documents || selectedDriver.documents || []).find(
                  (d) => d.category === 'CNI_RECTO' || d.category === 'CNI_VERSO'
                );
                if (!cniDocItem && !selectedDriverCniUrl) return null;
                return (
                  <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-extrabold uppercase text-slate-500 block">
                        Pièce d'Identité Nationale (CNI / Passeport)
                      </span>
                      {renderDocStatusBadge(
                        selectedDriver.person?.documents || selectedDriver.documents,
                        ['CNI_RECTO', 'CNI_VERSO'],
                        Boolean(selectedDriverCniUrl)
                      )}
                    </div>
                    {cniDocItem?.statusNote && (
                      <p className="text-[11px] text-slate-600 italic">Note : {cniDocItem.statusNote}</p>
                    )}
                    {selectedDriverCniUrl ? (
                      <div className="relative rounded-lg overflow-hidden border border-slate-200 aspect-[16/10] bg-slate-100 max-w-xs">
                        <img
                          src={selectedDriverCniUrl}
                          alt="CNI du conducteur"
                          className="w-full h-full object-cover cursor-pointer"
                          onClick={() => window.open(selectedDriverCniUrl, '_blank')}
                        />
                      </div>
                    ) : (
                      <div className="text-[11px] text-slate-500 italic">
                        Aucune photo CNI jointe (statut {cniDocItem?.status || 'PAS_DISPONIBLE'}).
                      </div>
                    )}
                  </div>
                );
              })()}

              {docStreamErrorNotice && (
                <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-[11px] font-medium flex items-center space-x-2">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                  <span>{docStreamErrorNotice}</span>
                </div>
              )}

              <div className="flex flex-wrap justify-end gap-2">
                {(canArchiveRecords || canDeleteRecords) && (
                  <>
                    {!selectedDriver.isArchived && canArchiveRecords && (
                      <button
                        type="button"
                        onClick={() =>
                          setLifecycleTarget({
                            entityType: 'driver',
                            entityId: selectedDriver.id,
                            entityLabel: `${selectedDriver.person?.firstName || ''} ${selectedDriver.person?.lastName || ''}`.trim() || selectedDriver.id,
                            entitySubtitle: `NIN: ${selectedDriver.person?.nin || '—'}`,
                            initialMode: 'archive',
                          })
                        }
                        className="px-3.5 py-2 bg-amber-100 hover:bg-amber-200 text-amber-900 text-xs font-bold rounded-lg inline-flex items-center space-x-1.5"
                      >
                        <Archive className="w-3.5 h-3.5" />
                        <span>Archiver</span>
                      </button>
                    )}
                    {selectedDriver.isArchived && canArchiveRecords && (
                      <button
                        type="button"
                        onClick={() =>
                          setLifecycleTarget({
                            entityType: 'driver',
                            entityId: selectedDriver.id,
                            entityLabel: `${selectedDriver.person?.firstName || ''} ${selectedDriver.person?.lastName || ''}`.trim() || selectedDriver.id,
                            entitySubtitle: `NIN: ${selectedDriver.person?.nin || '—'}`,
                            initialMode: 'restore',
                          })
                        }
                        className="px-3.5 py-2 bg-emerald-100 hover:bg-emerald-200 text-emerald-900 text-xs font-bold rounded-lg inline-flex items-center space-x-1.5"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>Restaurer</span>
                      </button>
                    )}
                    {canDeleteRecords && (
                      <button
                        type="button"
                        onClick={() =>
                          setLifecycleTarget({
                            entityType: 'driver',
                            entityId: selectedDriver.id,
                            entityLabel: `${selectedDriver.person?.firstName || ''} ${selectedDriver.person?.lastName || ''}`.trim() || selectedDriver.id,
                            entitySubtitle: `NIN: ${selectedDriver.person?.nin || '—'}`,
                            initialMode: 'delete',
                          })
                        }
                        className="px-3.5 py-2 bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold rounded-lg inline-flex items-center space-x-1.5"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Supprimer définitivement</span>
                      </button>
                    )}
                  </>
                )}
                {canEditRecords && (
                  <button
                    type="button"
                    onClick={() => handleOpenEditDriverModal(selectedDriver)}
                    className="px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold rounded-lg inline-flex items-center space-x-1.5"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                    <span>Corriger le dossier</span>
                  </button>
                )}
                {onOpenValidationQueue && selectedDriver.validationRequest && (
                  <button
                    type="button"
                    onClick={() => {
                      handleCloseDriverDetails();
                      onOpenValidationQueue();
                    }}
                    className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded-lg inline-flex items-center space-x-1.5"
                  >
                    <Shield className="w-3.5 h-3.5" />
                    <span>Suivre la validation</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleCloseDriverDetails}
                  className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold rounded-lg"
                >
                  Fermer la fiche
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Vehicle Details / Profile Modal */}
      {selectedVehicle && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-lg w-full overflow-hidden max-h-[90vh] flex flex-col">
            <div className="bg-slate-900 text-white px-4 sm:px-6 py-3.5 sm:py-4 flex items-center justify-between shrink-0">
              <div className="min-w-0 pr-2">
                <span className="text-[10px] font-extrabold uppercase tracking-wider text-amber-400 block truncate">
                  Fiche Officielle Véhicule • PostgreSQL
                </span>
                <h4 className="text-sm sm:text-base font-extrabold truncate">
                  {selectedVehicle.make} {selectedVehicle.model} — {selectedVehicle.plateNumber}
                </h4>
              </div>
              <button
                type="button"
                onClick={handleCloseVehicleDetails}
                className="p-2 min-w-[40px] min-h-[40px] flex items-center justify-center rounded-lg bg-white/10 hover:bg-white/20 text-white shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 sm:p-6 space-y-4 overflow-y-auto flex-1">
              {/* Rejection / Correction Reason Alert */}
              {selectedVehicle.rejectionReason && (
                <div className="p-3.5 sm:p-4 rounded-xl bg-rose-50 border border-rose-200 space-y-1.5">
                  <div className="flex items-center space-x-2 text-rose-900 font-bold text-xs uppercase tracking-wide">
                    <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
                    <span>Remarque du Chef des Agents (Instruction)</span>
                  </div>
                  <div className="p-2.5 bg-white rounded-lg border border-rose-100 text-xs text-rose-950 font-medium italic">
                    « {selectedVehicle.rejectionReason} »
                  </div>
                  <div className="text-[11px] text-rose-700 flex justify-between items-center pt-0.5">
                    <span>
                      Notifié par : <strong>{selectedVehicle.rejectionReviewer || 'Chef des Agents'}</strong>
                    </span>
                    {selectedVehicle.rejectionDate && (
                      <span>{new Date(selectedVehicle.rejectionDate).toLocaleString('fr-FR')}</span>
                    )}
                  </div>
                </div>
              )}

              {/* Top Overview Row */}
              <div className="flex items-center space-x-3 sm:space-x-4">
                {selectedVehiclePhotoUrl ? (
                  <img
                    src={selectedVehiclePhotoUrl}
                    alt="Photo du véhicule"
                    className="w-20 h-20 sm:w-24 sm:h-24 rounded-xl object-cover border-2 border-emerald-500 shadow-sm shrink-0"
                  />
                ) : (
                  <div className="w-20 h-20 sm:w-24 sm:h-24 rounded-xl bg-slate-100 border border-slate-300 flex flex-col items-center justify-center text-slate-500 shrink-0">
                    <Car className="w-7 h-7 mb-1 text-slate-400" />
                    <span className="text-[10px] font-bold">Sans photo</span>
                  </div>
                )}

                <div className="space-y-1 sm:space-y-1.5 flex-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    {renderStatusBadge(selectedVehicle.status, selectedVehicle.rejectionReason)}
                    <span className="text-xs font-bold text-slate-700 bg-slate-100 px-2 py-0.5 rounded truncate">
                      {VEHICLE_TYPE_LABELS[selectedVehicle.vehicleType] || selectedVehicle.vehicleType}
                    </span>
                    {selectedVehicle.validationRequest?.requestNumber && (
                      <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded bg-blue-50 text-blue-800 border border-blue-200">
                        {selectedVehicle.validationRequest.requestNumber}
                      </span>
                    )}
                  </div>
                  <div className="text-xs font-mono text-slate-600 truncate">
                    <strong>Plaque :</strong> {selectedVehicle.plateNumber}
                  </div>
                  <div className="text-xs font-mono text-slate-700 truncate">
                    <strong>VIN :</strong> {selectedVehicle.chassisVin}
                  </div>
                  <div className="text-xs font-mono text-slate-600 truncate">
                    <strong>Carte Grise :</strong> {selectedVehicle.registrationCardNumber}
                  </div>
                </div>
              </div>

              {/* Dedicated Identifiers: Numéro ATR vs Numéro de licence AOTUC */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200">
                  <span className="text-[10px] font-extrabold uppercase text-amber-900 block flex items-center">
                    <Shield className="w-3 h-3 mr-1 text-amber-700" />
                    Numéro ATR
                  </span>
                  <p className="text-sm font-extrabold text-amber-950 mt-1 font-mono">
                    {selectedVehicle.atrNumber || (
                      <span className="text-xs font-normal italic text-slate-400">Non renseigné</span>
                    )}
                  </p>
                  <p className="text-[10px] text-amber-800/80 mt-0.5">
                    Autorisation officielle de transporteur en Guinée
                  </p>
                </div>

                <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200">
                  <span className="text-[10px] font-extrabold uppercase text-emerald-900 block flex items-center">
                    <BadgeCheck className="w-3 h-3 mr-1 text-emerald-700" />
                    Numéro Licence AOTUC
                  </span>
                  <p className="text-sm font-extrabold text-emerald-950 mt-1 font-mono">
                    {selectedVehicle.aotucLicenseNumber || (
                      <span className="text-xs font-normal italic text-slate-400">Non renseigné</span>
                    )}
                  </p>
                  <p className="text-[10px] text-emerald-800/80 mt-0.5">
                    Licence officielle d'exploitation AOTUC
                  </p>
                </div>
              </div>

              {/* Technical Attributes */}
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
                <div>
                  <span className="text-slate-400 font-bold block">Marque / Modèle</span>
                  <span className="font-bold text-slate-800">{selectedVehicle.make} {selectedVehicle.model}</span>
                </div>
                <div>
                  <span className="text-slate-400 font-bold block">Année</span>
                  <span className="font-bold text-slate-800">{selectedVehicle.year || 'N/A'}</span>
                </div>
                <div>
                  <span className="text-slate-400 font-bold block">Capacité</span>
                  <span className="font-bold text-slate-800">
                    {selectedVehicle.seatingCapacity ? `${selectedVehicle.seatingCapacity} places` : 'N/A'}
                  </span>
                </div>
              </div>

              {/* Legal Owner & Driver */}
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2 text-xs">
                <div>
                  <span className="text-slate-400 font-bold block">Propriétaire Légal</span>
                  <span className="font-semibold text-slate-800">
                    {selectedVehicle.owner?.person?.firstName} {selectedVehicle.owner?.person?.lastName}
                    {selectedVehicle.owner?.businessName ? ` (${selectedVehicle.owner.businessName})` : ''}
                  </span>
                  <span className="text-[11px] text-slate-500 font-mono block">
                    NIM: {selectedVehicle.owner?.person?.nin || 'Sans NIM'} • Tél: {selectedVehicle.owner?.person?.phoneNumber}
                  </span>
                </div>
                {selectedVehicle.assignments?.[0]?.driver && (
                  <div className="pt-2 border-t border-slate-200">
                    <span className="text-slate-400 font-bold block">Chauffeur Titulaire Assigné</span>
                    <span className="font-semibold text-emerald-800 flex items-center">
                      <UserCheck className="w-3 h-3 mr-1" />
                      {selectedVehicle.assignments[0].driver.person?.firstName}{' '}
                      {selectedVehicle.assignments[0].driver.person?.lastName}
                    </span>
                    <span className="text-[11px] text-slate-500 font-mono block">
                      Permis: {selectedVehicle.assignments[0].driver.drivingLicenseNumber}
                    </span>
                  </div>
                )}
              </div>

              {/* Digitized Vehicle Documents */}
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-extrabold uppercase text-slate-500 flex items-center">
                    <FileText className="w-3.5 h-3.5 mr-1 text-emerald-700" />
                    Documents Officiels Numérisés
                  </span>
                  <span className="text-[10px] text-slate-400 font-semibold">
                    Stockage Sécurisé PostgreSQL & Disque
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {/* Carte Grise Recto */}
                  <div className="bg-white p-2.5 rounded-lg border border-slate-200">
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="text-[11px] font-bold text-slate-700">Carte Grise (Recto)</span>
                      {renderDocStatusBadge(
                        selectedVehicle.documents,
                        ['CARTE_GRISE'],
                        Boolean(selectedVehicleCarteGriseUrl)
                      )}
                    </div>
                    {selectedVehicleCarteGriseUrl ? (
                      <div className="relative group rounded-lg overflow-hidden border border-slate-200 aspect-[16/10] bg-slate-100">
                        <img
                          src={selectedVehicleCarteGriseUrl}
                          alt="Carte Grise Recto du véhicule"
                          className="w-full h-full object-cover cursor-pointer transition-transform group-hover:scale-105"
                          onClick={() => window.open(selectedVehicleCarteGriseUrl, '_blank')}
                        />
                        <a
                          href={selectedVehicleCarteGriseUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="absolute bottom-1.5 right-1.5 px-2 py-0.5 bg-slate-900/80 hover:bg-slate-900 text-white text-[10px] font-bold rounded flex items-center space-x-1"
                        >
                          <ExternalLink className="w-2.5 h-2.5" />
                          <span>Plein écran</span>
                        </a>
                      </div>
                    ) : (
                      <div className="rounded-lg border border-dashed border-slate-300 aspect-[16/10] flex flex-col items-center justify-center text-slate-400 p-3 text-center">
                        <FileText className="w-6 h-6 mb-1 text-slate-300" />
                        <span className="text-[11px] font-medium">Aucun scan carte grise (recto)</span>
                      </div>
                    )}
                  </div>

                  {/* Carte Grise Verso */}
                  <div className="bg-white p-2.5 rounded-lg border border-slate-200">
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="text-[11px] font-bold text-slate-700">Carte Grise (Verso)</span>
                      {renderDocStatusBadge(
                        selectedVehicle.documents,
                        ['CARTE_GRISE_VERSO'],
                        Boolean(selectedVehicleCarteGriseVersoUrl)
                      )}
                    </div>
                    {selectedVehicleCarteGriseVersoUrl ? (
                      <div className="relative group rounded-lg overflow-hidden border border-slate-200 aspect-[16/10] bg-slate-100">
                        <img
                          src={selectedVehicleCarteGriseVersoUrl}
                          alt="Carte Grise Verso du véhicule"
                          className="w-full h-full object-cover cursor-pointer transition-transform group-hover:scale-105"
                          onClick={() => window.open(selectedVehicleCarteGriseVersoUrl, '_blank')}
                        />
                        <a
                          href={selectedVehicleCarteGriseVersoUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="absolute bottom-1.5 right-1.5 px-2 py-0.5 bg-slate-900/80 hover:bg-slate-900 text-white text-[10px] font-bold rounded flex items-center space-x-1"
                        >
                          <ExternalLink className="w-2.5 h-2.5" />
                          <span>Plein écran</span>
                        </a>
                      </div>
                    ) : (
                      <div className="rounded-lg border border-dashed border-slate-300 aspect-[16/10] flex flex-col items-center justify-center text-slate-400 p-3 text-center">
                        <FileText className="w-6 h-6 mb-1 text-slate-300" />
                        <span className="text-[11px] font-medium">Aucun verso enregistré</span>
                      </div>
                    )}
                  </div>

                  {/* Photo Véhicule */}
                  <div className="bg-white p-2.5 rounded-lg border border-slate-200">
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="text-[11px] font-bold text-slate-700">Photo du Véhicule</span>
                      {renderDocStatusBadge(
                        selectedVehicle.documents,
                        ['PHOTO_VEHICULE_AVANT', 'AUTRE'],
                        Boolean(selectedVehiclePhotoUrl)
                      )}
                    </div>
                    {selectedVehiclePhotoUrl ? (
                      <div className="relative group rounded-lg overflow-hidden border border-slate-200 aspect-[16/10] bg-slate-100">
                        <img
                          src={selectedVehiclePhotoUrl}
                          alt="Photographie du véhicule"
                          className="w-full h-full object-cover cursor-pointer transition-transform group-hover:scale-105"
                          onClick={() => window.open(selectedVehiclePhotoUrl, '_blank')}
                        />
                        <a
                          href={selectedVehiclePhotoUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="absolute bottom-1.5 right-1.5 px-2 py-0.5 bg-slate-900/80 hover:bg-slate-900 text-white text-[10px] font-bold rounded flex items-center space-x-1"
                        >
                          <ExternalLink className="w-2.5 h-2.5" />
                          <span>Plein écran</span>
                        </a>
                      </div>
                    ) : (
                      <div className="rounded-lg border border-dashed border-slate-300 aspect-[16/10] flex flex-col items-center justify-center text-slate-400 p-3 text-center">
                        <Camera className="w-6 h-6 mb-1 text-slate-300" />
                        <span className="text-[11px] font-medium">Aucune photo véhicule</span>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {docStreamErrorNotice && (
                <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-[11px] font-medium flex items-center space-x-2">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                  <span>{docStreamErrorNotice}</span>
                </div>
              )}

              <div className="flex flex-wrap justify-end gap-2 pt-2">
                {(canArchiveRecords || canDeleteRecords) && (
                  <>
                    {!selectedVehicle.isArchived && canArchiveRecords && (
                      <button
                        type="button"
                        onClick={() =>
                          setLifecycleTarget({
                            entityType: 'vehicle',
                            entityId: selectedVehicle.id,
                            entityLabel: `${selectedVehicle.plateNumber} (${selectedVehicle.make} ${selectedVehicle.model})`.trim(),
                            entitySubtitle: `VIN: ${selectedVehicle.chassisVin || '—'}`,
                            initialMode: 'archive',
                          })
                        }
                        className="px-3.5 py-2 bg-amber-100 hover:bg-amber-200 text-amber-900 text-xs font-bold rounded-lg inline-flex items-center space-x-1.5"
                      >
                        <Archive className="w-3.5 h-3.5" />
                        <span>Archiver</span>
                      </button>
                    )}
                    {selectedVehicle.isArchived && canArchiveRecords && (
                      <button
                        type="button"
                        onClick={() =>
                          setLifecycleTarget({
                            entityType: 'vehicle',
                            entityId: selectedVehicle.id,
                            entityLabel: `${selectedVehicle.plateNumber} (${selectedVehicle.make} ${selectedVehicle.model})`.trim(),
                            entitySubtitle: `VIN: ${selectedVehicle.chassisVin || '—'}`,
                            initialMode: 'restore',
                          })
                        }
                        className="px-3.5 py-2 bg-emerald-100 hover:bg-emerald-200 text-emerald-900 text-xs font-bold rounded-lg inline-flex items-center space-x-1.5"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>Restaurer</span>
                      </button>
                    )}
                    {canDeleteRecords && (
                      <button
                        type="button"
                        onClick={() =>
                          setLifecycleTarget({
                            entityType: 'vehicle',
                            entityId: selectedVehicle.id,
                            entityLabel: `${selectedVehicle.plateNumber} (${selectedVehicle.make} ${selectedVehicle.model})`.trim(),
                            entitySubtitle: `VIN: ${selectedVehicle.chassisVin || '—'}`,
                            initialMode: 'delete',
                          })
                        }
                        className="px-3.5 py-2 bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold rounded-lg inline-flex items-center space-x-1.5"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Supprimer définitivement</span>
                      </button>
                    )}
                  </>
                )}
                {canEditRecords && (
                  <button
                    type="button"
                    onClick={() => handleOpenEditVehicleModal(selectedVehicle)}
                    className="px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold rounded-lg inline-flex items-center space-x-1.5"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                    <span>Corriger le dossier</span>
                  </button>
                )}
                {onOpenValidationQueue && selectedVehicle.validationRequest && (
                  <button
                    type="button"
                    onClick={() => {
                      handleCloseVehicleDetails();
                      onOpenValidationQueue();
                    }}
                    className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded-lg inline-flex items-center space-x-1.5"
                  >
                    <Shield className="w-3.5 h-3.5" />
                    <span>Suivre la validation</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleCloseVehicleDetails}
                  className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold rounded-lg"
                >
                  Fermer la fiche
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      {/* Authorized Dossier Correction Modal */}
      {editModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveEditModal}
            className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-xl w-full overflow-hidden max-h-[90vh] flex flex-col"
          >
            <div className="bg-slate-900 text-white px-6 py-4 flex items-center justify-between shrink-0">
              <div>
                <h4 className="text-sm font-extrabold">
                  {editModal.type === 'driver'
                    ? 'Corriger le Dossier Conducteur'
                    : 'Corriger le Dossier Véhicule'}
                </h4>
                <p className="text-[11px] text-slate-300">
                  Modifications journalisées dans AuditLog • La validation métier reste réservée au Chef des Agents.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditModal(null)}
                className="p-2 rounded-lg bg-white/10 hover:bg-white/20 text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-3 overflow-y-auto flex-1 text-xs">
              {editModal.error && (
                <div className="p-3 bg-red-50 border border-red-200 text-red-800 rounded-xl font-bold flex items-center space-x-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{editModal.error}</span>
                </div>
              )}

              {editModal.type === 'driver' ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="font-bold text-slate-700 block mb-1">Prénom</label>
                    <input
                      type="text"
                      required
                      value={editModal.form.firstName || ''}
                      onChange={(e) =>
                        setEditModal((p) => (p ? { ...p, form: { ...p.form, firstName: e.target.value } } : null))
                      }
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="font-bold text-slate-700 block mb-1">Nom</label>
                    <input
                      type="text"
                      required
                      value={editModal.form.lastName || ''}
                      onChange={(e) =>
                        setEditModal((p) => (p ? { ...p, form: { ...p.form, lastName: e.target.value } } : null))
                      }
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="font-bold text-slate-700 block mb-1">Téléphone Principal</label>
                    <input
                      type="text"
                      required
                      value={editModal.form.phoneNumber || ''}
                      onChange={(e) =>
                        setEditModal((p) => (p ? { ...p, form: { ...p.form, phoneNumber: e.target.value } } : null))
                      }
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                    />
                  </div>
                  <div>
                    <label className="font-bold text-slate-700 block mb-1">N° Permis</label>
                    <input
                      type="text"
                      value={editModal.form.drivingLicenseNumber || ''}
                      onChange={(e) =>
                        setEditModal((p) =>
                          p ? { ...p, form: { ...p.form, drivingLicenseNumber: e.target.value } } : null
                        )
                      }
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                    />
                  </div>
                  <div>
                    <label className="font-bold text-slate-700 block mb-1">Catégorie Permis</label>
                    <select
                      value={editModal.form.licenseCategory || 'B'}
                      onChange={(e) =>
                        setEditModal((p) =>
                          p ? { ...p, form: { ...p.form, licenseCategory: e.target.value } } : null
                        )
                      }
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                    >
                      {['A', 'B', 'C', 'C1', 'D', 'E'].map((c) => (
                        <option key={c} value={c}>{c}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="font-bold text-slate-700 block mb-1">Catégorie Transport</label>
                    <select
                      value={editModal.form.transportSector || ''}
                      onChange={(e) =>
                        setEditModal((p) =>
                          p ? { ...p, form: { ...p.form, transportSector: e.target.value } } : null
                        )
                      }
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                    >
                      <option value="">Auto / Par défaut</option>
                      {AOTUC_CHAUFFEUR_CATEGORIES.map((cat) => (
                        <option key={cat.code} value={cat.code}>{cat.badgeTitle}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="font-bold text-slate-700 block mb-1">Expiration Permis</label>
                    <input
                      type="date"
                      value={editModal.form.licenseExpirationDate || ''}
                      onChange={(e) =>
                        setEditModal((p) =>
                          p ? { ...p, form: { ...p.form, licenseExpirationDate: e.target.value } } : null
                        )
                      }
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="font-bold text-slate-700 block mb-1">Syndicat</label>
                    <select
                      value={editModal.form.unionId || ''}
                      onChange={(e) =>
                        setEditModal((p) => (p ? { ...p, form: { ...p.form, unionId: e.target.value } } : null))
                      }
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                    >
                      <option value="">Indépendant</option>
                      {availableUnions.map((u) => (
                        <option key={u.id} value={u.id}>{u.code} — {u.name}</option>
                      ))}
                    </select>
                  </div>
                  {!isCommuneLocked && (
                    <div>
                      <label className="font-bold text-slate-700 block mb-1">Commune</label>
                      <select
                        value={editModal.form.commune || 'Matoto'}
                        onChange={(e) =>
                          setEditModal((p) => (p ? { ...p, form: { ...p.form, commune: e.target.value } } : null))
                        }
                        className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                      >
                        {CONAKRY_COMMUNES.map((c) => (
                          <option key={c} value={c}>{c}</option>
                        ))}
                      </select>
                    </div>
                  )}
                  <div>
                    <label className="font-bold text-slate-700 block mb-1">Contact Urgence (Tél)</label>
                    <input
                      type="text"
                      value={editModal.form.emergencyContactPhone || ''}
                      onChange={(e) =>
                        setEditModal((p) =>
                          p ? { ...p, form: { ...p.form, emergencyContactPhone: e.target.value } } : null
                        )
                      }
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                    />
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="font-bold text-slate-700 block mb-1">Immatriculation</label>
                    <input
                      type="text"
                      required
                      value={editModal.form.plateNumber || ''}
                      onChange={(e) =>
                        setEditModal((p) => (p ? { ...p, form: { ...p.form, plateNumber: e.target.value } } : null))
                      }
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                    />
                  </div>
                  <div>
                    <label className="font-bold text-slate-700 block mb-1">Carte Grise</label>
                    <input
                      type="text"
                      value={editModal.form.registrationCardNumber || ''}
                      onChange={(e) =>
                        setEditModal((p) =>
                          p ? { ...p, form: { ...p.form, registrationCardNumber: e.target.value } } : null
                        )
                      }
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                    />
                  </div>
                  <div>
                    <label className="font-bold text-slate-700 block mb-1">Châssis (VIN 17 car.)</label>
                    <input
                      type="text"
                      value={editModal.form.chassisVin || ''}
                      onChange={(e) =>
                        setEditModal((p) =>
                          p ? { ...p, form: { ...p.form, chassisVin: e.target.value.toUpperCase() } } : null
                        )
                      }
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                    />
                  </div>
                  <div>
                    <label className="font-bold text-slate-700 block mb-1">Numéro ATR (Optionnel)</label>
                    <input
                      type="text"
                      value={editModal.form.atrNumber || ''}
                      onChange={(e) =>
                        setEditModal((p) =>
                          p ? { ...p, form: { ...p.form, atrNumber: e.target.value.toUpperCase() } } : null
                        )
                      }
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                    />
                  </div>
                  <div>
                    <label className="font-bold text-slate-700 block mb-1">Marque</label>
                    <input
                      type="text"
                      required
                      value={editModal.form.make || ''}
                      onChange={(e) =>
                        setEditModal((p) => (p ? { ...p, form: { ...p.form, make: e.target.value } } : null))
                      }
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="font-bold text-slate-700 block mb-1">Modèle</label>
                    <input
                      type="text"
                      required
                      value={editModal.form.model || ''}
                      onChange={(e) =>
                        setEditModal((p) => (p ? { ...p, form: { ...p.form, model: e.target.value } } : null))
                      }
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="font-bold text-slate-700 block mb-1">Type Véhicule</label>
                    <select
                      value={editModal.form.vehicleType || 'TAXI_COLLECTIF'}
                      onChange={(e) =>
                        setEditModal((p) =>
                          p ? { ...p, form: { ...p.form, vehicleType: e.target.value } } : null
                        )
                      }
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                    >
                      {Object.entries(VEHICLE_TYPE_LABELS).map(([k, v]) => (
                        <option key={k} value={k}>{v}</option>
                      ))}
                    </select>
                  </div>
                  {!isCommuneLocked && (
                    <div>
                      <label className="font-bold text-slate-700 block mb-1">Commune</label>
                      <select
                        value={editModal.form.commune || 'Matoto'}
                        onChange={(e) =>
                          setEditModal((p) => (p ? { ...p, form: { ...p.form, commune: e.target.value } } : null))
                        }
                        className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                      >
                        {CONAKRY_COMMUNES.map((c) => (
                          <option key={c} value={c}>{c}</option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>
              )}

              <div>
                <label className="font-bold text-slate-700 block mb-1">Motif de la correction (AuditLog)</label>
                <input
                  type="text"
                  placeholder="Ex : Correction erreur de saisie / pièce justificative..."
                  value={editModal.form.correctionReason || ''}
                  onChange={(e) =>
                    setEditModal((p) => (p ? { ...p, form: { ...p.form, correctionReason: e.target.value } } : null))
                  }
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
            </div>

            <div className="px-6 py-3.5 border-t border-slate-200 flex justify-end space-x-2 shrink-0">
              <button
                type="button"
                onClick={() => setEditModal(null)}
                className="px-4 py-2 rounded-lg text-xs font-bold text-slate-600 hover:bg-slate-100"
              >
                Annuler
              </button>
              <button
                type="submit"
                disabled={editModal.saving}
                className="px-4 py-2 rounded-lg text-xs font-bold bg-slate-900 hover:bg-slate-800 text-white disabled:opacity-50"
              >
                {editModal.saving ? 'Sauvegarde...' : 'Enregistrer les corrections'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Offline Queue Modal */}
      <OfflineQueueModal
        isOpen={showQueueModal}
        onClose={() => setShowQueueModal(false)}
        drafts={agentDrafts}
        isSyncing={isSyncing}
        isOnline={isOnline}
        syncProgress={syncProgress}
        onRecoverStuck={async () => {
          await syncManager.recoverStuckDrafts({ staleThresholdMs: 0 });
          const updated = await listAgentDrafts(activeUserId);
          setAgentDrafts(updated);
        }}
        onTriggerSync={async () => {
          const res = await syncManager.syncPendingDrafts();
          if (res.success && res.synced > 0) {
            setShowSuccessBanner(
              `✓ Synchronisation réussie : ${res.synced} dossier(s) enregistrés dans PostgreSQL.`
            );
            fetchAllRegistrationData();
          } else if (!res.success && res.failed > 0) {
            setErrorMessage(`Attention : ${res.message}`);
          }
          const updated = await listAgentDrafts(activeUserId);
          setAgentDrafts(updated);
        }}
        onDeleteDraft={async (clientId) => {
          await deleteOfflineDraft(clientId, activeUserId);
          const updated = await listAgentDrafts(activeUserId);
          setAgentDrafts(updated);
        }}
        onClearSynced={async () => {
          const synced = agentDrafts.filter((d) => d.syncStatus === 'SYNCED');
          for (const s of synced) {
            await deleteOfflineDraft(s.clientGeneratedId, activeUserId);
          }
          const updated = await listAgentDrafts(activeUserId);
          setAgentDrafts(updated);
        }}
      />

      {lifecycleTarget && (
        <ITLifecycleModal
          isOpen={Boolean(lifecycleTarget)}
          entityType={lifecycleTarget.entityType}
          entityId={lifecycleTarget.entityId}
          entityLabel={lifecycleTarget.entityLabel}
          entitySubtitle={lifecycleTarget.entitySubtitle}
          initialMode={lifecycleTarget.initialMode}
          onClose={() => setLifecycleTarget(null)}
          onSuccess={(message) => {
            setLifecycleTarget(null);
            setSelectedDriver(null);
            setSelectedVehicle(null);
            setShowSuccessBanner(message);
            fetchAllRegistrationData();
          }}
        />
      )}
    </div>
  );
};

export default RegistrationDesk;

