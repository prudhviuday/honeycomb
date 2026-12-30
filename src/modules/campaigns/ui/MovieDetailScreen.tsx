import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  CalendarDays,
  Check,
  Copy,
  ExternalLink,
  MapPin,
  PlayCircle,
  QrCode,
  ScanLine,
  Share2,
  Sparkles,
  Target,
  Users,
  Zap,
} from 'lucide-react';
import { useAuth } from '@/application/state/AuthContext';
import { useCampaign } from '@/application/state/CampaignContext';
import {
  getMoviePageData,
  getCampaignUser,
  ensureCampaignUser,
  type MoviePageData,
} from '@/modules/campaigns/api/campaignsApi';
import {
  getReferralCode,
  createReferralCode,
  getReferrals,
} from '@/modules/qr/api/qrApi';
import {
  buildPublicQrUrl,
  buildQrImageUrl,
} from '@/modules/qr/logic/qrLogic';
import { getEngagedReferralCounts, getOrCreateFriendInviteQr, joinMovieFromInvite, recordQrLandingEvent } from '@/modules/qr/api/publicQrApi';
import { buildMapFeatures } from '@/modules/maps/logic/mapData';
import { getMysteryClues } from '@/modules/rewards/api/mysteryQrApi';
import { MapLibreMap } from '@/modules/maps/ui/MapLibreMap';
import type { ReferralCode, Referral, Campaign, ActivityEvent, PointTransaction } from '@/types';
import { getActivityEvents, getPointTransactions } from '@/application/api/legacyApi';
import { PointsIcon } from '@/components/points/PointsIndicator';
import { MovieActivityPanel } from '@/modules/hunts/ui/MovieActivityPanel';
import { formatMovieReleaseDate } from '@/modules/campaigns/logic/moviePresentation';
import type { ScanResult } from '@/modules/qr/api/qrApi';
import type { Tab } from '@/app/AppShell';


/** Only trusted video platforms are embedded; unknown URLs remain ordinary external links. */
function buildTrailerEmbedUrl(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    const hostname = url.hostname.toLowerCase().replace(/^www\./, '');
    const segments = url.pathname.split('/').filter(Boolean);
    let videoId = '';

    if (hostname === 'youtu.be') {
      videoId = segments[0] || '';
      if (/^[A-Za-z0-9_-]{6,20}$/.test(videoId)) return 'https://www.youtube-nocookie.com/embed/' + videoId + '?rel=0';
    } else if (['youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtube-nocookie.com'].includes(hostname)) {
      if (url.pathname === '/watch') {
        videoId = url.searchParams.get('v') || '';
      } else if (['embed', 'shorts', 'live', 'v'].includes(segments[0] || '')) {
        videoId = segments[1] || '';
      }
      if (/^[A-Za-z0-9_-]{6,20}$/.test(videoId)) {
        return 'https://www.youtube-nocookie.com/embed/' + videoId + '?rel=0';
      }
    } else if (hostname === 'vimeo.com' || hostname === 'player.vimeo.com') {
      const index = segments[0] === 'video' ? 1 : 0;
      videoId = segments[index] || '';
      if (/^\d{5,15}$/.test(videoId)) return 'https://player.vimeo.com/video/' + videoId;
    }
  } catch {
    return null;
  }
  return null;
}

function isSafeHttpUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

function isDirectVideoFile(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    return isSafeHttpUrl(rawUrl) && /\.(mp4|webm|ogg)$/i.test(url.pathname);
  } catch {
    return false;
  }
}

interface Props {
  campaignId: string;
  referralCode?: string;
  qrCode?: string;
  onBack: () => void;
  onNavigate: (tab: Tab) => void;
  scanResult?: ScanResult;
}

export function MovieDetailScreen({ campaignId, referralCode, qrCode, onBack, onNavigate, scanResult }: Props) {
  const { user } = useAuth();
  const { selectCampaign, activeCampaign, campaignUser: activeCampaignUser } = useCampaign();

  const [data, setData] = useState<MoviePageData | null>(null);
  const [mysteryClues, setMysteryClues] = useState<string[]>([]);
  useEffect(() => {
    let active = true;
    setMysteryClues([]);
    void getMysteryClues(campaignId).then(clues => { if (active) setMysteryClues(clues); }).catch(() => {});
    return () => { active = false; };
  }, [campaignId]);
  const [selectedPosterUrl, setSelectedPosterUrl] = useState<string | null>(null);
  const [expandedSynopsis, setExpandedSynopsis] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [playingTrailer, setPlayingTrailer] = useState<string | null>(null);
  const [openActivity, setOpenActivity] = useState<{ campaignId: string; id: string } | null>(null);
  const [referral, setReferral] = useState<ReferralCode | null>(null);
  const [referrals, setReferrals] = useState<Referral[]>([]);
  const [engagedReferrals, setEngagedReferrals] = useState<{ joined: number; qualified: number } | null>(null);
  const [inviteUrl, setInviteUrl] = useState('');
  const [copied, setCopied] = useState(false);
  const [joined, setJoined] = useState(false);
  const [campaignPoints, setCampaignPoints] = useState(0);
  const [campaignPointsLoading, setCampaignPointsLoading] = useState(false);
  const [activityEvents, setActivityEvents] = useState<ActivityEvent[]>([]);
  const [pointHistory, setPointHistory] = useState<PointTransaction[]>([]);

  const loadMovie = async () => {
    setLoading(true);
    setCampaignPoints(0);
    setEngagedReferrals(null);
    setCampaignPointsLoading(Boolean(user));

    try {
      const result = await getMoviePageData(campaignId);
      setData(result);
      setSelectedPosterUrl(
        result.campaign?.movie_poster_urls?.[0] || result.campaign?.hero_image_url || null,
      );
      // Render the movie page as soon as its core data arrives. Activity, membership,
      // referral and invite-QR requests below are optional enhancements and must not
      // keep the entire public landing page on a spinner.
      setLoading(false);

      if (user && result.campaign) {
        const [events, transactions] = await Promise.all([
          getActivityEvents(campaignId, user.id).catch(() => [] as ActivityEvent[]),
          getPointTransactions(campaignId, user.id).catch(() => [] as PointTransaction[]),
        ]);
        setActivityEvents(events);
        setPointHistory(transactions);

        const existingCampaignUser = await getCampaignUser(result.campaign.id, user.id);
        const campaignUser = existingCampaignUser
          ?? (qrCode ? await joinMovieFromInvite(result.campaign.id, qrCode) : null)
          ?? await ensureCampaignUser(result.campaign.id, user.id);
        setJoined(Boolean(campaignUser));
        setCampaignPoints(campaignUser.points ?? 0);
        setCampaignPointsLoading(false);

        // Count a QR-attributed campaign join as a conversion once for this visitor.
        if (!existingCampaignUser && qrCode) {
          try {
            await recordQrLandingEvent(qrCode, 'campaign_joined');
          } catch (eventError) {
            console.warn('[Honeycomb] QR conversion was not recorded:', eventError);
          }
        }

        await selectCampaign(result.campaign as Campaign);
        let code = await getReferralCode(result.campaign.id, user.id);

        if (!code) {
          try {
            code = await createReferralCode(
              result.campaign.id,
              user.id,
              user.user_metadata?.display_name || user.email?.split('@')[0] || 'USER',
            );
          } catch {
            // A unique constraint can win a concurrent create; fetch again.
            code = await getReferralCode(result.campaign.id, user.id);
          }
        }

        if (code) {
          setReferral(code);
          try {
            const inviteQrCode = await getOrCreateFriendInviteQr(result.campaign.id, code.code);
            setInviteUrl(buildPublicQrUrl(inviteQrCode));
          } catch (inviteError) {
            console.warn('[Honeycomb] Friend invitation QR could not be prepared:', inviteError);
            setInviteUrl('');
          }

          try {
            const progress = await getEngagedReferralCounts(result.campaign.id);
            setEngagedReferrals(progress);
            setReferrals(progress ? [] : await getReferrals(result.campaign.id, user.id));
          } catch {
            setReferrals([]);
          }
        }
      } else if (result.campaign) {
        setCampaignPoints(0);
        setCampaignPointsLoading(false);
        void selectCampaign(result.campaign as Campaign);
      }
    } catch {
      setData(null);
      setCampaignPointsLoading(false);
    } finally {
      setLoading(false);
    }
  };

  // Keep this screen's campaign-specific number synchronized with the shared
  // membership balance after scans and reward claims.
  useEffect(() => {
    if (activeCampaign?.id !== campaignId || !activeCampaignUser) return;
    setCampaignPoints(Math.max(0, Number(activeCampaignUser.points ?? 0) || 0));
    setCampaignPointsLoading(false);
  }, [activeCampaign?.id, activeCampaignUser?.points, campaignId]);

  useEffect(() => {
    void loadMovie();
  }, [campaignId, user?.id, qrCode]);

  useEffect(() => {
    if (referralCode) {
      sessionStorage.setItem(
        'honeycomb_pending_referral',
        JSON.stringify({
          campaignId,
          referralCode,
        }),
      );
    }
  }, [campaignId, referralCode]);

  const campaign = data?.campaign ?? null;
  const locations = data?.locations ?? [];
  const sources = data?.interactionSources ?? [];
  const missions = data?.missions ?? [];

  const mapFeatures = useMemo(
    () => buildMapFeatures(locations, sources, []),
    [locations, sources],
  );

  const locationPoints = useMemo(
    () =>
      locations.map((location) => ({
        latitude: location.latitude,
        longitude: location.longitude,
        weight: 1,
      })),
    [locations],
  );

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-bg-primary">
        <div className="w-7 h-7 border-2 border-accent border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (!campaign) {
    return (
      <div className="min-h-screen flex items-center justify-center px-6 bg-bg-primary">
        <div className="text-center">
          <p className="font-display text-2xl text-white">MOVIE NOT FOUND</p>
          <p className="text-xs text-text-muted mt-2">This campaign may no longer be available.</p>
          <button
            type="button"
            onClick={onBack}
            className="mt-6 px-5 py-3 rounded-xl bg-accent text-white text-sm font-semibold"
          >
            Back
          </button>
        </div>
      </div>
    );
  }

  const movieTitle = campaign.movie_title || campaign.title || 'Movie';
  const moviePosters = Array.from(new Set(
    (campaign.movie_poster_urls?.length
      ? campaign.movie_poster_urls
      : campaign.hero_image_url ? [campaign.hero_image_url] : [])
      .filter((url): url is string => typeof url === 'string' && url.trim().length > 0),
  ));
  const heroPosterUrl = selectedPosterUrl && moviePosters.includes(selectedPosterUrl)
    ? selectedPosterUrl
    : moviePosters[0] || campaign.hero_image_url || '';
  const movieIsActive = campaign.movie_active !== false;
  const releaseDate = formatMovieReleaseDate(campaign.movie_release_date);
  const movieLanguage = campaign.movie_language?.trim();
  const movieGenre = campaign.movie_genre?.trim();
  const synopsis = campaign.movie_synopsis?.trim();
  const directors = campaign.movie_directors ?? [];
  const cast = campaign.movie_cast ?? [];
  const stills = campaign.movie_still_urls ?? [];
  const trailerUrl = String(campaign.trailer_url ?? '').trim();
  const safeTrailerUrl = isSafeHttpUrl(trailerUrl) ? trailerUrl : '';
  const trailerEmbedUrl = safeTrailerUrl ? buildTrailerEmbedUrl(safeTrailerUrl) : null;
  const trailerIsVideoFile = safeTrailerUrl ? isDirectVideoFile(safeTrailerUrl) : false;
  const completedReferrals = engagedReferrals?.qualified ?? referrals.filter((item) =>
    item.status === 'completed' || item.status === 'rewarded',
  ).length;

  const now = Date.now();
  const activeMissions = campaign.active ? missions.filter(mission => mission.is_active
    && (!mission.starts_at || Date.parse(mission.starts_at) <= now)
    && (!mission.ends_at || Date.parse(mission.ends_at) >= now)) : [];
  const firstMission = activeMissions[0];
  const trailerTask = trailerIsVideoFile && safeTrailerUrl.startsWith('https:')
    ? activeMissions.find(mission => mission.verification_action === 'trailer_watch') : undefined;
  const scanReceipt = scanResult?.campaignId === campaign.id ? scanResult : undefined;
  const completedTasks = scanReceipt?.taskCompletions ?? [];
  const activityCards = activeMissions.filter(mission => mission.id !== trailerTask?.id).slice(0, 4);

  const handleJoin = async () => {
    if (!user) {
      const url = new URL(window.location.origin + '/');
      url.searchParams.set('campaign', campaign.id);
      if (referralCode) url.searchParams.set('ref', referralCode);
      if (qrCode) {
        url.searchParams.set('qr', qrCode);
        try {
          await recordQrLandingEvent(qrCode, 'signup_started');
        } catch (eventError) {
          console.warn('[Honeycomb] QR signup intent was not recorded:', eventError);
        }
      }
      url.searchParams.set('auth', '1');
      window.location.assign(url.toString());
      return;
    }

    try {
      const membership = (qrCode ? await joinMovieFromInvite(campaign.id, qrCode) : null)
        ?? await ensureCampaignUser(campaign.id, user.id);
      setCampaignPoints(membership.points ?? 0);
      setCampaignPointsLoading(false);
      setJoined(true);
    } catch {
      // Keep the movie page usable even if campaign joining is unavailable.
    }
  };

  const handleCopy = async () => {
    if (!inviteUrl) return;

    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    } catch {
      // Clipboard may be unavailable in some browsers.
    }
  };

  const handleShare = async () => {
    if (!inviteUrl) return;

    if (navigator.share) {
      try {
        await navigator.share({
          title: movieTitle + ' — Honeycomb',
          text: 'Join me in the ' + (campaign.title || movieTitle) + ' hunt.',
          url: inviteUrl,
        });
      } catch {
        // User cancelled share.
      }
      return;
    }

    await handleCopy();
  };

  const shareable = Boolean(user && inviteUrl && referral);
  const startMovieActivity = (id: string) => {
    if (!user || !joined) { void handleJoin(); return; }
    setOpenActivity({ campaignId, id });
  };

  return (
    <div className="wide-movie-page min-h-screen w-full max-w-lg mx-auto bg-[#09090B] text-zinc-100 animate-fade-in pb-10 sm:border-x sm:border-white/[0.06] overflow-x-hidden">
      {openActivity?.campaignId === campaignId && (
        <MovieActivityPanel key={openActivity.id} taskId={openActivity.id} onClose={completed => {
          setOpenActivity(null);
          if (completed) void loadMovie();
        }} />
      )}
      <header className="sticky top-0 z-40 px-4 py-3 bg-[#09090B]/75 backdrop-blur-2xl border-b border-white/[0.06]">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onBack}
            className="w-10 h-10 rounded-2xl bg-white/[0.06] hover:bg-white/[0.1] border border-white/[0.09] flex items-center justify-center transition-colors"
            aria-label="Back to movies"
          >
            <ArrowLeft className="w-4 h-4 text-white" />
          </button>
          <p className="min-w-0 flex-1 truncate text-sm font-semibold text-white">{movieTitle}</p>
          {joined && (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/20 text-emerald-300 text-[10px] font-semibold">
              <Check className="w-3 h-3" />
              Joined
            </span>
          )}
        </div>
      </header>

      <div className="wide-movie-sections space-y-8">
        <section className="wide-movie-hero relative isolate flex min-h-[390px] flex-col justify-end overflow-hidden rounded-b-[32px] sm:min-h-[450px]">
          <div className="absolute inset-0 bg-gradient-to-br from-[#25140D] via-[#121013] to-[#07070F]" />
          {heroPosterUrl ? (
            <img
              src={heroPosterUrl}
              alt=""
              fetchPriority="high"
              className="absolute inset-0 w-full h-full object-cover scale-[1.015] transition-transform duration-700"
            />
          ) : (
            <div className="absolute inset-0 bg-gradient-to-br from-accent/20 via-purple-900/20 to-black" />
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-[#09090B] via-[#09090B]/55 to-black/10" />
          <div className="absolute inset-x-0 bottom-0 h-40 bg-gradient-to-t from-[#09090B] to-transparent" />
          <div className="absolute top-5 right-5 w-32 h-32 rounded-full bg-orange-500/15 blur-3xl pointer-events-none" />
          <div className="relative px-5 pb-8 pt-20 sm:px-7">
            <div className="flex flex-wrap items-center gap-2">
              <span className={'inline-flex items-center gap-2 px-2.5 py-1 rounded-full backdrop-blur-md border text-[9px] uppercase tracking-[0.12em] ' +
                (movieIsActive
                  ? 'bg-emerald-950/75 border-emerald-400/25 text-emerald-200'
                  : 'bg-rose-950/80 border-rose-400/30 text-rose-200')}>
                <span className={'w-1.5 h-1.5 rounded-full ' + (movieIsActive ? 'bg-emerald-400' : 'bg-rose-400')} />
                {movieIsActive ? 'Movie active' : 'Movie inactive'}
              </span>
              <span className={'inline-flex items-center gap-2 px-2.5 py-1 rounded-full backdrop-blur-md border text-[9px] uppercase tracking-[0.12em] ' +
                (campaign.active
                  ? 'bg-black/40 border-white/10 text-white/80'
                  : 'bg-white/5 border-white/10 text-white/55')}>
                <Sparkles className="w-3 h-3 text-gold" />
                {campaign.active ? 'Campaign active' : 'Campaign inactive'}
              </span>
            </div>
            <h1 className="font-display text-[clamp(2.6rem,10vw,4rem)] leading-[0.9] text-white mt-4 tracking-[-0.045em] drop-shadow-[0_3px_22px_rgba(0,0,0,0.6)]">
              {movieTitle}
            </h1>
            {(movieLanguage || movieGenre || releaseDate) && (
              <ul aria-label="Movie details" className="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-sm font-medium text-white/85">
                {movieLanguage && <li>{movieLanguage}</li>}
                {movieGenre && <li>{movieGenre}</li>}
                {releaseDate && <li><time dateTime={campaign.movie_release_date ?? undefined}>{releaseDate}</time></li>}
              </ul>
            )}
            {campaign.title && campaign.title !== movieTitle && (
              <p className="text-sm text-white/75 mt-3 max-w-sm">{campaign.title}</p>
            )}
            {safeTrailerUrl && (
              <a href="#movie-trailer" className="mt-5 inline-flex min-h-11 items-center gap-2 rounded-xl bg-white px-4 py-2 text-sm font-semibold text-black">
                <PlayCircle className="h-5 w-5" /> Watch trailer
              </a>
            )}
            {user && (
              <div className={`${safeTrailerUrl ? 'ml-2 ' : ''}mt-4 inline-flex items-center gap-3 rounded-2xl border border-amber-200/20 bg-black/45 backdrop-blur-xl px-3.5 py-2.5 shadow-[0_12px_30px_-18px_rgba(245,158,11,0.65)]`}>
                <div className="min-w-0">
                  <p className="text-[9px] uppercase tracking-[0.18em] text-amber-100/65 font-semibold">Your points in this movie</p>
                  <p className="mt-1 inline-flex items-center gap-1.5 text-xl leading-tight font-bold tracking-tight text-amber-100 tabular-nums">
                    <PointsIcon scope="campaign" size="md" />
                    {campaignPointsLoading ? '···' : campaignPoints.toLocaleString()}
                    <span className="text-[10px] font-semibold text-amber-100/60">PTS</span>
                  </p>
                </div>
                <div className="ml-2 h-8 w-px bg-white/10" />
                <p className="max-w-[76px] text-[9px] leading-snug text-white/55">Earn more by exploring this hunt</p>
              </div>
            )}
          </div>
        </section>

        {(scanReceipt || safeTrailerUrl) && (
          <div className="wide-movie-media space-y-4 px-4">
            {scanReceipt && (
              <section role="status" className="rounded-2xl border border-emerald-400/25 bg-emerald-500/10 p-4">
                <h2 className="flex items-center gap-2 font-semibold text-emerald-200">
                  <Check className="h-5 w-5" /> {scanReceipt.isNew ? 'QR scan accepted' : 'You already scanned this QR'}
                </h2>
                {scanReceipt.pointsAwarded > 0 && <p className="mt-1 text-sm">+{scanReceipt.pointsAwarded} campaign points from this scan</p>}
                {completedTasks.length > 0 && <ul className="mt-2 space-y-1 text-sm">
                  {completedTasks.map(task => <li key={task.missionId}>
                    {task.missionName} completed{task.rewardPoints > 0 ? ` · +${task.rewardPoints} points` : ''}
                    {task.rewardEntries > 0 ? ` · +${task.rewardEntries} reward ${task.rewardEntries === 1 ? 'entry' : 'entries'}` : ''}
                  </li>)}
                </ul>}
              </section>
            )}
            {safeTrailerUrl && (
              <section id="movie-trailer" aria-labelledby="movie-trailer-title" className="scroll-mt-20 overflow-hidden rounded-[24px] border border-white/10 bg-bg-secondary">
                <div className="flex items-center justify-between gap-3 px-4 py-3">
                  <h2 id="movie-trailer-title" className="font-display text-2xl text-white">Official trailer</h2>
                  {user && trailerTask && <button type="button" onClick={() => startMovieActivity(trailerTask.id)}
                    className="min-h-11 rounded-xl border border-gold/30 px-3 text-xs font-semibold text-gold">Watch for task credit</button>}
                </div>
                {playingTrailer === safeTrailerUrl && trailerEmbedUrl ? (
                  <iframe src={trailerEmbedUrl} title={movieTitle + ' official trailer'}
                    className="block aspect-video w-full border-0 bg-black"
                    allow="encrypted-media; picture-in-picture" referrerPolicy="strict-origin-when-cross-origin" allowFullScreen />
                ) : playingTrailer === safeTrailerUrl && trailerIsVideoFile ? (
                  <video src={safeTrailerUrl} controls playsInline preload="metadata" className="block aspect-video w-full bg-black"
                    aria-label={movieTitle + ' official trailer'} />
                ) : trailerEmbedUrl || trailerIsVideoFile ? (
                  <button type="button" onClick={() => setPlayingTrailer(safeTrailerUrl)}
                    className="relative isolate grid aspect-video w-full place-items-center overflow-hidden bg-zinc-900 text-white">
                    {heroPosterUrl && <img src={heroPosterUrl} alt="" loading="lazy" className="absolute inset-0 -z-20 h-full w-full object-cover object-center" />}
                    <span className="absolute inset-0 -z-10 bg-black/60" />
                    <span className="inline-flex items-center gap-2 rounded-full border border-white/30 bg-black/60 px-5 py-3 font-semibold">
                      <PlayCircle className="h-6 w-6" /> Load trailer player
                    </span>
                  </button>
                ) : (
                  <a href={safeTrailerUrl} target="_blank" rel="noopener noreferrer"
                    className="m-4 mt-0 inline-flex min-h-11 items-center gap-2 rounded-xl bg-accent px-4 text-sm font-semibold text-white">
                    Open trailer <ExternalLink className="h-4 w-4" />
                  </a>
                )}
              </section>
            )}
          </div>
        )}

        {(synopsis || directors.length > 0 || cast.length > 0) && (
          <section aria-labelledby="movie-about-title" className="mx-4 space-y-4 rounded-[24px] border border-white/10 bg-bg-secondary p-5">
            <h2 id="movie-about-title" className="font-display text-2xl text-white">About the movie</h2>
            {synopsis && <div>
              <p id="movie-synopsis" className="whitespace-pre-line text-sm leading-relaxed text-text-muted">
                {synopsis.length > 320 && expandedSynopsis !== campaignId ? synopsis.slice(0, 320).replace(/\s+\S*$/, '') + '…' : synopsis}
              </p>
              {synopsis.length > 320 && (
                <button type="button" aria-controls="movie-synopsis" aria-expanded={expandedSynopsis === campaignId}
                  className="mt-1 min-h-11 text-sm font-semibold text-gold"
                  onClick={() => setExpandedSynopsis(expandedSynopsis === campaignId ? null : campaignId)}>
                  {expandedSynopsis === campaignId ? 'Read less' : 'Read more'}
                </button>
              )}
            </div>}
            {(directors.length > 0 || cast.length > 0) && (
              <dl className="space-y-3 border-t border-white/10 pt-4 text-sm">
                {directors.length > 0 && <div><dt className="font-semibold text-white">Directed by</dt>
                  <dd className="mt-1 text-text-muted">{directors.join(', ')}</dd></div>}
                {cast.length > 0 && <div><dt className="font-semibold text-white">Cast</dt>
                  <dd className="mt-2">
                    <ul className="flex flex-wrap gap-2">
                      {cast.map(name => <li key={name} className="rounded-full border border-white/10 px-3 py-1.5 text-text-muted">{name}</li>)}
                    </ul>
                  </dd></div>}
              </dl>
            )}
          </section>
        )}

        {moviePosters.length > 1 && (
          <section className="px-4 -mt-3">
            <div className="flex items-end justify-between mb-3">
              <div>
                <p className="text-[10px] uppercase tracking-[0.22em] text-orange-300 font-semibold">Movie artwork</p>
                <h2 className="font-display text-[21px] leading-none text-white mt-1 tracking-tight">Poster gallery</h2>
              </div>
              <span className="text-[10px] text-text-subtle">{moviePosters.length} posters</span>
            </div>
            <div className="flex gap-3 overflow-x-auto pb-2" aria-label="Movie poster gallery">
              {moviePosters.map((posterUrl, index) => (
                <button
                  key={posterUrl}
                  type="button"
                  onClick={() => setSelectedPosterUrl(posterUrl)}
                  aria-label={'Show movie poster ' + (index + 1)}
                  aria-pressed={heroPosterUrl === posterUrl}
                  className={'shrink-0 overflow-hidden rounded-xl border transition-colors ' + (
                    heroPosterUrl === posterUrl ? 'border-accent ring-1 ring-accent/50' : 'border-white/10'
                  )}
                >
                  <img
                    src={posterUrl}
                    alt={movieTitle + ' poster ' + (index + 1)}
                    loading="lazy"
                    className="w-[88px] h-[132px] object-cover transition-transform duration-300 hover:scale-[1.03]"
                  />
                </button>
              ))}
            </div>
          </section>
        )}

        {stills.length > 0 && (
          <section aria-labelledby="movie-stills-title" className="px-4">
            <h2 id="movie-stills-title" className="mb-3 font-display text-2xl text-white">Film stills</h2>
            <ul className="flex snap-x gap-3 overflow-x-auto pb-3">
              {stills.map((url, index) => (
                <li key={url} className="w-[min(78vw,320px)] shrink-0 snap-start">
                  <a href={url} target="_blank" rel="noopener noreferrer"
                    aria-label={`Open ${movieTitle} film still ${index + 1} in a new tab`}
                    className="block overflow-hidden rounded-2xl border border-white/10 bg-bg-secondary focus-visible:outline focus-visible:outline-gold">
                    <img src={url} alt={`${movieTitle} film still ${index + 1}`} loading="lazy" decoding="async"
                      className="aspect-video w-full object-cover" />
                  </a>
                </li>
              ))}
            </ul>
          </section>
        )}

        <div className="px-4 pt-1 space-y-6">
          <section className="grid grid-cols-2 gap-3">
            <InfoTile
              icon={CalendarDays}
              label="Campaign"
              value={campaign.active ? 'Live now' : 'Paused'}
            />
            <InfoTile
              icon={MapPin}
              label="Locations"
              value={String(locations.length)}
            />
          </section>

          {mysteryClues.length > 0 && (
            <section className="rounded-2xl border border-gold/30 bg-gold/5 p-4">
              <h2 className="font-display text-xl text-gold">Find the mystery QR</h2>
              <ul className="mt-2 space-y-2 text-sm text-text-primary">
                {mysteryClues.map((clue, index) => <li key={index}>{clue}</li>)}
              </ul>
            </section>
          )}

          {(campaign.description || campaign.starts_at || campaign.ends_at) && (
            <section>
              {campaign.description && (
                <p className="text-sm leading-6 text-text-muted">{campaign.description}</p>
              )}
              <div className="flex flex-wrap gap-2 mt-3">
                {campaign.starts_at && (
                  <span className="text-[10px] px-2.5 py-1.5 rounded-full bg-white/5 border border-white/8 text-text-subtle">
                    Starts {formatDate(campaign.starts_at)}
                  </span>
                )}
                {campaign.ends_at && (
                  <span className="text-[10px] px-2.5 py-1.5 rounded-full bg-white/5 border border-white/8 text-text-subtle">
                    Ends {formatDate(campaign.ends_at)}
                  </span>
                )}
              </div>
            </section>
          )}

          {activityCards.length > 0 && (
            <section aria-labelledby="movie-activities-title">
              <h2 id="movie-activities-title" className="mb-3 font-display text-2xl text-white">Movie activities</h2>
              <div className="grid gap-2.5">
                {activityCards.map(mission => {
                  const ui = mission.ui_component;
                  const action = ui === 'movie_quiz' ? 'Take the quiz' : ui === 'engaged_referral' ? 'Invite friends'
                    : ui === 'qr_map' ? 'View map' : 'View in Hunts';
                  return (
                    <button key={mission.id} type="button" onClick={() => {
                      if (!user || !joined) { void handleJoin(); return; }
                      if (ui === 'movie_quiz') startMovieActivity(mission.id);
                      else if (ui === 'engaged_referral') document.getElementById('movie-invites')?.scrollIntoView();
                      else onNavigate(ui === 'qr_map' ? 'map' : 'hunts');
                    }} className="flex w-full items-start gap-3 rounded-[18px] border border-white/10 bg-bg-secondary p-4 text-left hover:border-gold/40">
                      <span className="rounded-xl bg-gold/10 p-2.5 text-gold"><Target className="h-4 w-4" /></span>
                      <span className="min-w-0 flex-1">
                        <span className="block font-semibold text-white">{mission.title}</span>
                        {mission.description && <span className="mt-1 block text-xs text-text-muted">{mission.description}</span>}
                        <span className="mt-2 block text-xs font-semibold text-gold">{action}{mission.points_reward > 0 ? ` · +${mission.points_reward} points` : ''}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {user && (
            <section className="rounded-[20px] bg-bg-secondary border border-white/[0.06] p-4">
              <div className="flex items-end justify-between mb-4">
                <div>
                  <p className="text-[10px] uppercase tracking-[0.22em] text-accent font-semibold">
                    Your activity
                  </p>
                  <h2 className="font-display text-[23px] leading-none text-white mt-1">
                    MOVIE HISTORY
                  </h2>
                </div>
                <span className="text-[10px] text-text-subtle">
                  {activityEvents.length} events
                </span>
              </div>

              {pointHistory.length > 0 ? (
                <div className="space-y-2">
                  {pointHistory.slice(0, 4).map((transaction) => (
                    <div key={transaction.id} className="flex items-start gap-3 rounded-[12px] bg-white/[0.03] border border-white/[0.04] px-3 py-3">
                      <div className="min-w-0 flex-1">
                        <p className="text-xs text-white font-medium">{transaction.reason || 'Movie activity'}</p>
                        <p className="text-[10px] text-text-subtle mt-1">{formatDate(transaction.created_at)}</p>
                      </div>
                      <span className="inline-flex items-center gap-1.5 text-sm font-display text-gold flex-shrink-0">
                        <PointsIcon scope="campaign" size="xs" />
                        {transaction.points >= 0 ? '+' : ''}{transaction.points}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs leading-5 text-text-muted">
                  Your scans, points and hunt progress for this movie will appear here.
                </p>
              )}

              {activityEvents.length > 0 && (
                <div className="mt-4 pt-3 border-t border-white/[0.06]">
                  <p className="text-[9px] uppercase tracking-[0.18em] text-text-subtle mb-2">Recent events</p>
                  <div className="space-y-2">
                    {activityEvents.slice(0, 5).map((event) => (
                      <div key={event.id} className="flex items-start justify-between gap-3">
                        <span className="text-xs text-text-muted">
                          {(event.event_type ?? 'Activity').replace(/[_-]+/g, ' ')}
                        </span>
                        <span className="text-[10px] text-text-subtle whitespace-nowrap">
                          {formatDate(event.created_at)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </section>
          )}

          <section>
            <div className="flex items-end justify-between mb-3">
              <div>
                <p className="text-[10px] uppercase tracking-[0.22em] text-accent font-semibold">
                  Explore
                </p>
                <h2 className="font-display text-[28px] leading-none text-white mt-1">
                  CAMPAIGN MAP
                </h2>
              </div>
              <span className="text-[10px] text-text-subtle">
                {locations.length} spots
              </span>
            </div>

            <div className="relative h-[220px] overflow-hidden rounded-[18px] border border-white/[0.07] bg-black">
              <MapLibreMap
                features={mapFeatures}
                activityScans={[]}
                generalHeatmap={[]}
                campaignHeatmap={locationPoints}
                userLocation={null}
                onMarkerClick={() => {}}
                onMapClick={() => {}}
                fitFeatures
              />
              <div className="absolute left-3 right-3 bottom-3 z-10 flex items-center justify-between rounded-[14px] bg-black/55 backdrop-blur-md border border-white/10 px-3 py-2.5">
                <div className="flex items-center gap-2">
                  <MapPin className="w-3.5 h-3.5 text-gold" />
                  <span className="text-[10px] text-white/80">
                    {locations.length} campaign locations
                  </span>
                </div>
                <span className="text-[9px] uppercase tracking-wide text-white/45">
                  Explore the hunt
                </span>
              </div>
            </div>
          </section>

          <section id="movie-invites" className="scroll-mt-20 rounded-[20px] overflow-hidden bg-gradient-to-br from-[#17151B] via-bg-secondary to-[#0D0D10] border border-accent/15">
            <div className="p-4">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <p className="text-[10px] uppercase tracking-[0.22em] text-accent font-semibold">
                    Bring your crew
                  </p>
                  <h2 className="font-display text-[24px] leading-none text-white mt-1">
                    INVITE 3 FRIENDS
                  </h2>
                  <p className="text-xs text-text-muted mt-2 leading-5">
                    One QR. Your friends scan it and land directly on this movie page.
                    Their campaign activity can qualify them as referrals.
                  </p>
                </div>
                <div className="w-10 h-10 rounded-full bg-accent/10 border border-accent/20 flex items-center justify-center flex-shrink-0">
                  <Users className="w-4 h-4 text-accent-bright" />
                </div>
              </div>

              {shareable ? (
                <div className="mt-5 flex flex-col items-center text-center gap-4">
                  <div className="w-[168px] h-[168px] rounded-[18px] bg-white p-2 shadow-[0_12px_40px_-18px_rgba(255,255,255,0.5)]">
                    <img
                      src={buildQrImageUrl(inviteUrl, 240)}
                      alt="Invite friends QR code"
                      className="w-full h-full object-contain"
                      loading="eager"
                    />
                  </div>

                  <div className="w-full max-w-[250px]">
                    <p className="font-display text-[28px] text-white leading-none">
                      {Math.min(completedReferrals, 3)} / 3
                    </p>
                    <p className="text-xs text-text-muted mt-1">
                      qualified friends
                    </p>
                    {engagedReferrals && <p className="text-xs text-text-muted mt-1">{engagedReferrals.joined} joined through your invite</p>}
                    <div className="mt-4 space-y-2">
                      <button
                        type="button"
                        onClick={handleShare}
                        className="w-full py-3 rounded-xl bg-accent text-white text-xs font-semibold flex items-center justify-center gap-2"
                      >
                        <Share2 className="w-3.5 h-3.5" />
                        Share invite
                      </button>
                      <button
                        type="button"
                        onClick={handleCopy}
                        className="w-full py-3 rounded-xl bg-white/5 border border-white/10 text-white/80 text-xs font-medium flex items-center justify-center gap-2"
                      >
                        {copied ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-emerald-300" />
                            Copied
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" />
                            Copy invite link
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="mt-5 rounded-[18px] bg-white/5 border border-white/8 p-4 flex items-center gap-3">
                  <QrCode className="w-5 h-5 text-gold flex-shrink-0" />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-white">Join the campaign first</p>
                    <p className="text-xs text-text-muted mt-1">
                      Sign in and join this hunt to generate your one personal invite QR.
                    </p>
                  </div>
                </div>
              )}

              {shareable && (
                <p className="mt-4 text-[10px] text-white/40 leading-4">
                  Your QR is specific to this movie campaign. The same QR can be scanned by multiple friends; TADA counts unique friends who become active participants.
                </p>
              )}
            </div>

            {user ? (
              <button
                type="button"
                onClick={handleJoin}
                disabled={joined}
                className="w-full border-t border-white/[0.07] py-3.5 text-xs font-semibold uppercase tracking-[0.08em] text-white/80 disabled:text-emerald-300"
              >
                {joined ? 'You are in this hunt' : 'Join this movie hunt'}
              </button>
            ) : (
              <button
                type="button"
                onClick={handleJoin}
                className="w-full border-t border-white/[0.07] py-3.5 text-xs font-semibold uppercase tracking-[0.08em] text-white/80"
              >
                Sign in to join this hunt
              </button>
            )}
          </section>

          {referralCode && !user && (
            <div className="rounded-[16px] bg-gold/10 border border-gold/15 px-4 py-3 flex items-center gap-3">
              <Zap className="w-4 h-4 text-gold flex-shrink-0" />
              <p className="text-xs text-gold/90">
                You arrived through a friend's invite. Join this campaign and complete a campaign task to qualify.
              </p>
            </div>
          )}

          {firstMission && (
            <button
              type="button"
              onClick={handleJoin}
              className="w-full py-4 rounded-[14px] bg-white/5 border border-white/8 text-white text-sm font-semibold flex items-center justify-center gap-2"
            >
              <ScanLine className="w-4 h-4 text-gold" />
              {user ? 'Start the first hunt' : 'Join to start the hunt'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function InfoTile({
  icon: Icon,
  label,
  value,
}: {
  icon: typeof MapPin;
  label: string;
  value: string;
}) {
  return (
    <div className="rounded-[20px] bg-gradient-to-br from-white/[0.075] to-white/[0.025] border border-white/[0.08] p-4 shadow-[0_14px_36px_-28px_rgba(0,0,0,0.9)]">
      <div className="flex items-center gap-2">
        <Icon className="w-3.5 h-3.5 text-gold" />
        <span className="text-[9px] uppercase tracking-[0.16em] text-text-subtle">{label}</span>
      </div>
      <p className="text-sm font-semibold text-white mt-2">{value}</p>
    </div>
  );
}

function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(date);
}
