import { useEffect, useRef, useState } from 'react';
import { BrowserQRCodeReader } from '@zxing/browser';
import { ScanLine, Keyboard, X, AlertCircle, Camera, RefreshCw } from 'lucide-react';
import { PointsIcon } from '@/components/points/PointsIndicator';
import { useAuth } from '@/application/state/AuthContext';
import { useCampaign } from '@/application/state/CampaignContext';
import { processScan, type ScanResult } from '@/modules/qr/api/qrApi';
import { extractQrCodeFromScan, normalizeScanCode } from '@/modules/qr/logic/qrLogic';
import { joinMovieFromInvite, resolvePublicQr } from '@/modules/qr/api/publicQrApi';
import { getCampaign, ensureCampaignUser } from '@/modules/campaigns/api/campaignsApi';
import { captureEventLocation, registerActivity } from '@/modules/analytics/api/analyticsApi';
import { completeConfiguredScanTasks } from '@/application/api/legacyApi';
import { getMysteryQrResult, type MysteryQrResult } from '@/modules/rewards/api/mysteryQrApi';
import { MysteryPrizeReveal } from '@/modules/rewards/ui/MysteryPrizeReveal';

interface Props {
  onScanComplete: (campaignId?: string) => void;
  initialCode?: string | null;
}

function stopVideoStream(video: HTMLVideoElement | null) {
  if (!video) return;

  const stream = video.srcObject;
  if (stream instanceof MediaStream) {
    stream.getTracks().forEach((track) => track.stop());
    video.srcObject = null;
  }
}

export function ScannerScreen({ onScanComplete, initialCode }: Props) {
  const { user } = useAuth();
  const { activeCampaign, refreshCampaignUser, refreshOverallPoints, selectCampaign } = useCampaign();

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const controlsRef = useRef<{ stop: () => void } | null>(null);
  const readerRef = useRef<BrowserQRCodeReader | null>(null);
  const scanHandledRef = useRef(false);

  const [showManual, setShowManual] = useState(false);
  const [code, setCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<ScanResult | null>(null);
  const [mystery, setMystery] = useState<MysteryQrResult | null>(null);
  const [scannedCampaignId, setScannedCampaignId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [cameraError, setCameraError] = useState('');
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraAttempt, setCameraAttempt] = useState(0);

  const stopCamera = () => {
    // Always stop the actual media tracks, even if ZXing cleanup throws.
    try {
      controlsRef.current?.stop();
    } catch {
      // The camera may already have been stopped by a scan callback or unmount.
    }
    controlsRef.current = null;

    try {
      readerRef.current?.reset();
    } catch {
      // Continue releasing the camera stream regardless of decoder state.
    }
    readerRef.current = null;

    stopVideoStream(videoRef.current);
    setCameraReady(false);
  };

  useEffect(() => {
    let cancelled = false;
    let cameraVideo: HTMLVideoElement | null = null;
    let effectReader: BrowserQRCodeReader | null = null;
    let effectControls: { stop: () => void } | null = null;

    const startCamera = async () => {
      setCameraError('');
      setCameraReady(false);
      scanHandledRef.current = false;

      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError(
          'Camera access is not available in this browser. Please use HTTPS and a modern browser.'
        );
        return;
      }

      const video = videoRef.current;
      if (!video) return;
      cameraVideo = video;

      try {
        const reader = new BrowserQRCodeReader();
        effectReader = reader;
        readerRef.current = reader;

        const controls = await reader.decodeFromConstraints(
          {
            audio: false,
            video: {
              facingMode: { ideal: 'environment' },
              width: { ideal: 1280 },
              height: { ideal: 720 },
            },
          },
          video,
          (decoded, scanError) => {
            if (cancelled || scanHandledRef.current) return;

            if (decoded) {
              scanHandledRef.current = true;
              controlsRef.current?.stop();
              controlsRef.current = null;
              handleScan(decoded.getText());
              return;
            }

            // ZXing reports normal "not decoded yet" attempts continuously.
            // Only surface real camera errors through the promise catch below.
            void scanError;
          }
        );

        effectControls = controls;
        if (cancelled) {
          try {
            controls.stop();
          } catch {
            // The decoder may already have stopped during unmount.
          }
          try {
            reader.reset();
          } catch {
            // Still release any media tracks below.
          }
          stopVideoStream(video);
          return;
        }

        controlsRef.current = controls;
        setCameraReady(true);
      } catch (err) {
        if (cancelled) {
          try {
            effectReader?.reset();
          } catch {
            // The screen has already gone away; still release any acquired tracks.
          }
          stopVideoStream(video);
          return;
        }

        const name = err instanceof DOMException ? err.name : '';
        if (name === 'NotAllowedError' || name === 'SecurityError') {
          setCameraError(
            'Camera permission was denied. Allow camera access for Honeycomb in your browser settings, then tap Try Camera Again.'
          );
        } else if (name === 'NotFoundError') {
          setCameraError('No camera was found on this device.');
        } else if (name === 'NotReadableError') {
          setCameraError(
            'The camera is already being used by another app or browser tab. Close it and try again.'
          );
        } else {
          setCameraError(
            err instanceof Error
              ? err.message
              : 'Unable to start the camera. Please try again.'
          );
        }
      }
    };

    void startCamera();

    return () => {
      cancelled = true;

      try {
        effectControls?.stop();
      } catch {
        // The decoder may already be stopped; media tracks are released below.
      }
      if (controlsRef.current === effectControls) controlsRef.current = null;

      try {
        effectReader?.reset();
      } catch {
        // Ignore decoder cleanup errors so camera tracks still get released.
      }
      if (readerRef.current === effectReader) readerRef.current = null;

      // Use the video element captured by this effect. The React ref may already
      // point elsewhere by the time an async camera start settles after unmount.
      stopVideoStream(cameraVideo);
    };
  }, [cameraAttempt]);

  const handleScan = async (scanCode: string) => {
    if (!user) {
      setError('Please sign in before scanning a movie promotion QR.');
      scanHandledRef.current = false;
      return;
    }

    setLoading(true);
    setError('');
    setResult(null);
    setMystery(null);

    // QR scans request a one-shot location fix. Denial does not block a scan.
    const locationMetadata = await captureEventLocation('required');

    let targetCampaignId = activeCampaign?.id ?? null;
    let targetCampaign = activeCampaign;
    let isMoviePromotionQr = false;
    let code = normalizeScanCode(scanCode);

    try {
      const rawCode = code;
      code = extractQrCodeFromScan(rawCode);
      const isUrl = /^https?:\/\//i.test(rawCode);
      const isPublicCode = /^[a-f0-9]{32}$/i.test(code);
      let inviteChecked = false;

      // Universal movie QR URLs always resolve their own campaign. Never run
      // a /q/:code scan against whichever movie happens to be selected in Home.
      if (isUrl || isPublicCode) {
        const resolved = await resolvePublicQr(code);
        if (resolved.success && resolved.campaignId) {
          isMoviePromotionQr = true;
          targetCampaignId = resolved.campaignId;
          targetCampaign = await getCampaign(targetCampaignId);
          if (!targetCampaign) {
            throw new Error('The movie for this QR is unavailable.');
          }
          inviteChecked = true;
          const invitedMembership = resolved.purpose === 'friend_invite'
            ? await joinMovieFromInvite(targetCampaignId, code) : null;
          if (!invitedMembership) await ensureCampaignUser(targetCampaignId, user.id);
          await selectCampaign(targetCampaign);
        } else if (isUrl) {
          throw new Error(resolved.message || 'This movie promotion QR is invalid, inactive or expired.');
        }
      }

      if (!targetCampaignId) {
        throw new Error('Scan a movie QR or select a movie campaign first.');
      }

      // Raw legacy short codes still use the currently selected campaign.
      if (!inviteChecked && !await joinMovieFromInvite(targetCampaignId, code)) {
        await ensureCampaignUser(targetCampaignId, user.id);
      }
      const res = await processScan(targetCampaignId, user.id, code);
      const mysteryResult = res.scanId ? await getMysteryQrResult(res.scanId).catch((problem: unknown) => {
        console.warn('[Mystery QR] Could not load the scan result:', problem);
        return null;
      }) : null;
      setMystery(mysteryResult);
      if (res.scanId) {
        try { res.taskCompletions = await completeConfiguredScanTasks(targetCampaignId, res.scanId); }
        catch (taskError) {
          // process_scan already committed; an optional verifier outage must not
          // turn an accepted scan into a scan failure.
          console.warn('[Tasks] Could not verify scan-based task progress:', taskError);
        }
      }

      void registerActivity({
        eventType: res.success ? 'qr_scan_succeeded' : 'qr_scan_rejected',
        campaignId: targetCampaignId,
        sourceModule: 'qr',
        entityType: 'qr_scan',
        metadata: {
          ...locationMetadata,
          scan_result: res.success ? 'success' : 'rejected',
          scan_message: res.message,
        },
        locationMode: 'none',
      });

      // Re-scanning the same physical QR is not a reward error. It is a route
      // back to the movie page, where the user's prior activity is visible.
      if (!res.success && !mysteryResult && !res.taskCompletions?.length && /already scanned this QR code/i.test(res.message)) {
        const campaign = targetCampaign ?? await getCampaign(targetCampaignId);
        if (campaign) await selectCampaign(campaign);
        onScanComplete(targetCampaignId);
        return;
      }

      if (res.success && !mysteryResult && !res.taskCompletions?.length && isMoviePromotionQr && Number(res.movieEntryBonus ?? 0) === 0) {
        // This user has already discovered this movie. Keep processing distinct
        // vendor/mall/hunt QR rewards, but take them straight to their movie page.
        const campaign = targetCampaign ?? await getCampaign(targetCampaignId);
        if (campaign) {
          await selectCampaign(campaign);
          await refreshOverallPoints();
        } else await refreshCampaignUser();
        onScanComplete(targetCampaignId);
        return;
      }

      setScannedCampaignId(targetCampaignId);
      setResult(res.success || (!mysteryResult && !res.taskCompletions?.length) ? res : {
        ...res, success: true, message: mysteryResult ? 'Result from your earlier scan.' : 'Task reward recorded for your earlier scan.',
      });
      if (res.success || mysteryResult || res.taskCompletions?.length) {
        const campaign = targetCampaign ?? await getCampaign(targetCampaignId);
        if (campaign) {
          await selectCampaign(campaign);
          await refreshOverallPoints();
        } else await refreshCampaignUser();
      }
    } catch (err) {
      void registerActivity({
        eventType: 'qr_scan_failed',
        campaignId: targetCampaignId,
        sourceModule: 'qr',
        entityType: 'qr_scan',
        metadata: {
          ...locationMetadata,
          scan_result: 'failed',
          error: err instanceof Error ? err.message : 'Scan failed',
        },
        locationMode: 'none',
      });
      setError(err instanceof Error ? err.message : 'Scan failed. Please try again.');
      scanHandledRef.current = false;
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (code.trim()) {
      handleScan(code);
      setCode('');
      setShowManual(false);
    }
  };

  const handleCloseResult = () => {
    setResult(null);
    if (result?.success) {
      stopCamera();
      onScanComplete(scannedCampaignId ?? result.campaignId ?? activeCampaign?.id ?? undefined);
    } else {
      scanHandledRef.current = false;
      setCameraAttempt((value) => value + 1);
    }
  };

  return (
    <div className="flex flex-col min-h-screen pb-20">
      {/* Scanner viewport */}
      <div className="relative flex-1 overflow-hidden bg-black min-h-[60vh]">
        {/* Live camera preview */}
        <video
          ref={videoRef}
          autoPlay
          muted
          playsInline
          className="absolute inset-0 w-full h-full object-cover"
          aria-label="Live camera preview for QR scanning"
        />

        {/* Camera fallback background */}
        {!cameraReady && (
          <div className="absolute inset-0 bg-bg-primary" />
        )}

        {/* Subtle dark overlay for scanner UI */}
        <div className="absolute inset-0 bg-black/20 pointer-events-none" />

        {/* Vignette */}
        <div
          className="absolute inset-0 pointer-events-none"
          style={{
            background:
              'radial-gradient(ellipse at center, transparent 30%, rgba(0,0,0,0.65) 100%)',
          }}
        />

        {/* Scanner frame */}
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
          <div className="relative w-60 h-60">
            <div className="absolute top-0 left-0 w-7 h-7 border-t-2 border-l-2 border-gold rounded-tl-[4px]" />
            <div className="absolute top-0 right-0 w-7 h-7 border-t-2 border-r-2 border-gold rounded-tr-[4px]" />
            <div className="absolute bottom-0 left-0 w-7 h-7 border-b-2 border-l-2 border-gold rounded-bl-[4px]" />
            <div className="absolute bottom-0 right-0 w-7 h-7 border-b-2 border-r-2 border-gold rounded-br-[4px]" />
            {cameraReady && (
              <div className="absolute left-3 right-3 h-[2px] bg-gradient-to-r from-transparent via-gold to-transparent animate-scan-line shadow-[0_0_8px_rgba(212,175,55,0.6)]" />
            )}
            <div className="absolute inset-0 flex items-center justify-center">
              <ScanLine className="w-12 h-12 text-gold/15" />
            </div>
          </div>
        </div>

        {/* Top label */}
        <div className="absolute top-14 left-0 right-0 text-center px-8">
          <p className="text-[10px] text-white/70 uppercase tracking-[0.3em] mb-1">
            Scanner
          </p>
          <p className="text-sm text-white/80">
            {cameraReady ? 'Point at a QR code' : 'Starting camera...'}
          </p>
        </div>

        {/* Camera error / permission UI */}
        {cameraError && (
          <div className="absolute inset-x-5 top-1/2 -translate-y-1/2 z-20">
            <div className="bg-bg-secondary/95 backdrop-blur-md hairline rounded-[14px] p-6 text-center shadow-2xl">
              <div className="w-14 h-14 rounded-full bg-gold/10 hairline flex items-center justify-center mx-auto mb-4">
                <Camera className="w-6 h-6 text-gold" />
              </div>
              <p className="font-display text-lg text-text-primary mb-2">
                Camera Access Needed
              </p>
              <p className="text-xs leading-5 text-text-muted mb-5">
                {cameraError}
              </p>
              <button
                type="button"
                onClick={() => setCameraAttempt((value) => value + 1)}
                className="w-full flex items-center justify-center gap-2 py-3.5 bg-accent text-white font-semibold text-sm rounded-[10px] active:scale-[0.98] transition-transform"
              >
                <RefreshCw className="w-4 h-4" />
                Try Camera Again
              </button>
            </div>
          </div>
        )}

        {/* Bottom actions overlay */}
        <div className="absolute bottom-6 left-0 right-0 px-5 z-10">
          <button
            onClick={() => setShowManual(true)}
            className="w-full flex items-center justify-center gap-2.5 py-3.5 glass-strong hairline text-white font-medium text-sm rounded-[10px] active:scale-[0.98] transition-transform"
          >
            <Keyboard className="w-[18px] h-[18px] text-gold" />
            Enter Code Manually
          </button>
        </div>
      </div>

      {/* Demo codes section */}
      <div className="px-5 py-6 bg-bg-secondary">
        <p className="text-[10px] text-text-subtle uppercase tracking-[0.2em] mb-3">
          Demo Codes
        </p>
        <div className="flex flex-wrap gap-2">
          {['CHN-PHX-001', 'CHN-MAR-003', 'CHN-TEA-009', 'CHN-AUT-010'].map((c) => (
            <button
              key={c}
              onClick={() => handleScan(c)}
              disabled={loading}
              className="px-3 py-2 bg-bg-surface hairline rounded-[8px] text-xs font-mono text-gold transition-colors hover:bg-bg-elevated disabled:opacity-40"
            >
              {c}
            </button>
          ))}
        </div>
      </div>

      {/* Loading overlay */}
      {loading && (
        <div className="fixed inset-0 bg-black/80 z-50 flex items-center justify-center max-w-lg mx-auto">
          <div className="flex flex-col items-center">
            <div className="w-10 h-10 border-2 border-gold border-t-transparent rounded-full animate-spin mb-4" />
            <p className="text-xs text-text-muted tracking-wide uppercase">
              Processing
            </p>
          </div>
        </div>
      )}

      {/* Manual entry sheet */}
      {showManual && (
        <div
          className="fixed inset-0 z-50 max-w-lg mx-auto"
          onClick={() => setShowManual(false)}
        >
          <div className="absolute inset-0 bg-black/50 animate-fade-in" />
          <div
            className="absolute bottom-0 left-0 right-0 bg-bg-secondary rounded-t-[16px] hairline-t animate-slide-up"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 pt-4 pb-2">
              <h3 className="font-display text-lg text-text-primary">Enter Code</h3>
              <button onClick={() => setShowManual(false)} className="text-text-subtle">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="px-5 pb-6">
              <form onSubmit={handleSubmit}>
                <input
                  type="text"
                  placeholder="CHN-PHX-001"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  autoFocus
                  className="w-full px-4 py-4 bg-bg-surface hairline rounded-[10px] text-text-primary placeholder:text-text-subtle font-mono text-center text-lg focus:outline-none focus:border-accent transition-colors mb-3"
                />
                <button
                  type="submit"
                  disabled={!code.trim() || loading}
                  className="w-full py-3.5 bg-accent text-white font-semibold text-sm rounded-[10px] disabled:opacity-40 active:scale-[0.98] transition-transform"
                >
                  Submit
                </button>
              </form>
            </div>
          </div>
        </div>
      )}

      {/* Result overlay */}
      {result && (
        <div
          className="fixed inset-0 bg-black/85 z-50 flex items-center justify-center max-w-lg mx-auto px-5"
          onClick={handleCloseResult}
        >
          <div
            className="w-full bg-bg-secondary hairline rounded-[12px] p-8 animate-scale-in text-center"
            onClick={(e) => e.stopPropagation()}
          >
            {result.success ? (
              <>
                {result.pointsAwarded > 0 && (
                  <>
                    <p className="text-[10px] text-text-subtle uppercase tracking-[0.25em] mb-3">Scan points earned</p>
                    <p className="inline-flex items-center justify-center gap-2 font-display text-5xl text-gold mb-3">
                      <PointsIcon scope="campaign" size="md" />
                      +{result.pointsAwarded}
                    </p>
                  </>
                )}
                <p className="text-sm text-text-primary mb-1">{result.message}</p>
                <p className="text-xs text-text-muted mb-4">{result.sourceName}</p>
                {mystery && <MysteryPrizeReveal result={mystery} />}
                {!!result.taskCompletions?.length && (
                  <ul aria-label="Completed QR tasks" className="mb-6 space-y-2 text-sm text-text-primary">
                    {result.taskCompletions.map(task => (
                      <li key={task.missionId}>
                        <span className="font-semibold">{task.missionName} completed</span>
                        {task.rewardPoints > 0 && <span className="ml-2">+{task.rewardPoints} points</span>}
                        {task.rewardEntries > 0 && <span className="ml-2">+{task.rewardEntries} reward {task.rewardEntries === 1 ? 'entry' : 'entries'}</span>}
                      </li>
                    ))}
                  </ul>
                )}
                <button
                  onClick={handleCloseResult}
                  className="w-full py-3.5 bg-accent text-white font-semibold text-sm rounded-[10px] active:scale-[0.98] transition-transform"
                >
                  Continue
                </button>
              </>
            ) : (
              <>
                <div className="w-16 h-16 rounded-full bg-red-500/10 flex items-center justify-center mx-auto mb-6">
                  <AlertCircle className="w-7 h-7 text-red-400/80" />
                </div>
                <p className="text-[10px] text-text-subtle uppercase tracking-[0.25em] mb-2">
                  Cannot Scan
                </p>
                <p className="text-sm text-text-primary mb-8">{result.message}</p>
                <button
                  onClick={handleCloseResult}
                  className="w-full py-3.5 bg-bg-surface hairline text-text-primary font-medium text-sm rounded-[10px] active:scale-[0.98] transition-transform"
                >
                  Try Again
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Error toast */}
      {error && !result && (
        <div className="fixed bottom-28 left-1/2 -translate-x-1/2 max-w-md w-[90%] z-50">
          <div className="glass-strong hairline rounded-[10px] px-4 py-3 flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-red-400/80 flex-shrink-0" />
            <p className="text-xs text-red-300/90">{error}</p>
          </div>
        </div>
      )}
    </div>
  );
}
