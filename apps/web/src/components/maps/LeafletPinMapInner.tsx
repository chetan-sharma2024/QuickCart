'use client';

import 'leaflet/dist/leaflet.css';
import L from 'leaflet';
import { AlertTriangle, LocateFixed, MapPin } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { toGeoPoint, toLeafletLatLng, type GeoPoint } from '@quickcart/contracts';

export interface LeafletPinMapProps {
  value: GeoPoint | undefined;
  onChange: (nextPoint: GeoPoint) => void;
  radiusMeters?: number;
  allowGeolocation?: boolean;
  defaultCenter?: readonly [number, number];
  defaultZoom?: number;
  heightClassName?: string;
  label?: string;
  pinDescription?: string;
  disabled?: boolean;
  idPrefix?: string;
}

const DEFAULT_OSM_TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const DEFAULT_OSM_ATTRIBUTION = '© OpenStreetMap contributors';

function createPinDivIcon(colorHex: string): L.DivIcon {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="30" height="38" viewBox="0 0 30 38" aria-hidden="true">
    <path d="M15 1C7.8 1 2 6.8 2 14c0 9.6 13 22.8 13 22.8S28 23.6 28 14C28 6.8 22.2 1 15 1z" fill="${colorHex}" stroke="#FFFFFF" stroke-width="2.5"/>
    <circle cx="15" cy="14" r="5" fill="#FFFFFF"/>
  </svg>`;

  return L.divIcon({
    html: svg,
    className: 'qc-leaflet-pin-icon',
    iconSize: [30, 38],
    iconAnchor: [15, 38],
    popupAnchor: [0, -34],
  });
}

export default function LeafletPinMapInner({
  value,
  onChange,
  radiusMeters,
  allowGeolocation = false,
  defaultCenter = [26.9124, 75.7873],
  defaultZoom = 13,
  heightClassName = 'h-72 sm:h-80',
  label = 'Map pin selector',
  pinDescription = 'Click anywhere on the map or enter latitude and longitude manually.',
  disabled = false,
  idPrefix = 'qc-map',
}: LeafletPinMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const markerRef = useRef<L.Marker | null>(null);
  const circleRef = useRef<L.Circle | null>(null);
  const onChangeRef = useRef(onChange);
  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  const tileUrl = useMemo(
    () => process.env.NEXT_PUBLIC_MAP_TILE_URL?.trim() || DEFAULT_OSM_TILE_URL,
    [],
  );
  const tileAttribution = useMemo(
    () => process.env.NEXT_PUBLIC_MAP_TILE_ATTRIBUTION?.trim() || DEFAULT_OSM_ATTRIBUTION,
    [],
  );

  const valueKey = value
    ? `${toLeafletLatLng(value)[0].toFixed(6)}:${toLeafletLatLng(value)[1].toFixed(6)}`
    : '';
  const [initialCenter] = useState<[number, number]>(() =>
    value
      ? [toLeafletLatLng(value)[0], toLeafletLatLng(value)[1]]
      : [defaultCenter[0], defaultCenter[1]],
  );
  const [manualEdits, setManualEdits] = useState<{
    baseKey: string;
    lat: string;
    lng: string;
  } | null>(null);
  const [coordError, setCoordError] = useState<string | null>(null);
  const [tileDegraded, setTileDegraded] = useState(false);
  const [geoStatus, setGeoStatus] = useState<string | null>(null);
  const [locating, setLocating] = useState(false);

  const latInput =
    manualEdits && manualEdits.baseKey === valueKey
      ? manualEdits.lat
      : value
        ? toLeafletLatLng(value)[0].toFixed(6)
        : '';
  const lngInput =
    manualEdits && manualEdits.baseKey === valueKey
      ? manualEdits.lng
      : value
        ? toLeafletLatLng(value)[1].toFixed(6)
        : '';

  // Mount Leaflet map once and wire tile fallback + click selection.
  useEffect(() => {
    const container = containerRef.current;
    if (!container || mapRef.current) {
      return;
    }

    const map = L.map(container, {
      center: initialCenter,
      zoom: defaultZoom,
      zoomControl: true,
    });
    mapRef.current = map;

    const tiles = L.tileLayer(tileUrl, {
      attribution: tileAttribution,
      maxZoom: 19,
    });

    let tileErrors = 0;
    tiles.on('tileerror', () => {
      tileErrors += 1;
      if (tileErrors >= 2) {
        setTileDegraded(true);
      }
    });
    tiles.on('load', () => {
      tileErrors = 0;
      setTileDegraded(false);
    });
    tiles.addTo(map);

    map.on('click', (event: L.LeafletMouseEvent) => {
      if (disabled) {
        return;
      }
      const nextLat = Number(event.latlng.lat.toFixed(6));
      const nextLng = Number(event.latlng.lng.toFixed(6));
      if (nextLat === 0 && nextLng === 0) {
        setCoordError('Sentinel coordinate (0, 0) cannot be selected.');
        return;
      }
      try {
        const point = toGeoPoint(nextLat, nextLng);
        setManualEdits(null);
        setCoordError(null);
        setGeoStatus(null);
        onChangeRef.current(point);
      } catch {
        setCoordError('Selected coordinates are outside valid map bounds.');
      }
    });

    return () => {
      map.remove();
      mapRef.current = null;
      markerRef.current = null;
      circleRef.current = null;
    };
  }, [defaultZoom, disabled, initialCenter, tileAttribution, tileUrl]);

  // Update marker + optional radius overlay whenever pin value or radius changes.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) {
      return;
    }

    if (!value) {
      if (markerRef.current) {
        markerRef.current.remove();
        markerRef.current = null;
      }
      if (circleRef.current) {
        circleRef.current.remove();
        circleRef.current = null;
      }
      return;
    }

    const [lat, lng] = toLeafletLatLng(value);
    const latLng: [number, number] = [lat, lng];

    if (!markerRef.current) {
      const marker = L.marker(latLng, {
        draggable: !disabled,
        icon: createPinDivIcon('#075E46'),
      }).addTo(map);
      marker.on('dragend', () => {
        const pos = marker.getLatLng();
        try {
          const point = toGeoPoint(Number(pos.lat.toFixed(6)), Number(pos.lng.toFixed(6)));
          setManualEdits(null);
          setCoordError(null);
          setGeoStatus(null);
          onChangeRef.current(point);
        } catch {
          setCoordError('Dragged coordinates are outside valid bounds.');
        }
      });
      markerRef.current = marker;
    } else {
      markerRef.current.setLatLng(latLng);
    }

    if (radiusMeters && Number.isSafeInteger(radiusMeters) && radiusMeters > 0) {
      if (!circleRef.current) {
        circleRef.current = L.circle(latLng, {
          radius: radiusMeters,
          color: '#075E46',
          fillColor: '#075E46',
          fillOpacity: 0.12,
          weight: 2,
        }).addTo(map);
      } else {
        circleRef.current.setLatLng(latLng);
        circleRef.current.setRadius(radiusMeters);
      }
    } else if (circleRef.current) {
      circleRef.current.remove();
      circleRef.current = null;
    }

    map.panTo(latLng, { animate: false });
  }, [disabled, radiusMeters, value]);

  const handleApplyManualCoordinates = (): void => {
    const parsedLat = Number.parseFloat(latInput.trim());
    const parsedLng = Number.parseFloat(lngInput.trim());

    if (!Number.isFinite(parsedLat) || !Number.isFinite(parsedLng)) {
      setCoordError('Enter valid decimal Latitude (-90 to 90) and Longitude (-180 to 180).');
      return;
    }
    if (parsedLat === 0 && parsedLng === 0) {
      setCoordError('Coordinate (0, 0) is rejected; provide a confirmed real location.');
      return;
    }

    try {
      const point = toGeoPoint(parsedLat, parsedLng);
      setManualEdits(null);
      setCoordError(null);
      setGeoStatus(null);
      onChange(point);
    } catch (error: unknown) {
      setCoordError(
        error instanceof Error ? error.message : 'Coordinates must be valid WGS-84 numbers.',
      );
    }
  };

  const handleUseBrowserLocation = (): void => {
    if (disabled || locating) {
      return;
    }
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setGeoStatus('Browser geolocation is unavailable here. Drop a pin or enter coordinates.');
      return;
    }

    setLocating(true);
    setGeoStatus(null);
    setCoordError(null);

    navigator.geolocation.getCurrentPosition(
      (position) => {
        setLocating(false);
        const lat = Number(position.coords.latitude.toFixed(6));
        const lng = Number(position.coords.longitude.toFixed(6));
        try {
          const point = toGeoPoint(lat, lng);
          setManualEdits(null);
          onChange(point);
          setGeoStatus('Browser location captured. Confirm or adjust pin before checking.');
        } catch {
          setCoordError('Device coordinates were outside valid map bounds.');
        }
      },
      (err) => {
        setLocating(false);
        if (err.code === err.PERMISSION_DENIED) {
          setGeoStatus(
            'Location permission was denied. Click the map or enter latitude and longitude manually.',
          );
        } else {
          setGeoStatus(
            'Unable to read device location. Click the map or enter coordinates manually.',
          );
        }
      },
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 0 },
    );
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-sm font-medium text-[#142B26]">{label}</p>
          <p className="text-xs text-[#3C5750]">{pinDescription}</p>
        </div>
        {allowGeolocation ? (
          <button
            type="button"
            onClick={handleUseBrowserLocation}
            disabled={disabled || locating}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#D8E4DE] bg-white px-3 text-xs font-semibold text-[#142B26] hover:border-[#075E46] disabled:opacity-60"
          >
            <LocateFixed aria-hidden="true" className="h-4 w-4 text-[#075E46]" />
            <span>{locating ? 'Locating...' : 'Use current location'}</span>
          </button>
        ) : null}
      </div>

      {tileDegraded ? (
        <div
          role="status"
          className="flex items-start gap-2 rounded-lg border border-[#F6D3A8] bg-[#FEF6EE] px-3 py-2 text-xs text-[#7C4100]"
        >
          <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-[#8A4A00]" />
          <span>
            Map tiles could not load cleanly right now. Manual latitude and longitude entry below
            remains active and authoritative.
          </span>
        </div>
      ) : null}

      <div
        ref={containerRef}
        data-testid={`${idPrefix}-canvas`}
        aria-label={label}
        className={`relative z-0 w-full overflow-hidden rounded-xl border border-[#D8E4DE] bg-[#EBF5F0] ${heightClassName}`}
      />

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#3C5750]">
        <span className="inline-flex items-center gap-1.5">
          <MapPin aria-hidden="true" className="h-3.5 w-3.5 text-[#075E46]" />
          {value ? (
            <span className="qc-tabular font-medium text-[#142B26]">
              Selected pin: {toLeafletLatLng(value)[0].toFixed(6)},{' '}
              {toLeafletLatLng(value)[1].toFixed(6)}
              {radiusMeters ? ` · Radius ${radiusMeters.toLocaleString('en-IN')} m` : ''}
            </span>
          ) : (
            <span>No pin selected yet.</span>
          )}
        </span>
        <span>Tiles: {tileAttribution}</span>
      </div>

      {geoStatus ? (
        <p role="status" className="text-xs font-medium text-[#3C5750]">
          {geoStatus}
        </p>
      ) : null}

      <div className="grid gap-3 rounded-xl border border-[#D8E4DE] bg-[#F7FAF8] p-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
        <div>
          <label
            htmlFor={`${idPrefix}-lat`}
            className="mb-1 block text-xs font-medium text-[#142B26]"
          >
            Latitude (-90 to 90)
          </label>
          <input
            id={`${idPrefix}-lat`}
            type="text"
            inputMode="decimal"
            value={latInput}
            onChange={(event) => {
              const nextLat = event.target.value;
              setManualEdits((prev) => ({
                baseKey: valueKey,
                lat: nextLat,
                lng: prev && prev.baseKey === valueKey ? prev.lng : lngInput,
              }));
            }}
            disabled={disabled}
            placeholder="e.g. 26.912400"
            className="qc-tabular min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] placeholder:text-[#667D77] focus:border-[#075E46]"
          />
        </div>

        <div>
          <label
            htmlFor={`${idPrefix}-lng`}
            className="mb-1 block text-xs font-medium text-[#142B26]"
          >
            Longitude (-180 to 180)
          </label>
          <input
            id={`${idPrefix}-lng`}
            type="text"
            inputMode="decimal"
            value={lngInput}
            onChange={(event) => {
              const nextLng = event.target.value;
              setManualEdits((prev) => ({
                baseKey: valueKey,
                lat: prev && prev.baseKey === valueKey ? prev.lat : latInput,
                lng: nextLng,
              }));
            }}
            disabled={disabled}
            placeholder="e.g. 75.787300"
            className="qc-tabular min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] placeholder:text-[#667D77] focus:border-[#075E46]"
          />
        </div>

        <div className="flex items-end">
          <button
            type="button"
            onClick={handleApplyManualCoordinates}
            disabled={disabled}
            className="inline-flex min-h-[44px] w-full items-center justify-center rounded-lg border border-[#075E46] bg-white px-4 text-sm font-semibold text-[#075E46] hover:bg-[#EBF5F0] disabled:opacity-60 sm:w-auto"
          >
            Apply coordinates
          </button>
        </div>
      </div>

      {coordError ? (
        <p role="alert" className="text-xs font-medium text-[#B42318]">
          {coordError}
        </p>
      ) : null}
    </div>
  );
}
