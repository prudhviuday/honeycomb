import { useEffect, useState } from 'react';
import { Target, Check, Zap, ChevronRight, Flame, Crown, MapPin, ScanLine, ShoppingBag, Waves, ExternalLink } from 'lucide-react';
import { useAuth } from '@/application/state/AuthContext';
import { useCampaign } from '@/application/state/CampaignContext';
import { getCampaignDashboard, type CampaignDashboard } from '@/modules/hunts/api/huntsApi';
import { summarizeHunt } from '@/modules/hunts/logic/huntLogic';
import { registerActivity } from '@/modules/analytics/api/analyticsApi';
import { PointsBadge, PointsIcon } from '@/components/points/PointsIndicator';
import type { Tab } from '@/app/AppShell';
import type { Campaign } from '@/types';
import { MovieActivityPanel } from './MovieActivityPanel';

interface Props {
  onNavigate?: (tab: Tab) => void;
  onOpenMovie?: (campaign: Campaign) => void;
}

const missionIcons: Record<string, typeof Target> = {
  ScanLine: ScanLine, MapPin: MapPin, ShoppingBag: ShoppingBag, Waves: Waves,
  Zap: Zap, Crown: Crown, Target: Target, Flame: Flame,
};
type MissionUi = { label: string; external: boolean; run: (config: Record<string, unknown> | undefined, onNavigate?: (tab: Tab) => void) => void };
function openConfiguredUrl(config: Record<string, unknown> | undefined) {
  const value = typeof config?.url === 'string' ? config.url.trim() : '';
  try { const url = new URL(value); if (url.protocol === 'https:' || url.protocol === 'http:') window.open(url.toString(), '_blank', 'noopener,noreferrer'); }
  catch { /* Invalid UI config does not navigate. */ }
}
const missionUiRegistry: Record<string, MissionUi> = {
  generic: { label: 'Start', external: false, run: (_config, navigate) => navigate?.('scanner') },
  qr_scanner: { label: 'Scan', external: false, run: (_config, navigate) => navigate?.('scanner') },
  qr_map: { label: 'View map', external: false, run: (_config, navigate) => navigate?.('map') },
  open_url: { label: 'Open', external: true, run: (config) => openConfiguredUrl(config) },
  video_link: { label: 'Watch trailer', external: true, run: (config) => openConfiguredUrl(config) },
};
function missionUi(component: string | undefined, config: Record<string, unknown> | undefined): MissionUi {
  const renderer = missionUiRegistry[component || 'generic'] || missionUiRegistry.generic;
  return { ...renderer, label: typeof config?.button_label === 'string' ? config.button_label : renderer.label };
}

export function HuntsScreen({ onNavigate, onOpenMovie }: Props) {
  const { user } = useAuth();
  const { activeCampaign, campaignUser, loading: campaignsLoading } = useCampaign();
  const [dashboard, setDashboard] = useState<CampaignDashboard | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [retryCount, setRetryCount] = useState(0);
  const [openTask, setOpenTask] = useState<{ id: string; campaignId: string } | null>(null);

  useEffect(() => {
    let cancelled = false;

    if (!activeCampaign || !user) {
      setLoading(false);
      setDashboard(null);
      return () => {
        cancelled = true;
      };
    }

    setLoading(true);
    setLoadError(false);
    void getCampaignDashboard(activeCampaign.id, user.id)
      .then((data) => {
        if (!cancelled) setDashboard(data);
      })
      .catch((error) => {
        console.error('[Hunts] Failed to load campaign dashboard:', error);
        if (!cancelled) {
          setDashboard(null);
          setLoadError(true);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activeCampaign, user, retryCount]);

  if (loading || campaignsLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6">
        <div className="w-6 h-6 border-2 border-gold border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (!activeCampaign) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="text-text-primary font-semibold">No active movie campaigns</p>
        <p className="text-sm text-text-muted">Your hunts will appear here when a campaign is available.</p>
      </div>
    );
  }

  if (!dashboard || loadError) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="text-text-primary font-semibold">Couldn’t load your hunts</p>
        <p className="text-sm text-text-muted">Try loading your campaign data again.</p>
        <button type="button" onClick={() => setRetryCount((count) => count + 1)} className="px-4 py-2 rounded-full bg-accent text-white text-sm font-semibold">
          Try again
        </button>
      </div>
    );
  }

  const points = campaignUser?.points ?? 0;
  const huntSummary = summarizeHunt(dashboard.missions, dashboard.missionProgress);
  const completedMissions = huntSummary.completedMissions;
  const totalMissions = huntSummary.totalMissions;
  const totalPoints = huntSummary.totalPoints;
  const earnedPoints = huntSummary.earnedPoints;

  return (
    <div className="px-4 pt-12 pb-6 animate-fade-in">
      {/* Title */}
      <div className="flex items-end justify-between mb-6 px-1">
        <div>
          <p className="text-[10px] text-accent-bright uppercase tracking-[0.24em] font-semibold mb-1">Your missions</p>
          <h1 className="font-display text-[34px] text-text-primary leading-none tracking-[-0.02em]">HUNTS</h1>
          <p className="text-[11px] text-text-muted mt-1.5">
            {completedMissions}/{totalMissions} completed · {earnedPoints}/{totalPoints} campaign pts earned
          </p>
        </div>
        <div className="flex items-center gap-1.5 bg-gradient-to-r from-orange-400/10 to-orange-300/[0.04] border border-orange-300/15 rounded-full px-3 py-1.5">
          <PointsBadge scope="campaign" points={points} valueClassName="font-display text-base text-orange-200" />
        </div>
      </div>

      {/* Progress overview bar */}
      <div className="px-1 mb-7">
        <div className="h-1.5 bg-white/6 rounded-full overflow-hidden">
          <div
            className="h-full bg-gradient-to-r from-gold via-gold-bright to-accent rounded-full transition-all duration-500"
            style={{ width: `${totalMissions > 0 ? (completedMissions / totalMissions) * 100 : 0}%` }}
          />
        </div>
      </div>

      {/* Mission cards */}
      <div className="space-y-3">
        {dashboard.missions.map((mission) => {
          const progress = dashboard.missionProgress.find((p) => p.mission_id === mission.id);
          const isCompleted = progress?.completed ?? false;
          const currentProgress = progress?.progress ?? 0;
          const pct = Math.min((currentProgress / mission.target_count) * 100, 100);
          const Icon = missionIcons[mission.icon_name] ?? Target;
          const interactive = mission.ui_component === 'trailer_watch' || mission.ui_component === 'movie_quiz';
          const invite = mission.ui_component === 'engaged_referral';
          const action = missionUi(mission.ui_component, mission.ui_config);
          const actionLabel = interactive ? (mission.ui_component === 'trailer_watch' ? 'Watch trailer' : 'Take the quiz')
            : invite ? 'Invite friends' : action.label;

          return (
            <div
              key={mission.id}
              className={`rounded-[20px] overflow-hidden cursor-pointer active:scale-[0.985] transition-all duration-300 shadow-[0_12px_35px_-24px_rgba(0,0,0,0.9)] ${
                isCompleted ? 'bg-bg-surface/45 border border-emerald-400/10' : 'bg-gradient-to-br from-bg-surface to-[#0D0D10] border border-white/8'
              }`}
              onClick={() => {
                if (isCompleted) return;
                if (interactive) setOpenTask({ id: mission.id, campaignId: activeCampaign.id });
                else if (invite) onOpenMovie?.(activeCampaign);
                else action.run(mission.ui_config, onNavigate);
              }}
            >
              <div className="p-4">
                <div className="flex items-start gap-3 mb-3">
                  {/* Icon */}
                  <div
                    className={`w-11 h-11 rounded-[10px] flex items-center justify-center flex-shrink-0 ${
                      isCompleted ? 'bg-emerald-500/10' : 'bg-gold/10'
                    }`}
                  >
                    {isCompleted ? (
                      <Check className="w-5 h-5 text-emerald-400" />
                    ) : (
                      <Icon className="w-5 h-5 text-gold" />
                    )}
                  </div>

                  {/* Content */}
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 mb-0.5">
                      <p className={`text-sm font-medium ${isCompleted ? 'text-text-muted line-through' : 'text-text-primary'}`}>
                        {mission.title}
                      </p>
                    </div>
                    <p className="text-[11px] text-text-muted line-clamp-2">{mission.description}</p>
                  </div>

                  {/* Campaign point reward */}
                  <div className="text-right flex-shrink-0">
                    <p className={`inline-flex items-center justify-end gap-1 font-display text-base ${isCompleted ? 'text-text-muted' : 'text-orange-200'}`}>
                      <PointsIcon scope="campaign" size="xs" /> +{mission.points_reward}
                    </p>
                    <p className="text-[9px] text-text-subtle uppercase">PTS</p>
                  </div>
                </div>

                {/* Progress bar */}
                <div className="flex items-center gap-3">
                  <div className="flex-1 h-1.5 bg-white/6 rounded-full overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all duration-500 ${
                        isCompleted ? 'bg-emerald-500' : 'bg-gold'
                      }`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <span className="text-[11px] text-text-muted font-medium tabular-nums">
                    {currentProgress}/{mission.target_count}
                  </span>
                  {!isCompleted && (
                    <span className="flex items-center gap-1 text-[10px] text-text-muted">
                    {actionLabel}
                      {action.external ? <ExternalLink className="w-3.5 h-3.5" /> : <ChevronRight className="w-4 h-4 text-text-subtle" />}
                    </span>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* CTA — go scan */}
      {openTask?.campaignId === activeCampaign.id && (
        <MovieActivityPanel key={openTask.id} taskId={openTask.id} onClose={completed => {
          setOpenTask(null);
          if (completed) setRetryCount(count => count + 1);
        }} />
      )}
      {completedMissions < totalMissions && (
        <button
          onClick={() => onNavigate?.('scanner')}
          className="w-full mt-5 py-4 bg-accent text-white font-semibold text-sm rounded-[14px] shadow-[0_12px_30px_rgba(255,184,74,0.18)] active:scale-[0.98] transition-transform flex items-center justify-center gap-2"
        >
          <ScanLine className="w-4 h-4" />
          Start Scanning
        </button>
      )}

      {/* All completed */}
      {completedMissions === totalMissions && totalMissions > 0 && (
        <div className="mt-5 bg-bg-surface hairline rounded-[14px] p-5 text-center">
          <Crown className="w-8 h-8 text-gold mx-auto mb-3" />
          <p className="font-display text-lg text-text-primary">ALL HUNTS COMPLETE</p>
          <p className="text-xs text-text-muted mt-1">You've mastered every mission in this campaign.</p>
        </div>
      )}
    </div>
  );
}
