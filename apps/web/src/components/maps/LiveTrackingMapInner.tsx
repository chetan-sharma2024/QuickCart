'use client';

import 'leaflet/dist/leaflet.css';
import L from 'leaflet';
import { AlertTriangle, Crosshair, MapPin, Navigation } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  toLeafletLatLng,
  type GeoPoint,
  type TrackingLatestLocationDto,
} from '@quickcart/contracts';

export interface LiveTrackingMapProps {
  destination?: GeoPoint;
  latestLocation: TrackingLatestLocationDto | null;
  showCourierMarker?: boolean;
  heightClassName?: string;
  title?: string;
}

const DEFAULT_OSM_TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const DEFAULT_OSM_ATTRIBUTION = '© OpenStreetMap contributors';

function createDestinationIcon(): L.DivIcon {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="30" height="38" viewBox="0 0 30 38" aria-hidden="true">
    <path d="M15 1C7.8 1 2 6.8 2 14c0 9.6 13 22.8 13 22.8S28 23.6 28 14C28 6.8 22.2 1 15 1z" fill="#075E46" stroke="#FFFFFF" stroke-width="2.5"/>
    <circle cx="15" cy="14" r="5" fill="#FFFFFF"/>
  </svg>`;

  return L.divIcon({
    html: svg,
    className: 'qc-leaflet-destination-icon',
    iconSize: [30, 38],
    iconAnchor: [15, 38],
    popupAnchor: [0, -34],
  });
}

function createCourierIcon(): L.DivIcon {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 28 28" aria-hidden="true">
    <circle cx="14" cy="14" r="12" fill="#0E7490" stroke="#FFFFFF" stroke-width="3"/>
    <circle cx="14" cy="14" r="4.5" fill="#FFFFFF"/>
  </svg>`;

  return L.divIcon({
    html: svg,
    className: 'qc-leaflet-courier-icon',
    iconSize: [28, 28],
    iconAnchor: [14, 14],
    popupAnchor: [0, -14],
  });
}

export default function LiveTrackingMapInner({
  destination,
  latestLocation,
  showCourierMarker = true,
  heightClassName = 'h-80 sm:h-96',
  title = 'Live courier & delivery map',
}: LiveTrackingMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const destinationMarkerRef = useRef<L.Marker | null>(null);
  const courierMarkerRef = useRef<L.Marker | null>(null);
  const accuracyCircleRef = useRef<L.Circle | null>(null);
  const hasFittedBoundsRef = useRef<boolean>(false);

  const [tileDegraded, setTileDegraded] = useState(false);

  const tileUrl = useMemo(
    () => process.env.NEXT_PUBLIC_MAP_TILE_URL?.trim() || DEFAULT_OSM_TILE_URL,
    [],
  );
  const tileAttribution = useMemo(
    () => process.env.NEXT_PUBLIC_MAP_TILE_ATTRIBUTION?.trim() || DEFAULT_OSM_ATTRIBUTION,
    [],
  );

  const initialCenter = useMemo<[number, number]>(() => {
    if (latestLocation && showCourierMarker) {
      return [latestLocation.lat, latestLocation.lng];
    }
    if (destination) {
      const [lat, lng] = toLeafletLatLng(destination);
      return [lat, lng];
    }
    return [12.9716, 77.5946];
  }, [destination, latestLocation, showCourierMarker]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || mapRef.current) {
      return;
    }

    const map = L.map(container, {
      center: initialCenter,
      zoom: 14,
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

    return () => {
      map.remove();
      mapRef.current = null;
      destinationMarkerRef.current = null;
      courierMarkerRef.current = null;
      accuracyCircleRef.current = null;
      hasFittedBoundsRef.current = false;
    };
  }, [initialCenter, tileAttribution, tileUrl]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) {
      return;
    }

    if (destination) {
      const [destLat, destLng] = toLeafletLatLng(destination);
      const destLatLng: [number, number] = [destLat, destLng];
      if (!destinationMarkerRef.current) {
        destinationMarkerRef.current = L.marker(destLatLng, {
          icon: createDestinationIcon(),
          title: 'Delivery destination',
        })
          .bindTooltip('Drop-off destination')
          .addTo(map);
      } else {
        destinationMarkerRef.current.setLatLng(destLatLng);
      }
    } else if (destinationMarkerRef.current) {
      destinationMarkerRef.current.remove();
      destinationMarkerRef.current = null;
    }

    if (showCourierMarker && latestLocation) {
      const courierLatLng: [number, number] = [latestLocation.lat, latestLocation.lng];
      if (!courierMarkerRef.current) {
        courierMarkerRef.current = L.marker(courierLatLng, {
          icon: createCourierIcon(),
          title: 'Courier live location',
        })
          .bindTooltip('Courier location')
          .addTo(map);
      } else {
        courierMarkerRef.current.setLatLng(courierLatLng);
      }

      if (!accuracyCircleRef.current) {
        accuracyCircleRef.current = L.circle(courierLatLng, {
          radius: Math.max(5, latestLocation.accuracyMeters),
          color: '#0E7490',
          fillColor: '#0E7490',
          fillOpacity: 0.12,
          weight: 1.5,
        }).addTo(map);
      } else {
        accuracyCircleRef.current.setLatLng(courierLatLng);
        accuracyCircleRef.current.setRadius(Math.max(5, latestLocation.accuracyMeters));
      }
    } else {
      if (courierMarkerRef.current) {
        courierMarkerRef.current.remove();
        courierMarkerRef.current = null;
      }
      if (accuracyCircleRef.current) {
        accuracyCircleRef.current.remove();
        accuracyCircleRef.current = null;
      }
    }

    if (!hasFittedBoundsRef.current) {
      if (destination && showCourierMarker && latestLocation) {
        const [destLat, destLng] = toLeafletLatLng(destination);
        const bounds = L.latLngBounds([
          [destLat, destLng],
          [latestLocation.lat, latestLocation.lng],
        ]);
        map.fitBounds(bounds, { padding: [44, 44], maxZoom: 15 });
        hasFittedBoundsRef.current = true;
      } else if (showCourierMarker && latestLocation) {
        map.setView([latestLocation.lat, latestLocation.lng], 15, { animate: false });
        hasFittedBoundsRef.current = true;
      } else if (destination) {
        const [destLat, destLng] = toLeafletLatLng(destination);
        map.setView([destLat, destLng], 14, { animate: false });
        hasFittedBoundsRef.current = true;
      }
    }
  }, [destination, latestLocation, showCourierMarker]);

  const handleRecenter = (): void => {
    const map = mapRef.current;
    if (!map) {
      return;
    }
    if (destination && showCourierMarker && latestLocation) {
      const [destLat, destLng] = toLeafletLatLng(destination);
      const bounds = L.latLngBounds([
        [destLat, destLng],
        [latestLocation.lat, latestLocation.lng],
      ]);
      map.fitBounds(bounds, { padding: [44, 44], maxZoom: 15 });
    } else if (showCourierMarker && latestLocation) {
      map.setView([latestLocation.lat, latestLocation.lng], 15);
    } else if (destination) {
      const [destLat, destLng] = toLeafletLatLng(destination);
      map.setView([destLat, destLng], 14);
    }
  };

  return (
    <div className="space-y-2.5">
      {tileDegraded ? (
        <div
          role="status"
          className="flex items-start gap-2 rounded-lg border border-[#F6D3A8] bg-[#FEF6EE] px-3 py-2 text-xs text-[#7C4100]"
        >
          <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-[#8A4A00]" />
          <span>
            Map tiles could not load cleanly right now. Textual delivery status and location
            freshness below stay live.
          </span>
        </div>
      ) : null}

      <div className="relative">
        <div
          ref={containerRef}
          data-testid="live-tracking-map-canvas"
          aria-label={title}
          className={`relative z-0 w-full overflow-hidden rounded-xl border border-[#D8E4DE] bg-[#EBF5F0] ${heightClassName}`}
        />
        <button
          type="button"
          onClick={handleRecenter}
          className="absolute right-3 bottom-3 z-10 inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#D8E4DE] bg-white/95 px-3 text-xs font-semibold text-[#142B26] shadow-sm hover:border-[#075E46]"
        >
          <Crosshair aria-hidden="true" className="h-3.5 w-3.5 text-[#075E46]" />
          <span>Recenter</span>
        </button>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#3C5750]">
        <div className="flex flex-wrap items-center gap-4">
          {destination ? (
            <span className="inline-flex items-center gap-1.5">
              <MapPin aria-hidden="true" className="h-3.5 w-3.5 text-[#075E46]" />
              <span>Drop-off pin</span>
            </span>
          ) : null}
          {showCourierMarker && latestLocation ? (
            <span className="qc-tabular inline-flex items-center gap-1.5 font-medium text-[#0E7490]">
              <Navigation aria-hidden="true" className="h-3.5 w-3.5" />
              <span>
                Courier ±{Math.round(latestLocation.accuracyMeters)}m · Seq #
                {latestLocation.sequence}
              </span>
            </span>
          ) : (
            <span>No active courier coordinates currently displayed.</span>
          )}
        </div>
        <span>Tiles: {tileAttribution}</span>
      </div>
    </div>
  );
}
