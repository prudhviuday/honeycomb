import { useEffect, useMemo, useState } from 'react';
import { Search, X, MapPin, Check, Navigation, Film, ChevronDown, ScanLine, Target } from 'lucide-react';
import { PointsIcon } from '@/components/points/PointsIndicator';
import { useAuth } from '@/application/state/AuthContext';
import { useCampaign } from '@/application/state/CampaignContext';
import { getLocations, getInteractionSources, getUserScans } from '@/modules/maps/api/mapsApi';
import { getLocationHeatmap } from '@/modules/maps/api/locationApi';
import { demoHeatmapCities, demoLocationsPerBatch, generateDemoHeatmap, type DemoHeatmapCity } from '@/modules/maps/logic/demoHeatmap';
import { buildMapFeatures, calculateDistance, formatDistance, type MapFeature } from '@/modules/maps/logic/mapData';
import { MapLibreMap } from '@/modules/maps/ui/MapLibreMap';
import type { Campaign } from '@/modules/shared/types';
import type { Scan, HeatmapPoint } from '@/modules/maps/types';
import './map-layout.css';

interface Props {
  onNavigate?: (tab: 'scanner') => void;
}

const NO_VENUES: MapFeature[] = [];
const NO_HEAT: HeatmapPoint[] = [];
const NO_SCANS: Scan[] = [];

interface MapResult<T> {
  key: string;
  data: T;
  failed: boolean;
}

function resolvedMapData<T>(result: PromiseSettledResult<T>, fallback: T, name: string): T {
  if (result.status === 'fulfilled') return result.value;
  console.warn(`[Map] ${name} failed to load:`, result.reason);
  return fallback;
}

export function MapScreen({ onNavigate }: Props) {
  const { user } = useAuth();
  const { campaigns, activeCampaign } = useCampaign();
  const [selectedCampaign, setSelectedCampaign] = useState<Campaign | null>(activeCampaign);
  const [venueResult, setVenueResult] = useState<MapResult<{ features: MapFeature[]; scans: Scan[] }>>();
  const [generalHeatResult, setGeneralHeatResult] = useState<MapResult<HeatmapPoint[]>>();
  const [campaignHeatResult, setCampaignHeatResult] = useState<MapResult<HeatmapPoint[]>>();
  const [selectedVenueId, setSelectedVenueId] = useState<string | null>(null);
  const [moviePickerOpen, setMoviePickerOpen] = useState(false);
  const [userLoc, setUserLoc] = useState<{ lng: number; lat: number } | null>(null);
  const [query, setQuery] = useState('');
  const [locationVersion, setLocationVersion] = useState(0);
  const [heatIntensityScale, setHeatIntensityScale] = useState(1);
  const [zoomFalloffSpeed, setZoomFalloffSpeed] = useState(1 / 3);
  const [heatRadiusScale, setHeatRadiusScale] = useState(2 / 7);
  const [heatZoomRadiusGrowth, setHeatZoomRadiusGrowth] = useState(0.5);
  const [heatControlsOpen, setHeatControlsOpen] = useState(false);
  const [demoPoints, setDemoPoints] = useState<HeatmapPoint[] | null>(null);
  const [demoCity, setDemoCity] = useState<DemoHeatmapCity>();
  const campaignId = selectedCampaign?.id;
  const userId = user?.id;
  const generalKey = campaignId && userId ? `${userId}:${locationVersion}` : undefined;
  const campaignKey = generalKey && `${campaignId}:${generalKey}`;

  useEffect(() => {
    if (activeCampaign && !selectedCampaign) setSelectedCampaign(activeCampaign);
  }, [activeCampaign, selectedCampaign]);

  useEffect(() => {
    if (!campaignId || !userId || !campaignKey) return;
    let current = true;

    void Promise.allSettled([
      getLocations(campaignId),
      getInteractionSources(campaignId),
      getUserScans(campaignId, userId),
    ]).then(([locations, sources, scans]) => {
      if (!current) return;
      const userScans = resolvedMapData(scans, NO_SCANS, 'User scans');
      setVenueResult({
        key: campaignKey,
        data: {
          features: buildMapFeatures(
            resolvedMapData(locations, [], 'Locations'),
            resolvedMapData(sources, [], 'Interaction sources'),
            userScans,
          ),
          scans: userScans,
        },
        failed: locations.status === 'rejected',
      });
    }).catch((error: unknown) => {
      if (!current) return;
      console.error('[Map] Failed to prepare campaign locations:', error);
      setVenueResult({ key: campaignKey, data: { features: NO_VENUES, scans: NO_SCANS }, failed: true });
    });

    void getLocationHeatmap(campaignId).then(
      (data) => { if (current) setCampaignHeatResult({ key: campaignKey, data, failed: false }); },
      (error) => {
        if (!current) return;
        console.warn('[Map] Campaign heatmap failed to load:', error);
        setCampaignHeatResult({ key: campaignKey, data: NO_HEAT, failed: true });
      },
    );

    return () => { current = false; };
  }, [campaignId, userId, campaignKey]);

  useEffect(() => {
    if (!generalKey) return;
    let current = true;
    void getLocationHeatmap(null).then(
      (data) => { if (current) setGeneralHeatResult({ key: generalKey, data, failed: false }); },
      (error) => {
        if (!current) return;
        console.warn('[Map] General heatmap failed to load:', error);
        setGeneralHeatResult({ key: generalKey, data: NO_HEAT, failed: true });
      },
    );
    return () => { current = false; };
  }, [generalKey]);

  useEffect(() => {
    const handleLocationUpdated = () => setLocationVersion((value) => value + 1);
    window.addEventListener('honeycomb:location-updated', handleLocationUpdated);
    return () => window.removeEventListener('honeycomb:location-updated', handleLocationUpdated);
  }, []);

  useEffect(() => {
    if (navigator.geolocation) {
      navigator.geolocation.getCurrentPosition(
        (pos) => setUserLoc({ lng: pos.coords.longitude, lat: pos.coords.latitude }),
        () => setUserLoc(null),
        { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 },
      );
    } else {
      setUserLoc(null);
    }
  }, []);

  const venues = venueResult?.key === campaignKey ? venueResult : undefined;
  const general = generalHeatResult?.key === generalKey ? generalHeatResult : undefined;
  const campaignHeat = campaignHeatResult?.key === campaignKey ? campaignHeatResult : undefined;
  const features = venues?.data.features ?? NO_VENUES;
  const activityScans = venues?.data.scans ?? NO_SCANS;
  const generalHeatmap = general?.data ?? NO_HEAT;
  const campaignHeatmap = campaignHeat?.data ?? NO_HEAT;
  const loadingVenues = Boolean(campaignKey && !venues);
  const loadingHeat = Boolean(campaignKey && (!general || !campaignHeat));
  const selected = features.find((feature) => feature.id === selectedVenueId);
  const scannedCount = features.filter((f) => f.isScanned).length;
  const nearbyCount = userLoc
    ? features.filter((f) => calculateDistance(userLoc.lat, userLoc.lng, f.location.latitude, f.location.longitude) < 5 && !f.isScanned).length
    : 0;
  const q = query.trim().toLowerCase();
  const visibleFeatures = q
    ? features.filter((f) => `${f.location?.name ?? ''} ${f.location?.address ?? ''}`.toLowerCase().includes(q))
    : features;

  const movieOptions = useMemo(() => {
    const seen = new Set<string>();
    return campaigns.filter((campaign) => {
      if (seen.has(campaign.id)) return false;
      seen.add(campaign.id);
      return true;
    });
  }, [campaigns]);

  const handleMarkerClick = (feature: MapFeature) => setSelectedVenueId(feature.id);
  const handleMapClick = () => setSelectedVenueId(null);
  const addDemoLocations = () => {
    setDemoPoints((current) => {
      const existing = current ?? [];
      const batch = generateDemoHeatmap(existing.length / demoLocationsPerBatch);
      return [...existing, ...batch];
    });
    if (!demoPoints) {
      setHeatIntensityScale(1);
      setHeatControlsOpen(false);
    }
  };

  const firstVenue = features[0]?.location;
  const campaignCenter = firstVenue && { lng: firstVenue.longitude, lat: firstVenue.latitude };
  const selectedDist = selected && userLoc
    ? calculateDistance(userLoc.lat, userLoc.lng, selected.location.latitude, selected.location.longitude)
    : null;
  const hasLiveHeat = generalHeatmap.length > 0 || campaignHeatmap.length > 0;

  return (
    <div className="map-view relative h-screen pb-20 overflow-hidden">
      <div className="map-view__canvas absolute inset-0">
        <MapLibreMap
          nightStreets
          campaignId={campaignId}
          campaignCenter={campaignCenter}
          demoHeatmap={demoPoints !== null}
          demoCity={demoCity}
          features={demoPoints ? NO_VENUES : visibleFeatures}
          activityScans={activityScans}
          generalHeatmap={demoPoints ?? generalHeatmap}
          campaignHeatmap={demoPoints ?? campaignHeatmap}
          userLocation={demoPoints ? null : userLoc}
          onMarkerClick={handleMarkerClick}
          onMapClick={handleMapClick}
          heatIntensityScale={heatIntensityScale}
          zoomFalloffSpeed={zoomFalloffSpeed}
          heatRadiusScale={heatRadiusScale}
          heatZoomRadiusGrowth={heatZoomRadiusGrowth}
        />
      </div>

      <div className="map-view__controls absolute top-0 left-0 right-0 p-4 z-10 pointer-events-none space-y-2">
        {demoPoints ? (
          <div className="glass-strong hairline rounded-[14px] p-3 pointer-events-auto shadow-lg shadow-black/40">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-pink-200">Demo heatmap</h2>
              <button
                type="button"
                className="px-2 py-1 text-xs text-text-primary rounded-lg bg-white/10"
                onClick={() => { setDemoPoints(null); setDemoCity(undefined); }}
              >
                Back to live map
              </button>
            </div>
            <label htmlFor="demo-heatmap-city" className="sr-only">Explore a demo city</label>
            <select
              id="demo-heatmap-city"
              value={demoCity?.name ?? ''}
              className="mt-2 w-full rounded-lg bg-bg-secondary px-3 py-2 text-sm text-text-primary"
              onChange={(event) => setDemoCity(demoHeatmapCities.find((city) => city.name === event.target.value))}
            >
              <option value="">India overview</option>
              {demoHeatmapCities.map((city) => <option key={city.name}>{city.name}</option>)}
            </select>
          </div>
        ) : (
          <>
        <div className="glass-strong hairline rounded-[14px] px-3 py-2 pointer-events-auto shadow-lg shadow-black/40">
          <button
            type="button"
            onClick={() => setMoviePickerOpen((open) => !open)}
            className="w-full flex items-center gap-3 text-left"
          >
            <div className="w-8 h-8 rounded-[9px] bg-accent/15 flex items-center justify-center flex-shrink-0">
              <Film className="w-4 h-4 text-gold" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-[9px] text-text-muted uppercase tracking-[0.18em]">Map campaign</p>
              <p className="text-sm text-text-primary font-medium truncate">
                {selectedCampaign?.movie_title || selectedCampaign?.title || 'Select a movie'}
              </p>
            </div>
            <ChevronDown className={`w-4 h-4 text-text-muted transition-transform ${moviePickerOpen ? 'rotate-180' : ''}`} />
          </button>

          {moviePickerOpen && (
            <div className="mt-2 pt-2 border-t border-white/10 max-h-56 overflow-y-auto no-scrollbar">
              {movieOptions.length === 0 ? (
                <p className="text-xs text-text-muted py-3 px-1">No active movie campaigns.</p>
              ) : movieOptions.map((campaign) => {
                const isSelected = campaign.id === selectedCampaign?.id;
                return (
                  <button
                    key={campaign.id}
                    type="button"
                    onClick={() => {
                      setSelectedCampaign(campaign);
                      setSelectedVenueId(null);
                      setMoviePickerOpen(false);
                      setQuery('');
                    }}
                    className={`w-full flex items-center gap-3 rounded-[10px] px-2.5 py-2.5 text-left ${isSelected ? 'bg-gold/10' : 'hover:bg-white/5'}`}
                  >
                    <div className={`w-8 h-8 rounded-full overflow-hidden flex-shrink-0 ${isSelected ? 'ring-1 ring-gold/50' : ''}`}>
                      {campaign.hero_image_url ? (
                        <img src={campaign.hero_image_url} alt="" className="w-full h-full object-cover" />
                      ) : (
                        <div className="w-full h-full bg-white/10 flex items-center justify-center"><Film className="w-3.5 h-3.5 text-text-muted" /></div>
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-xs text-text-primary truncate">{campaign.movie_title || campaign.title}</p>
                      <p className="text-[10px] text-text-subtle truncate">{campaign.title}</p>
                    </div>
                    {isSelected && <Check className="w-3.5 h-3.5 text-gold flex-shrink-0" />}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="glass-strong hairline rounded-full h-11 pl-4 pr-2 flex items-center gap-2.5 pointer-events-auto shadow-lg shadow-black/40">
          <Search className="w-4 h-4 text-text-muted flex-shrink-0" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search locations"
            className="flex-1 min-w-0 bg-transparent text-sm text-text-primary placeholder:text-text-subtle outline-none"
          />
          {query ? (
            <button onClick={() => setQuery('')} className="w-7 h-7 rounded-full flex items-center justify-center text-text-muted">
              <X className="w-4 h-4" />
            </button>
          ) : (
            <span className="text-[10px] text-text-muted px-2 whitespace-nowrap">
              {loadingVenues ? 'Loading locations…' : `${scannedCount}/${features.length} explored`}
            </span>
          )}
        </div>

          </>
        )}

        <div className="pointer-events-auto">
          <div className="flex justify-between items-center gap-2">
            {(demoPoints || (!loadingHeat && !hasLiveHeat)) && (
              <button
                type="button"
                className="rounded-full bg-pink-950/95 border border-pink-400/35 px-3 py-2 text-[11px] font-semibold text-pink-100 shadow-lg shadow-black/30"
                onClick={addDemoLocations}
              >
                {demoPoints ? `Add ${demoLocationsPerBatch} locations` : 'Generate demo heatmap'}
              </button>
            )}
          <button
            type="button"
            onClick={() => setHeatControlsOpen((open) => !open)}
            aria-expanded={heatControlsOpen}
            className="ml-auto flex items-center gap-2 rounded-full glass-strong hairline px-3 py-2 text-[11px] text-text-primary shadow-lg shadow-black/30"
          >
            <span className="inline-block w-2 h-2 rounded-full bg-fuchsia-400 shadow-[0_0_8px_rgba(217,70,239,0.9)]" />
            Neon heat controls
            <ChevronDown className={`w-3.5 h-3.5 text-text-muted transition-transform ${heatControlsOpen ? 'rotate-180' : ''}`} />
          </button>
          </div>

          {heatControlsOpen && (
            <div className="mt-2 glass-strong hairline rounded-[14px] p-3 shadow-xl shadow-black/40 space-y-3">
              <p className="text-xs text-text-muted">Adjust the activity highlights.</p>
              <div>
                <div className="flex items-center justify-between gap-3 mb-1">
                  <label htmlFor="heat-intensity-scale" className="text-[10px] text-text-muted uppercase tracking-wide">Overall intensity</label>
                  <span className="text-xs text-text-primary font-semibold tabular-nums">{heatIntensityScale.toFixed(2)}</span>
                </div>
                <input
                  id="heat-intensity-scale"
                  type="range"
                  min="0"
                  max="1"
                  step="0.01"
                  value={heatIntensityScale}
                  onChange={(event) => setHeatIntensityScale(Number(event.target.value))}
                  className="w-full accent-fuchsia-400"
                />
                <div className="flex justify-between text-[9px] text-text-subtle"><span>Off (0)</span><span>Full intensity (1)</span></div>
              </div>

              <div>
                <div className="flex items-center justify-between gap-3 mb-1">
                  <label htmlFor="heat-zoom-falloff" className="text-[10px] text-text-muted uppercase tracking-wide">Zoom-out falloff speed</label>
                  <span className="text-xs text-text-primary font-semibold tabular-nums">{zoomFalloffSpeed.toFixed(2)}</span>
                </div>
                <input
                  id="heat-zoom-falloff"
                  type="range"
                  min="0"
                  max="1"
                  step="0.01"
                  value={zoomFalloffSpeed}
                  onChange={(event) => setZoomFalloffSpeed(Number(event.target.value))}
                  className="w-full accent-cyan-400"
                />
                <div className="flex justify-between text-[9px] text-text-subtle"><span>Gentle (0)</span><span>Fast fade (1)</span></div>
              </div>

              <div>
                <div className="flex items-center justify-between gap-3 mb-1">
                  <label htmlFor="heat-radius-scale" className="text-[10px] text-text-muted uppercase tracking-wide">Heat point radius</label>
                  <span className="text-xs text-text-primary font-semibold tabular-nums">{(0.2 + heatRadiusScale * 2.8).toFixed(2)}×</span>
                </div>
                <input
                  id="heat-radius-scale"
                  type="range"
                  min="0"
                  max="1"
                  step="0.01"
                  value={heatRadiusScale}
                  onChange={(event) => setHeatRadiusScale(Number(event.target.value))}
                  className="w-full accent-orange-400"
                />
                <div className="flex justify-between text-[9px] text-text-subtle"><span>Compact (0.2×)</span><span>Wide (3×)</span></div>
              </div>

              <div>
                <div className="flex items-center justify-between gap-3 mb-1">
                  <label htmlFor="heat-zoom-radius-growth" className="text-[10px] text-text-muted uppercase tracking-wide">Radius growth when zooming out</label>
                  <span className="text-xs text-text-primary font-semibold tabular-nums">{heatZoomRadiusGrowth.toFixed(2)}</span>
                </div>
                <input
                  id="heat-zoom-radius-growth"
                  type="range"
                  min="0"
                  max="1"
                  step="0.01"
                  value={heatZoomRadiusGrowth}
                  onChange={(event) => setHeatZoomRadiusGrowth(Number(event.target.value))}
                  className="w-full accent-fuchsia-400"
                />
                <div className="flex justify-between text-[9px] text-text-subtle"><span>Same radius at all zooms</span><span>Much larger at country zoom</span></div>
              </div>

              <div className="flex items-center justify-between border-t border-white/10 pt-2">
                <p className="text-[9px] text-text-subtle">Live preview · street-level neon colors unchanged</p>
                <button
                  type="button"
                  onClick={() => { setHeatIntensityScale(1); setZoomFalloffSpeed(1 / 3); setHeatRadiusScale(2 / 7); setHeatZoomRadiusGrowth(0.5); }}
                  className="text-[10px] text-cyan-300 hover:text-cyan-200"
                >Reset</button>
              </div>
            </div>
          )}
        </div>
      </div>

      {!demoPoints && !selected && nearbyCount > 0 && (
        <div className="map-view__nearby absolute top-28 left-4 right-4 z-10 pointer-events-none">
          <div className="glass rounded-[10px] px-3 py-2 flex items-center gap-2 animate-fade-in">
            <Target className="w-3.5 h-3.5 text-gold flex-shrink-0" />
            <p className="text-[11px] text-text-primary"><span className="text-gold font-medium">{nearbyCount}</span> {nearbyCount === 1 ? 'mission' : 'missions'} nearby</p>
          </div>
        </div>
      )}

      {!selected && (
        <div className="map-view__legend absolute bottom-24 left-4 right-4 z-10 pointer-events-none">
          {demoPoints ? (
            <div className="glass-strong rounded-[12px] px-4 py-3">
              <p role="status" className="text-sm font-medium text-pink-100">{demoPoints.length.toLocaleString()} sample locations across {demoHeatmapCities.length} cities</p>
              <div className="map-view__heat-key">
                <span>Less activity</span><span aria-hidden="true" /><span>More activity</span>
              </div>
            </div>
          ) : (
          <div className="glass-strong rounded-[12px] px-4 py-3 flex items-center justify-between pointer-events-auto">
            <div>
              <p className="text-[10px] text-text-muted uppercase tracking-wide" role="status">
                {loadingVenues ? 'Loading campaign locations…' : venues?.failed ? 'Locations unavailable' : `${features.length} locations`}
              </p>
              {!loadingVenues && !venues?.failed && <p className="text-sm text-text-primary font-medium">{scannedCount} explored</p>}
              <p className="mt-0.5 text-[10px] text-pink-200" role="status">
                {hasLiveHeat ? 'Bright areas show nearby campaign activity' : loadingHeat ? 'Loading activity heat…'
                  : general?.failed || campaignHeat?.failed ? 'Activity heat unavailable' : 'No recent activity for the heatmap'}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <div className="w-2 h-2 rounded-full bg-gold" /><span className="text-[10px] text-text-muted">Available</span>
              <div className="w-2 h-2 rounded-full bg-emerald-500 ml-1.5" /><span className="text-[10px] text-text-muted">Done</span>
            </div>
          </div>
          )}
        </div>
      )}

      {selected && (
        <div className="map-view__details fixed inset-0 z-50 max-w-lg mx-auto" onClick={handleMapClick}>
          <div className="absolute inset-0 bg-black/40 animate-fade-in" />
          <div className="map-view__place absolute bottom-0 left-0 right-0 bg-bg-secondary rounded-t-[16px] hairline-t animate-slide-up max-h-[72%] overflow-y-auto no-scrollbar" onClick={(e) => e.stopPropagation()}>
            <div className="sticky top-0 bg-bg-secondary pt-3 pb-2 z-10"><div className="w-10 h-1 bg-white/15 rounded-full mx-auto" /></div>
            <div className="px-5 pb-6">
              <div className="flex items-start justify-between mb-4">
                <div className="flex-1">
                  <p className="text-[10px] text-gold uppercase tracking-[0.2em] mb-1.5">{selected.category === 'activation' && 'Movie Campaign'}{selected.category === 'reward' && 'Reward Location'}{selected.category === 'mission' && 'Mission'}{selected.category === 'venue' && 'Venue'}</p>
                  <h3 className="font-display text-xl text-text-primary leading-tight">{selected.location.name}</h3>
                  <p className="text-xs text-text-muted mt-1">{selected.location.address}</p>
                  {selected.location.description && <p className="text-sm text-text-muted mt-2">{selected.location.description}</p>}
                </div>
                <button onClick={handleMapClick} aria-label="Close location details" className="text-text-subtle hover:text-text-primary mt-1"><X className="w-5 h-5" /></button>
              </div>
              {selectedDist !== null && <div className="flex items-center gap-2 mb-4 text-text-subtle"><Navigation className="w-3.5 h-3.5" /><span className="text-[11px]">{formatDistance(selectedDist)}</span></div>}
              <div className="mb-5">
                {selected.isScanned ? (
                  <div className="inline-flex flex-wrap items-center gap-2 px-3 py-1.5 rounded-full bg-emerald-500/10 border border-emerald-500/20">
                    <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    <span className="text-[11px] text-emerald-400 font-medium">Previously scanned here</span>
                    <span className="inline-flex items-center gap-1 text-[11px] text-emerald-400 font-semibold">
                      <PointsIcon scope="campaign" size="xs" /> +{selected.totalPoints} pts
                    </span>
                  </div>
                ) : (
                  <div className="inline-flex flex-wrap items-center gap-2 px-3 py-1.5 rounded-full bg-gold/10 border border-gold/20">
                    <span className="text-[11px] text-gold font-medium">Mission available</span>
                    <span className="inline-flex items-center gap-1 text-[11px] text-gold font-semibold">
                      <PointsIcon scope="campaign" size="xs" /> +{selected.totalPoints} pts
                    </span>
                  </div>
                )}
              </div>
              {selected.sources.length > 0 && (
                <div className="space-y-px mb-5">
                  <p className="text-[10px] text-text-subtle uppercase tracking-[0.2em] mb-3">Scan Points</p>
                  {selected.sources.map((src) => {
                    const isScanned = selected.scannedSourceIds.includes(src.id);
                    return <div key={src.id} className="flex items-center justify-between py-3 hairline-b last:border-b-0"><div className="flex items-center gap-3"><div className={`w-8 h-8 rounded-full flex items-center justify-center ${isScanned ? 'bg-emerald-500/15' : 'bg-gold/10'}`}>{isScanned ? <Check className="w-4 h-4 text-emerald-400" /> : <MapPin className="w-4 h-4 text-gold" />}</div><div><p className="text-sm text-text-primary">{src.name}</p><p className="text-[11px] text-text-subtle capitalize">{src.source_type}</p></div></div><span className="inline-flex items-center gap-1 font-display text-base text-gold"><PointsIcon scope="campaign" size="xs" />+{src.points}</span></div>;
                  })}
                </div>
              )}
              <button onClick={() => { handleMapClick(); onNavigate?.('scanner'); }} className="w-full py-3.5 bg-accent text-white font-semibold text-sm rounded-[10px] active:scale-[0.98] transition-transform flex items-center justify-center gap-2">Scan Here<ScanLine className="w-4 h-4" /></button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
