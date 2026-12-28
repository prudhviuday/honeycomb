import { Gift } from 'lucide-react';
import type { MysteryQrResult } from '../api/mysteryQrApi';
import './mystery-reveal.css';

export function MysteryPrizeReveal({ result }: { result: MysteryQrResult }) {
  return (
    <div role="status" className="mb-6 rounded-2xl border border-gold/20 bg-gold/5 p-5">
      {result.won ? (
        <>
          <div className="mystery-reveal-scene" aria-hidden="true">
            <div className="mystery-reveal-prism"><Gift size={30} /></div>
          </div>
          <p className="font-display text-2xl text-gold">Mystery prize unlocked</p>
          <p className="my-2 font-semibold text-text-primary">{result.prize}</p>
          <p className="text-sm text-text-muted">Your prize and collection ticket are saved in Rewards.</p>
        </>
      ) : (
        <>
          <p className="font-semibold text-text-primary">You found the mystery QR</p>
          <p className="mt-1 text-sm text-text-muted">All prizes for this drop have been reserved.</p>
        </>
      )}
    </div>
  );
}
