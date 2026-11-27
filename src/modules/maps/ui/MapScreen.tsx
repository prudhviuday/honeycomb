import { useEffect, useMemo, useState } from 'react';
import { Search, X, MapPin, Check, Navigation, Film, ChevronDown, ScanLine, Target } from 'lucide-react';
import { PointsIcon } from '@/components/points/PointsIndicator';
import { useAuth } from '@/application/state/AuthContext';
import { useCampaign } from '@/application/state/CampaignContext';
import { getLocations, getInteractionSources, getUserScans } from '@/modules/maps/api/mapsApi';
import { getLocationHeatmap } from '@/modules/maps/api/locationApi';
import { buildMapFeatures, calculateDistance, formatDistance, type MapFeature } from '@/modules/maps/logic/mapData';
import { MapLibreMap } from '@/modules/maps/ui/MapLibreMap';
import type { Campaign } from '@/modules/shared/types';
import type { Location, InteractionSource, Scan, HeatmapPoint } from '@/modules/maps/types';

interface Props {
  onNavigate?: (tab: 'scanner') => void;
}

export function MapScreen({ onNavigate }: Props) {
  const { user } = useAuth();
  const { campaigns, activeCampaign } = useCampaign();
  const [selectedCampaign, setSelectedCampaign] = useState<Campaign | null>(activeCampaign);
  const [features, setFeatures] = useState<MapFeature[]>([]);
  const [activityScans, setActivityScans] = useState<Scan[]>([]);
  const [generalHeatmap, setGeneralHeatmap] = useState<HeatmapPoint[]>([]);
  const [campaignHeatmap, setCampaignHeatmap] = useState<HeatmapPoint[]>([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<MapFeature | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [moviePickerOpen, setMoviePickerOpen] = useState(false);
  const [userLoc, setUserLoc] = useState<{ lng: number; lat: number } | null>(null);
  const [query, setQuery] = useState('');
  const [locationVersion, setLocationVersion] = useState(0);
  const [recenterVersion, setRecenterVersion] = useState(0);
  const [heatIntensityScale, setHeatIntensityScale] = useState(1);
  const [zoomFalloffSpeed, setZoomFalloffSpeed] = useState(1 / 3);
  const [heatRadiusScale, setHeatRadiusScale] = useState(2 / 7);
  const [heatZoomRadiusGrowth, setHeatZoomRadiusGrowth] = useState(0.5);
  const [heatControlsOpen, setHeatControlsOpen] = useState(false);

  useEffect(() => {
    if (activeCampaign && !selectedCampaign) setSelectedCampaign(activeCampaign);
  }, [activeCampaign, selectedCampaign]);

  useEffect(() => {
    if (selectedCampaign && user) {
      (async () => {
        setLoading(true);
        setSelected(null);
        setPanelOpen(false);
        try {
          // Keep the map usable when one optional request (especially the
          // heatmap RPC) fails. A single rejected request must not erase all
          // venue markers and otherwise-successful map data.
          const [
            locationsResult,
            sourcesResult,
            scansResult,
            generalPointsResult,
            campaignPointsResult,
          ] = await Promise.allSettled([
            getLocations(selectedCampaign.id),
            getInteractionSources(selectedCampaign.id),
            getUserScans(selectedCampaign.id, user.id),
            getLocationHeatmap(null),
            getLocationHeatmap(selectedCampaign.id),
          ]);

          const locs = locationsResult.status === 'fulfilled' ? locationsResult.value : [];
          const srcs = sourcesResult.status === 'fulfilled' ? sourcesResult.value : [];
          const userScans = scansResult.status === 'fulfilled' ? scansResult.value : [];
          const generalPoints = generalPointsResult.status === 'fulfilled' ? generalPointsResult.value : [];
          const campaignPoints = campaignPointsResult.status === 'fulfilled' ? campaignPointsResult.value : [];

          if (locationsResult.status === 'rejected') console.warn('[Map] Locations failed to load:', locationsResult.reason);
          if (sourcesResult.status === 'rejected') console.warn('[Map] Interaction sources failed to load:', sourcesResult.reason);
          if (scansResult.status === 'rejected') console.warn('[Map] User scans failed to load:', scansResult.reason);
          if (generalPointsResult.status === 'rejected') console.warn('[Map] General heatmap failed to load:', generalPointsResult.reason);
          if (campaignPointsResult.status === 'rejected') console.warn('[Map] Campaign heatmap failed to load:', campaignPointsResult.reason);

          setActivityScans(userScans);
          setGeneralHeatmap(generalPoints);
          setCampaignHeatmap(campaignPoints);
          setFeatures(buildMapFeatures(locs, srcs, userScans));
        } catch (error) {
          console.error('[Map] Failed to prepare map data:', error);
          setFeatures([]);
        } finally {
          setLoading(false);
        }
      })();
    } else {
      setLoading(false);
    }
  }, [selectedCampaign, user, locationVersion]);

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

  const handleMarkerClick = (feature: MapFeature) => {
    setSelected(feature);
    setPanelOpen(true);
  };
  const handleMapClick = () => setPanelOpen(false);
  const recenter = () => {
    if (userLoc) setRecenterVersion((value) => value + 1);
  };

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6">
        <div className="w-6 h-6 border-2 border-gold border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  const selectedDist = selected && userLoc
    ? calculateDistance(userLoc.lat, userLoc.lng, selected.location.latitude, selected.location.longitude)
    : null;

  return (
    <div className="relative cinema-map h-[100dvh] overflow-hidden">
      <MapLibreMap
        cinemaStyle
        features={visibleFeatures}
        activityScans={activityScans}
        generalHeatmap={generalHeatmap}
        campaignHeatmap={campaignHeatmap}
        userLocation={userLoc}
        fitFeatures={!userLoc && !q}
        recenterVersion={recenterVersion}
        onMarkerClick={handleMarkerClick}
        onMapClick={handleMapClick}
        heatIntensityScale={heatIntensityScale}
        zoomFalloffSpeed={zoomFalloffSpeed}
        heatRadiusScale={heatRadiusScale}
        heatZoomRadiusGrowth={heatZoomRadiusGrowth}
      />

      <div className="cinema-map-tools absolute z-10 pointer-events-none space-y-2">
        <div className="cinema-map-panel rounded-xl px-3 py-2 pointer-events-auto">
          <button
            type="button"
            onClick={() => setMoviePickerOpen((open) => !open)}
            aria-expanded={moviePickerOpen}
            className="w-full min-h-11 flex items-center gap-3 text-left"
          >
            <div className="w-8 h-8 rounded-lg bg-bg-elevated flex items-center justify-center flex-shrink-0">
              <Film className="w-4 h-4 text-gold" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-xs text-text-muted ">Campaign</p>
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
                      setMoviePickerOpen(false);
                      setQuery('');
                    }}
                    className={`w-full flex items-center gap-3 rounded-lg px-2 py-2 text-left ${isSelected ? 'bg-gold/10' : 'hover:bg-white/5'}`}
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
                      <p className="text-xs text-text-subtle truncate">{campaign.title}</p>
                    </div>
                    {isSelected && <Check className="w-3.5 h-3.5 text-gold flex-shrink-0" />}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="cinema-map-panel rounded-lg h-12 px-3 flex items-center gap-2 pointer-events-auto">
          <Search className="w-4 h-4 text-text-muted flex-shrink-0" />
          <input
            type="search"
            aria-label="Search locations"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search locations"
            className="flex-1 min-w-0 bg-transparent text-sm text-text-primary placeholder:text-text-subtle outline-none"
          />
          {query ? (
            <button type="button" aria-label="Clear search" onClick={() => setQuery('')} className="w-9 h-9 rounded-lg flex items-center justify-center text-text-muted">
              <X className="w-4 h-4" />
            </button>
          ) : (
            <span className="text-xs text-text-muted px-2 whitespace-nowrap">{scannedCount}/{features.length} explored</span>
          )}
        </div>

        <div>
          <button
            type="button"
            onClick={() => setHeatControlsOpen((open) => !open)}
            aria-expanded={heatControlsOpen}
            className="pointer-events-auto flex min-h-11 items-center gap-2 rounded-lg cinema-map-panel px-3 text-xs"
          >
            <span className="inline-block w-2 h-2 rounded-full bg-gold" />
            Heatmap settings
            <ChevronDown className={`w-3.5 h-3.5 text-text-muted transition-transform ${heatControlsOpen ? 'rotate-180' : ''}`} />
          </button>

          {heatControlsOpen && (
            <div className="pointer-events-auto mt-2 cinema-map-panel rounded-xl p-3 space-y-3">
              <div>
                <div className="flex items-center justify-between gap-3 mb-1">
                  <label htmlFor="heat-intensity-scale" className="text-xs text-text-muted ">Intensity</label>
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
                  className="w-full accent-gold"
                />
                <div className="flex justify-between text-xs text-text-subtle"><span>Off (0)</span><span>Full intensity (1)</span></div>
              </div>

              <div>
                <div className="flex items-center justify-between gap-3 mb-1">
                  <label htmlFor="heat-zoom-falloff" className="text-xs text-text-muted ">Fade when zooming out</label>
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
                <div className="flex justify-between text-xs text-text-subtle"><span>Gentle (0)</span><span>Fast fade (1)</span></div>
              </div>

              <div>
                <div className="flex items-center justify-between gap-3 mb-1">
                  <label htmlFor="heat-radius-scale" className="text-xs text-text-muted ">Point radius</label>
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
                <div className="flex justify-between text-xs text-text-subtle"><span>Compact (0.2×)</span><span>Wide (3×)</span></div>
              </div>

              <div>
                <div className="flex items-center justify-between gap-3 mb-1">
                  <label htmlFor="heat-zoom-radius-growth" className="text-xs text-text-muted ">Radius growth on zoom out</label>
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
                  className="w-full accent-gold"
                />
                <div className="flex justify-between text-xs text-text-subtle"><span>Same radius at all zooms</span><span>Much larger at country zoom</span></div>
              </div>

              <div className="flex items-center justify-between border-t border-white/10 pt-2">
                <p className="text-xs text-text-subtle">Live preview · street-level neon colors unchanged</p>
                <button
                  type="button"
                  onClick={() => { setHeatIntensityScale(1); setZoomFalloffSpeed(1 / 3); setHeatRadiusScale(2 / 7); setHeatZoomRadiusGrowth(0.5); }}
                  className="min-h-9 px-2 text-xs text-text-primary hover:underline"
                >Reset</button>
              </div>
            </div>
          )}
        </div>
        {!panelOpen && nearbyCount > 0 && (
          <div className="cinema-map-panel rounded-lg px-3 py-2 flex w-fit items-center gap-2">
            <Target className="w-3.5 h-3.5 text-gold flex-shrink-0" />
            <p className="text-xs text-text-primary"><span className="text-gold font-medium">{nearbyCount}</span> {nearbyCount === 1 ? 'mission' : 'missions'} nearby</p>
          </div>
        )}
      </div>

      <button type="button" aria-label="Center on my location" onClick={recenter} className="cinema-map-recenter absolute z-10 w-11 h-11 cinema-map-panel rounded-lg flex items-center justify-center">
        <Navigation className="w-4 h-4 text-gold" />
      </button>

      {!panelOpen && (
        <div className="cinema-map-legend absolute z-10 pointer-events-none">
          <div className="cinema-map-panel rounded-xl px-4 py-3 flex items-center justify-between pointer-events-auto">
            <div>
              <p className="text-xs text-text-muted">{features.length} locations</p>
              <p className="text-sm text-text-primary font-medium">{scannedCount} explored</p>
            </div>
            <div className="flex items-center gap-2">
              <div className="w-2 h-2 rounded-full bg-gold" /><span className="text-xs text-text-muted">Available</span>
              <div className="w-2 h-2 rounded-full bg-emerald-500 ml-1.5" /><span className="text-xs text-text-muted">Done</span>
            </div>
          </div>
        </div>
      )}

      {panelOpen && selected && (
        <div className="absolute inset-0 z-50" onClick={() => setPanelOpen(false)}>
          <div className="absolute inset-0 bg-black/60" />
          <div className="cinema-map-detail cinema-map-panel absolute rounded-t-2xl max-h-[72%] overflow-y-auto no-scrollbar" onClick={(e) => e.stopPropagation()}>
            <div className="sticky top-0 bg-bg-secondary pt-3 pb-2 z-10"><div className="w-10 h-1 bg-white/15 rounded-full mx-auto" /></div>
            <div className="px-5 pb-6">
              <div className="flex items-start justify-between mb-4">
                <div className="flex-1">
                  <p className="text-xs text-gold mb-1.5">{selected.category === 'activation' && 'Movie campaign'}{selected.category === 'reward' && 'Reward location'}{selected.category === 'mission' && 'Mission'}{selected.category === 'venue' && 'Venue'}</p>
                  <h3 className="font-display text-xl text-text-primary leading-tight">{selected.location.name}</h3>
                  <p className="text-xs text-text-muted mt-1">{selected.location.address}</p>
                </div>
                <button type="button" aria-label="Close location" onClick={() => setPanelOpen(false)} className="text-text-muted hover:text-text-primary w-11 h-11 grid place-items-center"><X className="w-5 h-5" /></button>
              </div>
              {selectedDist !== null && <div className="flex items-center gap-2 mb-4 text-text-subtle"><Navigation className="w-3.5 h-3.5" /><span className="text-xs">{formatDistance(selectedDist)}</span></div>}
              <div className="mb-5">
                {selected.isScanned ? (
                  <div className="inline-flex flex-wrap items-center gap-2 px-3 py-1.5 rounded-full bg-emerald-500/10 border border-emerald-500/20">
                    <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    <span className="text-xs text-emerald-400 font-medium">Mission completed</span>
                    <span className="inline-flex items-center gap-1 text-xs text-emerald-400 font-semibold">
                      <PointsIcon scope="campaign" size="xs" /> +{selected.totalPoints} pts
                    </span>
                  </div>
                ) : (
                  <div className="inline-flex flex-wrap items-center gap-2 px-3 py-1.5 rounded-full bg-gold/10 border border-gold/20">
                    <span className="text-xs text-gold font-medium">Mission available</span>
                    <span className="inline-flex items-center gap-1 text-xs text-gold font-semibold">
                      <PointsIcon scope="campaign" size="xs" /> +{selected.totalPoints} pts
                    </span>
                  </div>
                )}
              </div>
              {selected.sources.length > 0 && (
                <div className="space-y-px mb-5">
                  <p className="text-xs text-text-subtle mb-3">Scan points</p>
                  {selected.sources.map((src) => {
                    const isScanned = selected.isScanned && src.location_id === selected.location.id;
                    return <div key={src.id} className="flex items-center justify-between py-3 hairline-b last:border-b-0"><div className="flex items-center gap-3"><div className={`w-8 h-8 rounded-full flex items-center justify-center ${isScanned ? 'bg-emerald-500/15' : 'bg-gold/10'}`}>{isScanned ? <Check className="w-4 h-4 text-emerald-400" /> : <MapPin className="w-4 h-4 text-gold" />}</div><div><p className="text-sm text-text-primary">{src.name}</p><p className="text-xs text-text-subtle capitalize">{src.source_type}</p></div></div><span className="inline-flex items-center gap-1 font-display text-base text-gold"><PointsIcon scope="campaign" size="xs" />+{src.points}</span></div>;
                  })}
                </div>
              )}
              <button onClick={() => { setPanelOpen(false); onNavigate?.('scanner'); }} className="cinema-primary w-full flex items-center justify-center gap-2">{selected.isScanned ? 'Already scanned' : 'Scan here'}{!selected.isScanned && <ScanLine className="w-4 h-4" />}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
